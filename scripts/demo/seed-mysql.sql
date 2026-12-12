-- Demo data for the fixed MySQL container. Re-running is safe: tables are
-- created if missing and seed rows use INSERT IGNORE.

CREATE TABLE IF NOT EXISTS demo_events (
    id bigint NOT NULL AUTO_INCREMENT PRIMARY KEY,
    event varchar(40) NOT NULL,
    status varchar(10) NOT NULL,
    latency_ms int NULL,
    success tinyint(1) NOT NULL,
    created_at datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    payload json NULL,
    INDEX demo_events_event_idx (event),
    INDEX demo_events_created_at_idx (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS demo_users (
    id bigint NOT NULL AUTO_INCREMENT PRIMARY KEY,
    name varchar(60) NOT NULL,
    email varchar(120) NOT NULL UNIQUE,
    plan varchar(10) NOT NULL,
    active tinyint(1) NOT NULL,
    created_at datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

INSERT IGNORE INTO demo_events (id, event, status, latency_ms, success, created_at, payload)
WITH RECURSIVE seq (n) AS (
    SELECT 1
    UNION ALL
    SELECT n + 1 FROM seq WHERE n < 240
)
SELECT
    n,
    ELT(1 + MOD(n, 5), 'query.slow', 'query.failed', 'export.done', 'login', 'query.fast'),
    CASE WHEN MOD(n, 5) = 1 OR MOD(n, 11) = 0 THEN 'error' ELSE 'ok' END,
    CASE WHEN MOD(n, 7) = 0 THEN NULL ELSE 10 + MOD(n * 37, 490) END,
    MOD(n, 11) <> 0,
    TIMESTAMP('2026-12-01 00:00:00') + INTERVAL n MINUTE,
    JSON_OBJECT(
        'region', ELT(1 + MOD(n, 4), 'sh', 'bj', 'gz', 'hz'),
        'attempt', 1 + MOD(n, 3)
    )
FROM seq;

INSERT IGNORE INTO demo_users (id, name, email, plan, active, created_at)
WITH RECURSIVE seq (n) AS (
    SELECT 1
    UNION ALL
    SELECT n + 1 FROM seq WHERE n < 30
)
SELECT
    n,
    CONCAT('Demo User ', n),
    CONCAT('user', n, '@example.com'),
    ELT(1 + MOD(n, 3), 'free', 'pro', 'team'),
    MOD(n, 4) <> 0,
    TIMESTAMP('2026-01-15 00:00:00') + INTERVAL n DAY
FROM seq;
