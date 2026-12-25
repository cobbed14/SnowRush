package com.snowrush.repository;

import com.snowrush.domain.RaceRecord;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.jdbc.support.GeneratedKeyHolder;
import org.springframework.jdbc.support.KeyHolder;
import org.springframework.stereotype.Repository;

import java.util.List;

/** 竞速成绩持久化：只保存已完赛记录，榜单以总用时升序。 */
@Repository
public class RaceRecordRepository {

    private static final RowMapper<RaceRecord> MAPPER = (rs, i) -> {
        RaceRecord r = new RaceRecord();
        r.setId(rs.getLong("id"));
        r.setUserId(rs.getLong("user_id"));
        r.setTrack(rs.getString("track"));
        r.setMode(rs.getString("mode"));
        r.setTotalMs(rs.getLong("total_ms"));
        r.setBestLapMs(rs.getLong("best_lap_ms"));
        r.setLaps(rs.getInt("laps"));
        r.setTopSpeedKph(rs.getInt("top_speed_kph"));
        r.setBoostCount(rs.getInt("boost_count"));
        r.setCollisions(rs.getInt("collisions"));
        r.setCreatedAt(rs.getTimestamp("created_at").toLocalDateTime());
        return r;
    };

    private final JdbcTemplate jdbc;

    public RaceRecordRepository(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public int insert(RaceRecord record) {
        KeyHolder keys = new GeneratedKeyHolder();
        jdbc.update(con -> {
            var ps = con.prepareStatement(
                    "INSERT INTO race_record (user_id, track, mode, total_ms, best_lap_ms, laps, top_speed_kph, boost_count, collisions) VALUES (?,?,?,?,?,?,?,?,?)",
                    new String[]{"id"});
            ps.setLong(1, record.getUserId());
            ps.setString(2, record.getTrack());
            ps.setString(3, record.getMode());
            ps.setLong(4, record.getTotalMs());
            ps.setLong(5, record.getBestLapMs());
            ps.setInt(6, record.getLaps());
            ps.setInt(7, record.getTopSpeedKph());
            ps.setInt(8, record.getBoostCount());
            ps.setInt(9, record.getCollisions());
            return ps;
        }, keys);
        record.setId(keys.getKey().longValue());
        return 1;
    }

    public List<RaceRecord> findByUser(Long userId, String mode, int limit) {
        return findByUser(userId, null, mode, limit);
    }

    /** 按可选赛道与赛制过滤用户成绩（track/mode 为 null 或空白表示不过滤）；最新提交在前。 */
    public List<RaceRecord> findByUser(Long userId, String track, String mode, int limit) {
        StringBuilder sql = new StringBuilder("SELECT * FROM race_record WHERE user_id = ?");
        java.util.List<Object> args = new java.util.ArrayList<>();
        args.add(userId);
        if (track != null && !track.isBlank()) {
            sql.append(" AND track = ?");
            args.add(track);
        }
        if (mode != null && !mode.isBlank()) {
            sql.append(" AND mode = ?");
            args.add(mode);
        }
        sql.append(" ORDER BY id DESC LIMIT ?");
        args.add(limit);
        return jdbc.query(sql.toString(), MAPPER, args.toArray());
    }

    public List<RaceRecord> findAll(String mode, int limit) {
        if (mode == null || mode.isBlank()) {
            return jdbc.query("SELECT * FROM race_record ORDER BY id DESC LIMIT ?", MAPPER, limit);
        }
        return jdbc.query("SELECT * FROM race_record WHERE mode = ? ORDER BY id DESC LIMIT ?",
                MAPPER, mode, limit);
    }

    /** 某用户在某赛道某赛制下的个人最佳：先比总用时，再比最快单圈，最后取更早提交的记录。 */
    public RaceRecord findBestByUser(Long userId, String track, String mode) {
        List<RaceRecord> rows = jdbc.query("""
                SELECT * FROM race_record
                WHERE user_id = ? AND track = ? AND mode = ?
                ORDER BY total_ms ASC, best_lap_ms ASC, id ASC
                LIMIT 1
                """, MAPPER, userId, track, mode);
        return rows.isEmpty() ? null : rows.get(0);
    }

    /**
     * 每用户只保留个人最佳一行的竞速排行榜（按赛道 + 赛制隔离；总用时升序、同成绩时最快单圈优先）。
     * MySQL 8 与 H2（MySQL 模式）均支持窗口函数，避免 GROUP BY 在 ONLY_FULL_GROUP_BY 下不确定。
     */
    public List<RaceRecord> leaderboard(String track, String mode, int limit) {
        return jdbc.query("""
                SELECT id, user_id, track, mode, total_ms, best_lap_ms, laps, top_speed_kph,
                       boost_count, collisions, created_at
                FROM (
                    SELECT r.*,
                           ROW_NUMBER() OVER (
                               PARTITION BY user_id
                               ORDER BY total_ms ASC, best_lap_ms ASC, id ASC
                           ) AS rn
                    FROM race_record r
                    WHERE track = ? AND mode = ?
                ) ranked
                WHERE rn = 1
                ORDER BY total_ms ASC, best_lap_ms ASC, id ASC
                LIMIT ?
                """, MAPPER, track, mode, limit);
    }
}
