-- Phase 5 Sessions & Dashboard Migration: backtest sessions, atomic state blobs, closed trades, equity curve & templates.

CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    strategy_name TEXT NOT NULL,
    notes TEXT NOT NULL DEFAULT '',
    tags_json TEXT NOT NULL DEFAULT '[]',
    symbol TEXT NOT NULL,
    timeframe_last_used TEXT NOT NULL DEFAULT '1H',
    date_range_start_utc TEXT NOT NULL,
    date_range_end_utc TEXT NOT NULL,
    replay_start_utc TEXT NOT NULL,
    status TEXT NOT NULL,
    pre_archive_status TEXT,
    created_at_utc TEXT NOT NULL,
    updated_at_utc TEXT NOT NULL,
    last_opened_at_utc TEXT,
    ended_at_utc TEXT,
    end_reason TEXT,
    account_config_json TEXT NOT NULL,
    cost_config_json TEXT NOT NULL,
    risk_config_json TEXT NOT NULL,
    challenge_config_json TEXT NOT NULL,
    conversion_rates_json TEXT NOT NULL,
    schema_version INTEGER NOT NULL DEFAULT 1,
    data_version INTEGER NOT NULL DEFAULT 1,
    summary_json TEXT NOT NULL DEFAULT '{}'
);

CREATE INDEX IF NOT EXISTS idx_sessions_status ON sessions(status);
CREATE INDEX IF NOT EXISTS idx_sessions_strategy ON sessions(strategy_name);
CREATE INDEX IF NOT EXISTS idx_sessions_symbol ON sessions(symbol);
CREATE INDEX IF NOT EXISTS idx_sessions_last_opened ON sessions(last_opened_at_utc);
CREATE INDEX IF NOT EXISTS idx_sessions_created ON sessions(created_at_utc);

CREATE TABLE IF NOT EXISTS session_state (
    session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
    replay_state_json TEXT NOT NULL,
    runtime_state_json TEXT NOT NULL,
    chart_state_json TEXT NOT NULL,
    storage_mode TEXT NOT NULL DEFAULT 'inline',
    blob_path TEXT,
    blob_sha256 TEXT,
    backup_blob_path TEXT,
    backup_sha256 TEXT,
    saved_at_utc TEXT NOT NULL,
    state_version INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS session_trades (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    position_id TEXT NOT NULL,
    symbol TEXT NOT NULL,
    side TEXT NOT NULL,
    volume TEXT NOT NULL,
    open_time_utc TEXT NOT NULL,
    close_time_utc TEXT NOT NULL,
    open_price TEXT NOT NULL,
    close_price TEXT NOT NULL,
    gross_pnl TEXT NOT NULL,
    commission TEXT NOT NULL,
    swap TEXT NOT NULL,
    net_pnl TEXT NOT NULL,
    close_reason TEXT NOT NULL,
    r_multiple TEXT,
    mae_money TEXT,
    mfe_money TEXT
);

CREATE INDEX IF NOT EXISTS idx_session_trades_session
    ON session_trades(session_id, close_time_utc);

CREATE TABLE IF NOT EXISTS session_equity (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    point_index INTEGER NOT NULL,
    time_utc TEXT NOT NULL,
    balance TEXT NOT NULL,
    equity TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_session_equity_session
    ON session_equity(session_id, point_index);

CREATE TABLE IF NOT EXISTS session_templates (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    config_json TEXT NOT NULL,
    is_default INTEGER NOT NULL DEFAULT 0,
    created_at_utc TEXT NOT NULL,
    updated_at_utc TEXT NOT NULL
);
