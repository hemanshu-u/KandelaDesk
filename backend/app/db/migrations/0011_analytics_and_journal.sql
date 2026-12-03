-- Phase 10 Analytics and Journal Migration:
-- Enrich session_trades with per-trade spread, slippage & ambiguous-fill flags,
-- plus trade_journal, session_review, and analytics_settings tables.

ALTER TABLE session_trades ADD COLUMN spread_cost TEXT NOT NULL DEFAULT '0.00';
ALTER TABLE session_trades ADD COLUMN slippage_cost TEXT NOT NULL DEFAULT '0.00';
ALTER TABLE session_trades ADD COLUMN ambiguous INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS trade_journal (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    position_id TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    tags_json TEXT NOT NULL DEFAULT '[]',
    emotion TEXT NOT NULL DEFAULT '',
    confidence_rating INTEGER CHECK (confidence_rating IS NULL OR (confidence_rating BETWEEN 1 AND 5)),
    setup_label TEXT NOT NULL DEFAULT '',
    mistakes_json TEXT NOT NULL DEFAULT '[]',
    screenshots_json TEXT NOT NULL DEFAULT '[]',
    hidden INTEGER NOT NULL DEFAULT 0 CHECK (hidden IN (0, 1)),
    created_at_utc TEXT NOT NULL,
    updated_at_utc TEXT NOT NULL,
    UNIQUE (session_id, position_id)
);

CREATE INDEX IF NOT EXISTS idx_trade_journal_session_hidden
    ON trade_journal(session_id, hidden, updated_at_utc);

CREATE INDEX IF NOT EXISTS idx_trade_journal_session_pos
    ON trade_journal(session_id, position_id);

CREATE TABLE IF NOT EXISTS session_review (
    session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
    note TEXT NOT NULL DEFAULT '',
    rating INTEGER CHECK (rating IS NULL OR (rating BETWEEN 1 AND 5)),
    tags_json TEXT NOT NULL DEFAULT '[]',
    created_at_utc TEXT NOT NULL,
    updated_at_utc TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS analytics_settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    session_windows_json TEXT NOT NULL,
    mistakes_checklist_json TEXT NOT NULL,
    risk_free_rate_annual TEXT NOT NULL DEFAULT '0',
    updated_at_utc TEXT NOT NULL
);

INSERT OR IGNORE INTO analytics_settings (
    id,
    session_windows_json,
    mistakes_checklist_json,
    risk_free_rate_annual,
    updated_at_utc
)
VALUES (
    1,
    '[{"name":"Asia","start_utc":"00:00","end_utc":"07:00"},{"name":"London","start_utc":"07:00","end_utc":"13:00"},{"name":"New York","start_utc":"13:00","end_utc":"21:00"}]',
    '["FOMO Entry","Moved SL Wider","Early Exit","Over-Leveraged","Revenge Trade","Ignored Plan"]',
    '0',
    '2026-01-01T00:00:00Z'
);
