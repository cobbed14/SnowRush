package com.snowrush;

import com.snowrush.domain.RaceRecord;
import com.snowrush.domain.User;
import com.snowrush.game.GameService;
import com.snowrush.repository.UserRepository;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.transaction.annotation.Transactional;

import java.util.List;

import static org.junit.jupiter.api.Assertions.*;

/**
 * HexGL 竞速排行榜规则（v9.1：按「赛道 × 赛制」隔离）：
 * 同一赛道同一赛制按完赛总用时升序，每用户只取个人最佳一次；不同赛道/赛制互不混合。
 * 同时验证服务端按赛制确定圈数、遥测合理性校验与积分发放。
 */
@ActiveProfiles("test")
@SpringBootTest(properties = "spring.datasource.url=jdbc:h2:mem:gamedb;MODE=MySQL;DB_CLOSE_DELAY=-1")
@Transactional
class GameServiceTest {

    private static final String AURORA = "aurora";

    @Autowired
    GameService gameService;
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

    private void submit(long userId, String mode, long totalMs, long bestLapMs) {
        submitOn(userId, AURORA, mode, totalMs, bestLapMs);
    }

    private void submitOn(long userId, String track, String mode, long totalMs, long bestLapMs) {
        User user = users.findById(userId).orElseThrow();
        gameService.submitScore(user, track, mode, totalMs, bestLapMs, 720, 3, 1);
    }

    @Test
    void circuitOrdersByAscendingTotalTime() {
        long alice = registerUser("alice_t");
        long bob = registerUser("bob_t");
        long carol = registerUser("carol_t");

        // alice: 210s, 190s（最佳 190s）；bob: 195s；carol: 220s
        submit(alice, "circuit", 210_000, 68_000);
        submit(bob, "circuit", 195_000, 63_000);
        submit(alice, "circuit", 190_000, 61_500);
        submit(carol, "circuit", 220_000, 72_000);

        List<RaceRecord> board = gameService.leaderboard(AURORA, "circuit", 10);
        assertEquals(3, board.size(), "每用户只取最佳一次");
        assertEquals(alice, board.get(0).getUserId());
        assertEquals(190_000, board.get(0).getTotalMs());
        assertEquals(bob, board.get(1).getUserId());
        assertEquals(carol, board.get(2).getUserId());
        assertEquals(3, board.get(0).getLaps(), "圈数由服务端按赛制写入");
        assertEquals(AURORA, board.get(0).getTrack());
    }

    @Test
    void sprintIsSingleLapAndRanksFastestFirst() {
        long alice = registerUser("alice_s");
        long bob = registerUser("bob_s");
        submit(alice, "sprint", 62_500, 62_500);
        submit(bob, "sprint", 59_800, 59_800);
        List<RaceRecord> board = gameService.leaderboard(AURORA, "sprint", 10);
        assertEquals(bob, board.get(0).getUserId());
        assertEquals(alice, board.get(1).getUserId());
        assertEquals(1, board.get(0).getLaps());
    }

    @Test
    void grandprixHasItsOwnLeaderboardAndTieBreaksByBestLap() {
        long alice = registerUser("alice_g");
        long bob = registerUser("bob_g");
        submit(alice, "grandprix", 181_000, 60_300);
        submit(bob, "grandprix", 181_000, 60_100);
        List<RaceRecord> board = gameService.leaderboard(AURORA, "grandprix", 10);
        assertEquals(2, board.size());
        assertEquals(bob, board.get(0).getUserId(), "总用时相同则最快单圈更快者在前");
        assertTrue(gameService.leaderboard(AURORA, "circuit", 10).isEmpty(), "赛制榜单互不混合");
    }

    @Test
    void leaderboardsAreIndependentPerTrack() {
        long alice = registerUser("alice_tr");
        long bob = registerUser("bob_tr");
        submitOn(alice, "neon", "sprint", 120_000, 120_000);
        submitOn(bob, "solar", "sprint", 95_000, 95_000);
        submitOn(bob, "neon", "sprint", 118_000, 118_000);

        List<RaceRecord> neon = gameService.leaderboard("neon", "sprint", 10);
        List<RaceRecord> solar = gameService.leaderboard("solar", "sprint", 10);
        assertEquals(2, neon.size());
        assertEquals(bob, neon.get(0).getUserId(), "同赛道内按用时升序");
        assertEquals(1, solar.size(), "不同赛道不混榜");
        assertEquals(bob, solar.get(0).getUserId());
        assertTrue(gameService.leaderboard("magma", "sprint", 10).isEmpty(), "无成绩赛道为空榜");
        assertEquals(120_000, gameService.personalBest(alice, "neon", "sprint").getTotalMs());
        assertThrows(RuntimeException.class, () -> gameService.personalBest(alice, "solar", "sprint"),
                "个人最佳按赛道隔离：alice 在 solar 无成绩");
    }

    @Test
    void defaultLeaderboardUsesAuroraAndCircuit() {
        long u = registerUser("default_g");
        submit(u, "circuit", 201_000, 66_000);
        assertEquals(1, gameService.leaderboard(null, null, 10).size(), "缺省 track=aurora、mode=circuit");
        assertEquals(1, gameService.leaderboard("", "circuit", 10).size());
        assertEquals(0, gameService.leaderboard("magma", "circuit", 10).size());
    }

    @Test
    void invalidModeOrTrackRejected() {
        long u = registerUser("dave_x");
        User user = users.findById(u).orElseThrow();
        assertThrows(RuntimeException.class,
                () -> gameService.submitScore(user, AURORA, "endless", 60_000, 59_000, 720, 3, 1));
        assertThrows(RuntimeException.class,
                () -> gameService.submitScore(user, "luna", "sprint", 60_000, 60_000, 720, 3, 1),
                "未知赛道必须拒绝");
        assertThrows(RuntimeException.class, () -> gameService.leaderboard(AURORA, "time", 10));
        assertThrows(RuntimeException.class, () -> gameService.leaderboard("luna", "sprint", 10));
    }

    @Test
    void implausibleTelemetryRejected() {
        User user = users.findById(registerUser("eve_x")).orElseThrow();
        // 旧滑雪字段不再被接受为成绩
        assertThrows(RuntimeException.class,
                () -> gameService.submitScore(user, AURORA, "time", 45_000, 45_000, 720, 0, 0));
        // 完赛时间过短 / 圈速大于总用时 / 最快圈*圈数 > 总用时
        assertThrows(RuntimeException.class,
                () -> gameService.submitScore(user, AURORA, "sprint", 1_000, 1_000, 720, 0, 0));
        assertThrows(RuntimeException.class,
                () -> gameService.submitScore(user, AURORA, "sprint", 60_000, 61_000, 720, 0, 0));
        assertThrows(RuntimeException.class,
                () -> gameService.submitScore(user, AURORA, "circuit", 150_000, 60_000, 720, 0, 0));
        // 极速 / 计数越界
        assertThrows(RuntimeException.class,
                () -> gameService.submitScore(user, AURORA, "circuit", 200_000, 61_000, 0, 0, 0));
        assertThrows(RuntimeException.class,
                () -> gameService.submitScore(user, AURORA, "circuit", 200_000, 61_000, 720, -1, 0));
        assertThrows(RuntimeException.class,
                () -> gameService.submitScore(user, AURORA, "circuit", 200_000, 61_000, 720, 0, -1));
    }

    @Test
    void pointsAreCalculatedByPerformanceAndAdded() {
        long u = registerUser("frank");
        User user = users.findById(u).orElseThrow();
        // sprint: 基础 150 + (80000-70000)/1000*2 = +20，3 次碰撞? 这里传 2 次 => -10
        var result = gameService.submitScore(user, AURORA, "sprint", 70_000, 70_000, 690, 3, 2);
        assertEquals(160, result.pointsAwarded());
        User after = users.findById(u).orElseThrow();
        assertEquals(160, after.getPoints());
        RaceRecord best = gameService.personalBest(u, AURORA, "sprint");
        assertEquals(70_000, best.getTotalMs());
        assertEquals(1, result.rank());
        assertEquals(70_000, result.bestTotalMs());
        assertEquals(AURORA, result.track());
    }

    @Test
    void collisionsReducePointsButNeverBelowZero() {
        var rule = GameService.MODES.get("grandprix");
        int fastClean = GameService.pointsFor(rule, 170_000, 0);
        int fastDirty = GameService.pointsFor(rule, 170_000, 410);
        assertTrue(fastClean > fastDirty);
        assertTrue(GameService.pointsFor(rule, 3_500_000, 500) >= 0);
    }
}
