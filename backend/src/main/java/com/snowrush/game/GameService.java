package com.snowrush.game;

import com.snowrush.common.ApiException;
import com.snowrush.domain.RaceRecord;
import com.snowrush.domain.User;
import com.snowrush.repository.RaceRecordRepository;
import com.snowrush.repository.UserRepository;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.List;
import java.util.Map;

/**
 * HexGL 竞速数据：校验完赛遥测、写入成绩、发放车队积分、计算个人最佳与排行榜。
 *
 * 三个赛制均按 totalMs 升序排名；laps 由服务端按赛制确定，不信任客户端上报。
 * 积分由服务端按赛制基础分、相对标准圈速的加成以及碰撞扣分计算。
 */
@Service
public class GameService {

    public record ModeRule(String name, int laps, long parMs, int basePoints, int pointsPerSecond, int collisionPenalty) {}

    public static final Map<String, ModeRule> MODES = Map.of(
            "sprint", new ModeRule("单圈冲刺", 1, 80_000L, 150, 2, 5),
            "circuit", new ModeRule("三圈正赛", 3, 240_000L, 350, 1, 5),
            "grandprix", new ModeRule("极速大奖赛", 3, 240_000L, 500, 1, 8)
    );
    public static final String DEFAULT_MODE = "circuit";
    public static final long MIN_TOTAL_MS = 5_000L;
    public static final long MAX_TOTAL_MS = 3_600_000L;
    public static final long MIN_LAP_MS = 2_000L;

    private final RaceRecordRepository records;
    private final UserRepository users;
    private final AchievementService achievements;

    public GameService(RaceRecordRepository records, UserRepository users, AchievementService achievements) {
        this.records = records;
        this.users = users;
        this.achievements = achievements;
    }

    /**
     * 校验并入库一场已完成的 HexGL 竞速，同时发放车队积分。
     * 遥测合理性校验：单圈下限、最快圈不慢于平均圈、总时长上限、极速与事件计数范围。
     */
    @Transactional
    public SubmitResult submitScore(User user, String track, String mode, long totalMs, long bestLapMs,
                                   int topSpeedKph, int boostCount, int collisions) {
        String trackId = TrackCatalog.resolve(track);
        ModeRule rule = MODES.get(mode);
        if (rule == null) {
            throw ApiException.badRequest("非法竞速赛制: " + mode);
        }
        if (totalMs < MIN_TOTAL_MS || totalMs > MAX_TOTAL_MS) {
            throw ApiException.badRequest("totalMs 须在 " + MIN_TOTAL_MS + ".." + MAX_TOTAL_MS + "（仅接受完赛成绩）");
        }
        if (bestLapMs < MIN_LAP_MS || bestLapMs > totalMs) {
            throw ApiException.badRequest("bestLapMs 须在 " + MIN_LAP_MS + "..totalMs");
        }
        // 最快单圈不可能慢于平均圈：bestLapMs * laps 必须不超过总用时。
        if (bestLapMs * rule.laps() > totalMs) {
            throw ApiException.badRequest("最快单圈与总用时矛盾：该赛制应为 " + rule.laps() + " 圈");
        }
        if (topSpeedKph < 1 || topSpeedKph > 2_000) {
            throw ApiException.badRequest("topSpeedKph 须在 1..2000");
        }
        if (boostCount < 0 || boostCount > 10_000) {
            throw ApiException.badRequest("boostCount 须在 0..10000");
        }
        if (collisions < 0 || collisions > 100_000) {
            throw ApiException.badRequest("collisions 须在 0..100000");
        }

        RaceRecord record = new RaceRecord();
        record.setUserId(user.getId());
        record.setTrack(trackId);
        record.setMode(mode);
        record.setTotalMs(totalMs);
        record.setBestLapMs(bestLapMs);
        record.setLaps(rule.laps());
        record.setTopSpeedKph(topSpeedKph);
        record.setBoostCount(boostCount);
        record.setCollisions(collisions);
        records.insert(record);

        int points = pointsFor(rule, totalMs, collisions);
        users.addPoints(user.getId(), points);

        RaceRecord best = personalBest(user.getId(), trackId, mode);
        int rank = rankOf(user.getId(), trackId, mode);
        // v9.1 成就星星：本场星级按（赛道, 赛制）阈值评定；累计与余额来自同一事务内刚写入的成绩。
        int stars = achievements.starsFor(trackId, mode, totalMs);
        AchievementService.Progress progress = achievements.progress(user.getId());
        return new SubmitResult(record.getId(), trackId, best.getTotalMs(), best.getBestLapMs(), rank, points,
                stars, progress.earnedStars(), progress.balanceStars());
    }

    /** 可解释的积分规则：基础分 + 每快于标准用时 1 秒的加成（封顶 ±），再扣碰撞分。 */
    public static int pointsFor(ModeRule rule, long totalMs, int collisions) {
        long savedSeconds = Math.floorDiv(rule.parMs() - totalMs, 1000L);
        long bonus = savedSeconds * rule.pointsPerSecond();
        bonus = Math.max(-rule.basePoints() / 2L, Math.min(500L, bonus));
        long penalty = Math.min(200L, (long) collisions * rule.collisionPenalty());
        return (int) Math.max(0L, rule.basePoints() + bonus - penalty);
    }

    public List<RaceRecord> myRecords(User user, String track, String mode, int limit) {
        String trackId = (track == null || track.isBlank()) ? null : TrackCatalog.resolve(track);
        if (mode != null && !mode.isBlank() && !MODES.containsKey(mode)) {
            throw ApiException.badRequest("非法竞速赛制: " + mode);
        }
        return records.findByUser(user.getId(), trackId, mode, clampLimit(limit));
    }

    public List<RaceRecord> leaderboard(String track, String mode, int limit) {
        String trackId = TrackCatalog.resolve(track);
        String selected = (mode == null || mode.isBlank()) ? DEFAULT_MODE : mode;
        if (!MODES.containsKey(selected)) {
            throw ApiException.badRequest("非法竞速赛制: " + selected);
        }
        return records.leaderboard(trackId, selected, clampLimit(limit));
    }

    /** 用户某赛道某赛制的个人最佳记录；没有记录时抛 404。 */
    public RaceRecord personalBest(Long userId, String track, String mode) {
        String trackId = TrackCatalog.resolve(track);
        if (!MODES.containsKey(mode)) {
            throw ApiException.badRequest("非法竞速赛制: " + mode);
        }
        RaceRecord best = records.findBestByUser(userId, trackId, mode);
        if (best == null) throw ApiException.notFound("尚无该赛道该赛制记录");
        return best;
    }

    /** 用户在指定赛道指定赛制排行榜中的名次（1 起）；有待提交记录时必存在。 */
    public int rankOf(Long userId, String track, String mode) {
        List<RaceRecord> board = records.leaderboard(track, mode, Integer.MAX_VALUE);
        for (int i = 0; i < board.size(); i++) {
            if (board.get(i).getUserId().equals(userId)) return i + 1;
        }
        return 0;
    }

    private static int clampLimit(int limit) {
        return Math.max(1, Math.min(limit, 100));
    }

    /**
     * 成绩提交结果：recordId 为本次记录，track 为归一化后的赛道 id（缺省 aurora）；
     * bestTotalMs/bestLapMs 为该赛道该赛制下的个人最佳；
     * stars 为本场星级（0–3），starsTotal 为累计已获得星星，balanceStars 为当前可用星星余额（已获得 - 已花费）。
     */
    public record SubmitResult(long recordId, String track, long bestTotalMs, long bestLapMs, int rank,
                               int pointsAwarded, int stars, int starsTotal, int balanceStars) {}
}
