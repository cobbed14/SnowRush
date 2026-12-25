package com.snowrush;

import com.snowrush.common.ApiException;
import com.snowrush.domain.User;
import com.snowrush.game.AchievementService;
import com.snowrush.game.GameService;
import com.snowrush.game.TrackCatalog;
import com.snowrush.repository.UserRepository;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.transaction.annotation.Transactional;

import java.util.List;
import java.util.Map;
import java.util.Set;

import static org.junit.jupiter.api.Assertions.*;

/**
 * v9.1 成就星星（赛道 × 赛制）与皮肤商店规则测试：
 *  - 五条赛道 × 三种赛制各自 1/2/3 星阈值边界（0/1/2/3 星，≤ 即可得该档）；
 *  - 星星由（赛道, 赛制）个人最佳派生，成绩变快只加星、不重复计数，赛道与赛制之间互相独立；
 *  - 总产出 = 5 赛道 × 3 赛制 × 3 星 = 45；飞艇价格 0/4/8/13/19，逐艘严格递增，合计 44 留 1 星余量；
 *  - 兑换校验：免费皮肤不可兑换、重复兑换冲突、余额不足拒绝、未知皮肤 404。
 */
@ActiveProfiles("test")
@SpringBootTest(properties = "spring.datasource.url=jdbc:h2:mem:achdb;MODE=MySQL;DB_CLOSE_DELAY=-1")
@Transactional
class AchievementShopTest {

    private static final List<Integer> EXPECTED_PRICES = List.of(0, 4, 8, 13, 19);

    @Autowired
    GameService gameService;
    @Autowired
    AchievementService achievements;
    @Autowired
    UserRepository users;

    private long registerUser(String name) {
        User u = new User();
        u.setUsername(name);
        u.setPasswordHash("x");
        u.setNickname(name);
        users.insert(u);
        return u.getId();
    }

    private User user(long id) {
        return users.findById(id).orElseThrow();
    }

    @Test
    void starRulesCoverFiveTracksAndExactlyThreeModesEach() {
        assertEquals(Set.copyOf(TrackCatalog.IDS), AchievementService.STAR_RULES.keySet(),
                "阈值表必须恰好覆盖 TrackCatalog 的五条赛道");
        assertEquals(5, AchievementService.STAR_RULES.size());
        for (var trackEntry : AchievementService.STAR_RULES.entrySet()) {
            assertEquals(GameService.MODES.keySet(), trackEntry.getValue().keySet(),
                    trackEntry.getKey() + " 必须恰好包含三种赛制阈值");
            for (var modeEntry : trackEntry.getValue().entrySet()) {
                var r = modeEntry.getValue();
                assertTrue(r.threeStarMs() < r.twoStarMs() && r.twoStarMs() < r.oneStarMs(),
                        trackEntry.getKey() + "/" + modeEntry.getKey() + " 阈值须满足 3★ < 2★ < 1★");
            }
        }
        // 阈值锚点：aurora 保留 v7.2 实测标定原值；其余赛道按各自单圈估算比例取整到秒
        var aurora = AchievementService.STAR_RULES.get("aurora");
        assertEquals(91_000, aurora.get("sprint").threeStarMs());
        assertEquals(100_000, aurora.get("sprint").twoStarMs());
        assertEquals(115_000, aurora.get("sprint").oneStarMs());
        assertEquals(270_000, aurora.get("circuit").threeStarMs());
        assertEquals(265_000, aurora.get("grandprix").threeStarMs());
        assertEquals(104_000, AchievementService.STAR_RULES.get("neon").get("sprint").threeStarMs());
        assertEquals(81_000, AchievementService.STAR_RULES.get("solar").get("sprint").threeStarMs());
        // 单圈估算越快，3★ 阈值越严：solar(85.3s) < magma(87.7s) < cryo(94.4s) < aurora(95.3s) < neon(109.8s)
        assertTrue(AchievementService.STAR_RULES.get("solar").get("sprint").threeStarMs()
                < AchievementService.STAR_RULES.get("magma").get("sprint").threeStarMs());
        assertTrue(AchievementService.STAR_RULES.get("neon").get("sprint").threeStarMs()
                > AchievementService.STAR_RULES.get("aurora").get("sprint").threeStarMs());
    }

    @Test
    void starBoundariesAreInclusiveOnEachTierForEveryTrackAndMode() {
        assertThrows(ApiException.class, () -> achievements.starsFor("aurora", "endless", 60_000),
                "未知赛制不得评星");
        assertThrows(ApiException.class, () -> achievements.starsFor("luna", "sprint", 60_000),
                "未知赛道不得评星");
        for (String track : TrackCatalog.IDS) {
            for (String mode : GameService.MODES.keySet()) {
                var r = AchievementService.STAR_RULES.get(track).get(mode);
                String label = track + "/" + mode;
                // 三档阈值均为「≤ 即可得该档」
                assertEquals(3, achievements.starsFor(track, mode, r.threeStarMs()), label + " 恰好 3★ 阈值 = 3 星");
                assertEquals(2, achievements.starsFor(track, mode, r.threeStarMs() + 1), label + " 慢 1ms 掉到 2 星");
                assertEquals(2, achievements.starsFor(track, mode, r.twoStarMs()), label + " 恰好 2★ 阈值 = 2 星");
                assertEquals(1, achievements.starsFor(track, mode, r.twoStarMs() + 1), label + " 慢 1ms 掉到 1 星");
                assertEquals(1, achievements.starsFor(track, mode, r.oneStarMs()), label + " 恰好 1★ 阈值 = 1 星");
                assertEquals(0, achievements.starsFor(track, mode, r.oneStarMs() + 1), label + " 超过 1★ 阈值 = 0 星");
            }
        }
    }

    @Test
    void totalStarsAre45AndShipPricesIncreaseStrictlyLeavingOneStarMargin() {
        assertEquals(5, achievements.trackCount());
        assertEquals(9, achievements.maxStarsPerTrack(), "3 赛制 × 3 星");
        assertEquals(45, achievements.totalStars(), "5 赛道 × 9 星");

        assertEquals(5, AchievementService.SKINS.size());
        assertEquals(AchievementService.FREE_SKIN, "feisar");
        int sum = 0;
        int prev = -1;
        int i = 0;
        for (var def : AchievementService.SKINS.values()) {
            int price = achievements.priceOf(def.id());
            assertEquals(EXPECTED_PRICES.get(i).intValue(), price, def.id() + " 定价应与方案一致（0/4/8/13/19）");
            assertTrue(price > prev, "每艘飞艇所需星星数必须逐艘严格递增: " + def.id());
            prev = price;
            if (price == 0) assertEquals(AchievementService.FREE_SKIN, def.id(), "只有原厂艇免费");
            sum += price;
            i++;
        }
        assertEquals(44, sum, "收费飞艇总价 44 星");
        assertTrue(sum < achievements.totalStars(), "总价须小于总产出，保留 1 星余量");
        assertEquals(1, achievements.totalStars() - sum);
    }

    @Test
    void newUserHasZeroStarsAndOnlyTheFreeShip() {
        var progress = achievements.progress(registerUser("ach_new"));
        assertEquals(0, progress.earnedStars());
        assertEquals(0, progress.balanceStars());
        assertEquals(5, progress.tracks().size(), "五条赛道均独立展示");
        assertEquals(15, progress.modes().size(), "5 赛道 × 3 赛制");
        for (var track : progress.tracks()) {
            assertEquals(9, track.maxStars(), track.track() + " 满星 9");
            assertEquals(0, track.earnedStars());
            assertEquals(3, track.modes().size());
            assertTrue(track.modes().stream().allMatch(m -> m.stars() == 0 && m.bestTotalMs() == null));
        }
        assertTrue(progress.modes().stream().allMatch(m -> m.track() != null && m.stars() == 0 && m.bestTotalMs() == null));
        var feisar = progress.skins().stream().filter(s -> s.id().equals("feisar")).findFirst().orElseThrow();
        assertTrue(feisar.free() && feisar.owned() && feisar.price() == 0);
        assertTrue(progress.skins().stream().filter(s -> !s.id().equals("feisar")).noneMatch(s -> s.owned() || s.free()));
    }

    @Test
    void earnedStarsComeFromPersonalBestAndAreIsolatedPerTrackAndMode() {
        long uid = registerUser("ach_best");
        User u = user(uid);
        var sprint = AchievementService.STAR_RULES.get("aurora").get("sprint");

        // 慢于 1★ 阈值：完成但 0 星
        var slow = gameService.submitScore(u, "aurora", "sprint", sprint.oneStarMs() + 5_000,
                sprint.oneStarMs() + 5_000, 600, 0, 0);
        assertEquals(0, slow.stars());
        assertEquals(0, slow.starsTotal());
        assertEquals(0, slow.balanceStars());

        // 2★ 区间
        long twoStarTime = sprint.twoStarMs() - 100;
        var two = gameService.submitScore(u, "aurora", "sprint", twoStarTime, twoStarTime, 640, 2, 0);
        assertEquals(2, two.stars());
        assertEquals(2, two.starsTotal());
        assertEquals(2, two.balanceStars());

        // 更慢的一场不会降低已获得星星
        var worse = gameService.submitScore(u, "aurora", "sprint", sprint.oneStarMs() - 1,
                sprint.oneStarMs() - 1, 610, 0, 0);
        assertEquals(1, worse.stars());
        assertEquals(2, worse.starsTotal(), "累计仍取个人最佳对应的 2 星");

        // 更快的一场升到 3 星：累计 3 而不是 2+3
        long threeStarTime = sprint.threeStarMs() - 1_000;
        var three = gameService.submitScore(u, "aurora", "sprint", threeStarTime, threeStarTime, 680, 3, 0);
        assertEquals(3, three.stars());
        assertEquals(3, three.starsTotal(), "星星由个人最佳派生，不重复累计");
        assertEquals(threeStarTime, three.bestTotalMs());

        // 同一赛道另一赛制独立评星并累加
        var circuit = AchievementService.STAR_RULES.get("aurora").get("circuit");
        long lap = circuit.twoStarMs() / 3 - 100;
        var c = gameService.submitScore(u, "aurora", "circuit", lap * 3, lap, 660, 5, 0);
        assertEquals(2, c.stars());
        assertEquals(5, c.starsTotal(), "aurora sprint 3 星 + aurora circuit 2 星");

        // 另一赛道的同一赛制独立评星：用 neon 的 sprint 3★ 阈值再拿 3 星
        var neonSprint = AchievementService.STAR_RULES.get("neon").get("sprint");
        long neonT = neonSprint.threeStarMs() - 500;
        var n = gameService.submitScore(u, "neon", "sprint", neonT, neonT, 700, 4, 0);
        assertEquals(3, n.stars());
        assertEquals(8, n.starsTotal(), "neon 与 aurora 的同赛制星星互相独立");
        assertEquals(8, achievements.progress(uid).earnedStars());

        // 个人最佳按（赛道, 赛制）隔离
        assertEquals(threeStarTime, gameService.personalBest(uid, "aurora", "sprint").getTotalMs());
        assertEquals(neonT, gameService.personalBest(uid, "neon", "sprint").getTotalMs());
    }

    @Test
    void unlockDeductsStarsAndEnforcesChecks() {
        long uid = registerUser("ach_shop");
        User u = user(uid);
        // 五条赛道 × 三种赛制全部打到 3★：45 星
        for (String track : TrackCatalog.IDS) {
            for (String mode : GameService.MODES.keySet()) {
                long t = AchievementService.STAR_RULES.get(track).get(mode).threeStarMs() - 2_000;
                gameService.submitScore(u, track, mode, t, mode.equals("sprint") ? t : t / 3, 690, 4, 0);
            }
        }
        var full = achievements.progress(uid);
        assertEquals(45, full.earnedStars(), "全部满星 45");
        assertEquals(45, full.totalStars());
        assertEquals(45, full.balanceStars());
        assertTrue(full.tracks().stream().allMatch(tr -> tr.earnedStars() == 9));

        // 免费皮肤不可兑换
        ApiException free = assertThrows(ApiException.class, () -> achievements.unlockSkin(uid, "feisar"));
        assertEquals(400, free.getStatus());
        // 未知皮肤
        ApiException unknown = assertThrows(ApiException.class, () -> achievements.unlockSkin(uid, "ghost-ship"));
        assertEquals(404, unknown.getStatus());

        // 正常兑换 overtone（4 星）
        var r1 = achievements.unlockSkin(uid, "Overtone");
        assertEquals("overtone", r1.skinId());
        assertEquals(4, r1.price());
        assertEquals(41, r1.progress().balanceStars());
        assertEquals(4, r1.progress().spentStars());
        assertEquals(45, r1.progress().earnedStars());
        assertTrue(r1.progress().skins().stream().anyMatch(s -> s.id().equals("overtone") && s.owned()));

        // 重复兑换冲突
        ApiException dup = assertThrows(ApiException.class, () -> achievements.unlockSkin(uid, "overtone"));
        assertEquals(409, dup.getStatus());

        // 依次买下剩余三艘：8 + 13 + 19 = 40，累计花费 44，余 1 星
        var r2 = achievements.unlockSkin(uid, "xstarfighter");
        assertEquals(8, r2.price());
        assertEquals(33, r2.progress().balanceStars());
        var r3 = achievements.unlockSkin(uid, "fighter");
        assertEquals(13, r3.price());
        assertEquals(20, r3.progress().balanceStars());
        var last = achievements.unlockSkin(uid, "ship03");
        assertEquals(19, last.price());
        assertEquals(44, last.progress().spentStars());
        assertEquals(1, last.progress().balanceStars());
        assertTrue(last.progress().skins().stream().allMatch(s -> s.owned()));
    }

    @Test
    void insufficientStarsRejectedWithoutSideEffects() {
        long uid = registerUser("ach_poor");
        User u = user(uid);
        var sprint = AchievementService.STAR_RULES.get("aurora").get("sprint");
        // 只拿到 1 星（aurora sprint 恰好 1★ 阈值）
        gameService.submitScore(u, "aurora", "sprint", sprint.oneStarMs(), sprint.oneStarMs(), 600, 0, 0);
        // 最便宜收费飞艇 overtone 需要 4 星
        ApiException poor = assertThrows(ApiException.class, () -> achievements.unlockSkin(uid, "overtone"));
        assertEquals(400, poor.getStatus());
        assertTrue(poor.getMessage().contains("星星不足"), "错误信息应说明所需与可用星星");
        ApiException poor2 = assertThrows(ApiException.class, () -> achievements.unlockSkin(uid, "xstarfighter"));
        assertEquals(400, poor2.getStatus());
        var after = achievements.progress(uid);
        assertEquals(0, after.spentStars(), "失败兑换不得扣星");
        assertEquals(1, after.balanceStars());
        assertEquals(1, after.tracks().stream().filter(t -> t.track().equals("aurora")).findFirst().orElseThrow().earnedStars());
        assertTrue(after.skins().stream().filter(s -> s.id().equals("overtone")).noneMatch(s -> s.owned()));
        assertTrue(after.skins().stream().filter(s -> s.id().equals("xstarfighter")).noneMatch(s -> s.owned()));
    }
}
