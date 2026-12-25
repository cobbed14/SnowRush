-- SnowRush 后端建表脚本（MySQL 8，可重复执行；H2 测试以 MySQL 模式运行同一脚本）
-- 说明：推荐生产用 Flyway，此处用 spring.sql.init 保持零额外依赖。

CREATE TABLE IF NOT EXISTS `user` (
    id            BIGINT AUTO_INCREMENT PRIMARY KEY,
    username      VARCHAR(64)  NOT NULL,
    password_hash VARCHAR(100) NOT NULL,
    nickname      VARCHAR(64)  NOT NULL,
    points        INT          NOT NULL DEFAULT 0,
    banned        TINYINT(1)   NOT NULL DEFAULT 0,
    created_at    DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE KEY uk_user_username (username)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 竞速成绩：只保存 HexGL 已完赛记录；不沿用旧版滑雪的 game_record（避免破坏已有本地数据）。
CREATE TABLE IF NOT EXISTS `race_record` (
    id             BIGINT AUTO_INCREMENT PRIMARY KEY,
    user_id        BIGINT       NOT NULL,
    track          VARCHAR(16)  NOT NULL DEFAULT 'aurora',
    mode           VARCHAR(16)  NOT NULL,
    total_ms       BIGINT       NOT NULL,
    best_lap_ms    BIGINT       NOT NULL,
    laps           INT          NOT NULL,
    top_speed_kph  INT          NOT NULL DEFAULT 0,
    boost_count    INT          NOT NULL DEFAULT 0,
    collisions     INT          NOT NULL DEFAULT 0,
    created_at     DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_race_record_user FOREIGN KEY (user_id) REFERENCES `user` (id),
    KEY idx_race_track_mode_total (track, mode, total_ms),
    KEY idx_race_track_mode_lap (track, mode, best_lap_ms),
    KEY idx_race_user_track_mode (user_id, track, mode)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- v7.2 皮肤商店：已兑换皮肤。星星不单独记账（由各赛制个人最佳按阈值派生，只会增加不会丢失），
-- 已花费星星 = 本表 price_paid 之和；可用余额 = 已获得星星 - 已花费星星。
CREATE TABLE IF NOT EXISTS `user_skin` (
    id          BIGINT AUTO_INCREMENT PRIMARY KEY,
    user_id     BIGINT      NOT NULL,
    skin_id     VARCHAR(32) NOT NULL,
    price_paid  INT         NOT NULL DEFAULT 0,
    created_at  DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at  DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_user_skin_user FOREIGN KEY (user_id) REFERENCES `user` (id),
    UNIQUE KEY uk_user_skin (user_id, skin_id),
    KEY idx_user_skin_user (user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS `admin_user` (
    id            BIGINT AUTO_INCREMENT PRIMARY KEY,
    username      VARCHAR(64)  NOT NULL,
    password_hash VARCHAR(100) NOT NULL,
    created_at    DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE KEY uk_admin_username (username)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS `announcement` (
    id         BIGINT AUTO_INCREMENT PRIMARY KEY,
    title      VARCHAR(128) NOT NULL,
    content    TEXT         NOT NULL,
    admin_id   BIGINT       NOT NULL,
    created_at DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_announcement_admin FOREIGN KEY (admin_id) REFERENCES admin_user (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
