-- Phase 2 Candle Engine Migration:
-- 1. Migrate legacy untouched Phase 1 placeholder 'daily_candle_anchor' ('00:00' at epoch seed)
--    to structured JSON '{"tz":"America/New_York","time":"17:00"}' ("NY 17:00" default).
-- 2. Upgrade any customized plain 'HH:MM' anchor values cleanly to UTC JSON preserving user time.
-- 3. Seed UI theme preference ('dark') and add per-symbol data version + chart preference tables.

UPDATE settings
SET value = '{"tz":"America/New_York","time":"17:00"}'
WHERE key = 'daily_candle_anchor'
  AND value = '00:00'
  AND updated_at_utc = '1970-01-01T00:00:00Z';

UPDATE settings
SET value = '{"tz":"UTC","time":"' || value || '"}'
WHERE key = 'daily_candle_anchor'
  AND value NOT LIKE '{%';

INSERT OR IGNORE INTO settings (key, value, updated_at_utc)
VALUES ('daily_candle_anchor', '{"tz":"America/New_York","time":"17:00"}', '1970-01-01T00:00:00Z');

INSERT OR IGNORE INTO settings (key, value, updated_at_utc)
VALUES ('ui_theme', 'dark', '1970-01-01T00:00:00Z');

CREATE TABLE IF NOT EXISTS symbol_data_versions (
    symbol TEXT PRIMARY KEY,
    version INTEGER NOT NULL DEFAULT 1,
    updated_at_utc TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS chart_symbol_prefs (
    symbol TEXT PRIMARY KEY,
    timeframe TEXT NOT NULL DEFAULT '1H',
    visible_from_utc TEXT,
    visible_to_utc TEXT,
    scale_mode TEXT NOT NULL DEFAULT 'normal',
    invert_scale INTEGER NOT NULL DEFAULT 0,
    updated_at_utc TEXT NOT NULL
);
