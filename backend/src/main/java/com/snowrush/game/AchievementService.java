package com.snowrush.game;

import com.snowrush.common.ApiException;
import com.snowrush.domain.RaceRecord;
import com.snowrush.repository.RaceRecordRepository;
import com.snowrush.repository.UserSkinRepository;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/**
 * 成就星星与皮肤商店（v9.1：星星维度从「赛制」迁移到「赛道 × 赛制」）。
 *
 * <p>星星模型：每条赛道的每个赛制（单圈冲刺 / 三圈正赛 / 极速大奖赛）各自按该赛道该赛制的
 * 「个人最佳完赛总用时」评 0–3 星（用时 ≤ 3★ 阈值 3 星，≤ 2★ 2 星，≤ 1★ 1 星，更慢 0 星）。
 * 每条赛道 3 赛制 × 3 星 = 9 星，五条赛道总产出 45 星。星星不单独落库，由 race_record 按
 * (track, mode) 的个人最佳实时派生：成绩变快只加星，不扣星，不重复发星；已花费 = user_skin.price_paid
 * 之和；可用余额 = 已获得 - 已花费。</p>
 *
 * <p>阈值标定：沿用 v7.2 对 aurora（单圈估算 95.3 s）实测标定的比例——单圈 3★≈0.955×、2★≈1.049×、
 * 1★≈1.207× 单圈估算；三圈 3★≈0.944×、2★≈1.042×、1★≈1.207×（3×单圈估算）；专业三圈 3★≈0.927×、
 * 2★≈1.025×、1★≈1.175×。aurora 保留 v7.2 原始阈值不变，其余四条按各自 lapEstimateSec 取整到秒。</p>
 *
 * <p>飞艇定价（v9.1）：五条赛道总产出 45 星，收费飞艇价格逐艘严格递增且留 1 星余量：
 * feisar 0（免费）/ overtone 4 / xstarfighter 8 / fighter 13 / ship03 19，合计 44 星。</p>
 */
@Service
public class AchievementService {

    /**
     * 单赛道单赛制三星阈值（单位毫秒）：totalMs ≤ threeStarMs → 3 星，≤ twoStarMs → 2 星，
     * ≤ oneStarMs → 1 星，否则 0 星。阈值必须满足 threeStarMs &lt; twoStarMs &lt; oneStarMs。
     */
    public record StarRule(long oneStarMs, long twoStarMs, long threeStarMs) {
        public StarRule {
            if (!(threeStarMs < twoStarMs && twoStarMs < oneStarMs)) {
                throw new IllegalArgumentException("星级阈值须严格递增：threeStarMs < twoStarMs < oneStarMs");
            }
        }

        public int starsFor(long totalMs) {
            if (totalMs <= threeStarMs) return 3;
            if (totalMs <= twoStarMs) return 2;
            if (totalMs <= oneStarMs) return 1;
            return 0;
        }
    }

    /** 皮肤定义：id 与飞船目录一致；price 为固定所需星星数（0 = 免费原厂艇）。 */
    public record SkinDef(String id, String name, int price) {}

    /**
     * 星级阈值表：赛道 id → 赛制 → 阈值。顺序即展示顺序（aurora, magma, neon, cryo, solar）。
     * 必须与 desktop/offline-store.cjs 的 STAR_RULES 逐项一致（tests 校验）。
     */
    public static final Map<String, Map<String, StarRule>> STAR_RULES = buildStarRules();

    /** 飞艇价格（★）：0 / 4 / 8 / 13 / 19，逐艘严格递增，合计 44 ≤ 45 总产出。 */
    public static final Map<String, SkinDef> SKINS = buildSkins();

    /** 免费原厂艇：默认拥有，不可兑换。 */
    public static final String FREE_SKIN = "feisar";

    /** 每个（赛道, 赛制）最多 3 星。 */
    public static final int STARS_PER_MODE = 3;

    private static Map<String, Map<String, StarRule>> buildStarRules() {
        Map<String, Map<String, StarRule>> tracks = new LinkedHashMap<>();
        // 参数顺序：1★ 阈值, 2★ 阈值, 3★ 阈值（毫秒）
        tracks.put("aurora", modeRules(
                new StarRule(115_000L, 100_000L, 91_000L),
                new StarRule(345_000L, 298_000L, 270_000L),
                new StarRule(336_000L, 293_000L, 265_000L)));
        tracks.put("magma", modeRules(
                new StarRule(105_000L, 91_000L, 83_000L),
                new StarRule(317_000L, 274_000L, 248_000L),
                new StarRule(309_000L, 269_000L, 243_000L)));
        tracks.put("neon", modeRules(
                new StarRule(132_000L, 115_000L, 104_000L),
                new StarRule(397_000L, 343_000L, 310_000L),
                new StarRule(387_000L, 337_000L, 305_000L)));
        tracks.put("cryo", modeRules(
                new StarRule(113_000L, 99_000L, 90_000L),
                new StarRule(341_000L, 295_000L, 267_000L),
                new StarRule(332_000L, 290_000L, 262_000L)));
        tracks.put("solar", modeRules(
                new StarRule(102_000L, 89_000L, 81_000L),
                new StarRule(308_000L, 266_000L, 241_000L),
                new StarRule(300_000L, 262_000L, 237_000L)));
        // 与 TrackCatalog 的赛道顺序/集合保持一致
        if (!tracks.keySet().equals(new LinkedHashSet<>(TrackCatalog.IDS))) {
            throw new IllegalStateException("STAR_RULES 赛道集合必须与 TrackCatalog.IDS 一致");
        }
        return Collections.unmodifiableMap(tracks);
    }

    private static Map<String, StarRule> modeRules(StarRule sprint, StarRule circuit, StarRule grandprix) {
        if (!GameService.MODES.keySet().equals(Set.of("sprint", "circuit", "grandprix"))) {
            throw new IllegalStateException("GameService.MODES 与星级规则不一致");
        }
        Map<String, StarRule> modes = new LinkedHashMap<>();
        modes.put("sprint", sprint);
        modes.put("circuit", circuit);
        modes.put("grandprix", grandprix);
        return Collections.unmodifiableMap(modes);
    }

    private static Map<String, SkinDef> buildSkins() {
        Map<String, SkinDef> map = new LinkedHashMap<>();
        // 顺序与 client/src/ship-catalog.js 的 SHIPS 保持一致；价格逐艘严格递增，合计 44 / 45
        map.put("feisar", new SkinDef("feisar", "Feisar", 0));
        map.put("overtone", new SkinDef("overtone", "Overtone", 4));
        map.put("xstarfighter", new SkinDef("xstarfighter", "X-Star", 8));
        map.put("fighter", new SkinDef("fighter", "Fighter", 13));
        map.put("ship03", new SkinDef("ship03", "Ship 03", 19));
        return Collections.unmodifiableMap(map);
    }

    /** 单（赛道, 赛制）进度：当前星级、个人最佳（可能为 null）与三档阈值。 */
    public record ModeProgress(String track, String mode, String label, int stars, Long bestTotalMs,
                               long oneStarMs, long twoStarMs, long threeStarMs) {}

    /** 单赛道进度：3 个赛制、本赛道已获星星 / 满星（9）。 */
    public record TrackProgress(String track, String name, String nameZh, int maxStars, int earnedStars,
                                List<ModeProgress> modes) {}

    /** 皮肤状态：price 为所需星星数，owned 对免费皮肤恒为 true。 */
    public record SkinState(String id, String name, int price, boolean free, boolean owned) {}

    /** 完整进度快照：/api/achievements、/api/shop 与 /api/scores 共用同一结构。 */
    public record Progress(int trackCount, int maxStarsPerTrack, int totalStars,
                           int earnedStars, int spentStars, int balanceStars,
                           List<TrackProgress> tracks, List<ModeProgress> modes, List<SkinState> skins) {}

    public record UnlockResult(String skinId, String name, int price, Progress progress) {}

    private final RaceRecordRepository records;
    private final UserSkinRepository skins;

    public AchievementService(RaceRecordRepository records, UserSkinRepository skins) {
        this.records = records;
        this.skins = skins;
    }

    public int trackCount() {
        return STAR_RULES.size();
    }

    /** 每条赛道可产出的星星总数：3 赛制 × 3 星 = 9。 */
    public int maxStarsPerTrack() {
        return GameService.MODES.size() * STARS_PER_MODE;
    }

    /** 星星总产出 = 每赛道产出 × 赛道数（5 × 9 = 45）。 */
    public int totalStars() {
        return trackCount() * maxStarsPerTrack();
    }

    /** 某赛道某场完赛用时对应的星级（0–3）。 */
    public int starsFor(String track, String mode, long totalMs) {
        String tid = TrackCatalog.resolve(track);
        Map<String, StarRule> byMode = STAR_RULES.get(tid);
        StarRule rule = byMode == null ? null : byMode.get(mode);
        if (rule == null) {
            throw ApiException.badRequest("非法竞速赛制: " + mode);
        }
        return rule.starsFor(totalMs);
    }

    /** 皮肤当前价格（固定星数）；未知皮肤返回 0。 */
    public int priceOf(String skinId) {
        SkinDef def = SKINS.get(skinId);
        return def == null ? 0 : def.price();
    }

    /** 汇总用户成就与商店状态（只读；不修改任何数据）。 */
    public Progress progress(Long userId) {
        List<UserSkinRepository.SkinGrant> grants = skins.findGrants(userId);
        Set<String> ownedIds = new LinkedHashSet<>();
        int spent = 0;
        for (UserSkinRepository.SkinGrant grant : grants) {
            ownedIds.add(grant.skinId());
            spent += grant.pricePaid();
        }

        List<TrackProgress> tracks = new ArrayList<>();
        List<ModeProgress> flatModes = new ArrayList<>();
        int earned = 0;
        for (TrackCatalog.TrackDef def : TrackCatalog.TRACKS.values()) {
            String track = def.id();
            Map<String, StarRule> byMode = STAR_RULES.get(track);
            List<ModeProgress> modeList = new ArrayList<>();
            int trackEarned = 0;
            for (Map.Entry<String, StarRule> entry : byMode.entrySet()) {
                String mode = entry.getKey();
                StarRule rule = entry.getValue();
                RaceRecord best = records.findBestByUser(userId, track, mode);
                Long bestTotal = best == null ? null : best.getTotalMs();
                int stars = bestTotal == null ? 0 : rule.starsFor(bestTotal);
                trackEarned += stars;
                ModeProgress mp = new ModeProgress(track, mode, modeLabel(mode), stars, bestTotal,
                        rule.oneStarMs(), rule.twoStarMs(), rule.threeStarMs());
                modeList.add(mp);
                flatModes.add(mp);
            }
            earned += trackEarned;
            tracks.add(new TrackProgress(track, def.name(), def.nameZh(), maxStarsPerTrack(), trackEarned,
                    Collections.unmodifiableList(modeList)));
        }

        List<SkinState> state = new ArrayList<>();
        for (SkinDef def : SKINS.values()) {
            boolean free = def.price() == 0;
            state.add(new SkinState(def.id(), def.name(), def.price(), free, free || ownedIds.contains(def.id())));
        }

        int balance = Math.max(0, earned - spent);
        return new Progress(trackCount(), maxStarsPerTrack(), totalStars(), earned, spent, balance,
                Collections.unmodifiableList(tracks), Collections.unmodifiableList(flatModes),
                Collections.unmodifiableList(state));
    }

    /**
     * 用成就星星兑换皮肤：校验皮肤存在、非免费、未拥有、余额足够后写入 user_skin。
     * 同一事务内完成校验与写入，并依赖 (user_id, skin_id) 唯一键兜底并发重复兑换。
     */
    @Transactional
    public UnlockResult unlockSkin(Long userId, String skinId) {
        String id = skinId == null ? "" : skinId.trim().toLowerCase(Locale.ROOT);
        SkinDef def = SKINS.get(id);
        if (def == null) {
            throw ApiException.notFound("未知皮肤: " + skinId);
        }
        if (def.price() == 0) {
            throw ApiException.badRequest("该皮肤免费，无需兑换");
        }
        Progress before = progress(userId);
        boolean owned = before.skins().stream().anyMatch(s -> s.id().equals(id) && s.owned());
        if (owned) {
            throw ApiException.conflict("已拥有该皮肤: " + def.name());
        }
        int price = priceOf(id);
        if (before.balanceStars() < price) {
            throw ApiException.badRequest("星星不足：兑换 " + def.name() + " 需要 " + price
                    + " ★，当前可用 " + before.balanceStars() + " ★");
        }
        try {
            skins.insert(userId, id, price);
        } catch (DuplicateKeyException dup) {
            throw ApiException.conflict("已拥有该皮肤: " + def.name());
        }
        return new UnlockResult(id, def.name(), price, progress(userId));
    }

    private static String modeLabel(String mode) {
        GameService.ModeRule rule = GameService.MODES.get(mode);
        return rule == null ? mode : rule.name();
    }
}
