-- Phase 3 Replay Engine Migration: remember the user's last replay position per symbol.

CREATE TABLE IF NOT EXISTS replay_last_positions (
    symbol TEXT PRIMARY KEY,
    cursor_utc TEXT NOT NULL,
    replay_time_utc TEXT NOT NULL,
    viewed_timeframe TEXT NOT NULL,
    native_resolution TEXT NOT NULL,
    speed REAL NOT NULL DEFAULT 1.0,
    speed_mode TEXT NOT NULL DEFAULT 'bars_per_sec',
    step_unit TEXT NOT NULL DEFAULT 'native',
    data_version INTEGER NOT NULL DEFAULT 1,
    updated_at_utc TEXT NOT NULL
);
