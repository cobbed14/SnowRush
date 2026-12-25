package com.snowrush.config;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

import java.sql.Connection;
import java.sql.ResultSet;
import java.sql.ResultSetMetaData;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.Locale;

/**
 * v9.1 幂等结构升级：为已存在的 MySQL 库补齐 race_record.track 列与按赛道前缀的索引。
 * 新库由 db/schema.sql 直接建出完整结构，本组件检测到列/索引已存在时不做任何操作。
 * 不引入 Flyway 依赖（保持零额外依赖）；手动等价 SQL 见 docs/backend-api.md「数据库迁移」。
 */
@Component
public class SchemaUpgrader implements ApplicationRunner {

    private static final Logger log = LoggerFactory.getLogger(SchemaUpgrader.class);

    private final JdbcTemplate jdbc;

    public SchemaUpgrader(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    @Override
    public void run(ApplicationArguments args) {
        try (Connection con = jdbc.getDataSource().getConnection()) {
            if (!hasColumn(con, "race_record", "track")) {
                jdbc.execute("ALTER TABLE race_record ADD COLUMN track VARCHAR(16) NOT NULL DEFAULT 'aurora'");
                int rows = jdbc.update("UPDATE race_record SET track = 'aurora' WHERE track IS NULL OR track = ''");
                log.info("v9.1 迁移：race_record 新增 track 列（历史 {} 条成绩归入 aurora）", rows);
            }
            ensureIndex(con, "race_record", "idx_race_track_mode_total", "track, mode, total_ms");
            ensureIndex(con, "race_record", "idx_race_track_mode_lap", "track, mode, best_lap_ms");
            ensureIndex(con, "race_record", "idx_race_user_track_mode", "user_id, track, mode");
        } catch (SQLException e) {
            throw new IllegalStateException("v9.1 数据库结构升级失败: " + e.getMessage(), e);
        }
    }

    private boolean hasColumn(Connection con, String table, String column) throws SQLException {
        try (Statement st = con.createStatement();
             ResultSet rs = st.executeQuery("SELECT * FROM " + table + " WHERE 1=0")) {
            ResultSetMetaData md = rs.getMetaData();
            for (int i = 1; i <= md.getColumnCount(); i++) {
                if (column.equalsIgnoreCase(md.getColumnName(i))) return true;
            }
            return false;
        }
    }

    private boolean hasIndex(Connection con, String table, String index) throws SQLException {
        java.sql.DatabaseMetaData md = con.getMetaData();
        // MySQL 表名小写、H2 表名大写：两种写法都查一次
        for (String name : new String[]{table, table.toUpperCase(Locale.ROOT)}) {
            try (ResultSet rs = md.getIndexInfo(con.getCatalog(), null, name, false, false)) {
                while (rs.next()) {
                    String idx = rs.getString("INDEX_NAME");
                    if (idx != null && idx.equalsIgnoreCase(index)) return true;
                }
            }
        }
        return false;
    }

    private void ensureIndex(Connection con, String table, String index, String columns) throws SQLException {
        if (hasIndex(con, table, index)) return;
        try {
            jdbc.execute("CREATE INDEX " + index + " ON " + table + " (" + columns + ")");
            log.info("v9.1 迁移：{} 新增索引 {}", table, index);
        } catch (org.springframework.dao.DataAccessException e) {
            // 元数据未检出但索引实际已存在（不同数据库元数据差异）时忽略重复创建
            String msg = String.valueOf(e.getMostSpecificCause().getMessage());
            if (!msg.toLowerCase(Locale.ROOT).contains("exist") && !msg.contains("1061")) {
                throw e;
            }
        }
    }
}
