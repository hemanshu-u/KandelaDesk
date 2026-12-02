CREATE TABLE IF NOT EXISTS alert_rules (
    id TEXT PRIMARY KEY,
    schema_version INTEGER NOT NULL DEFAULT 1,
    scope_type TEXT NOT NULL CHECK (scope_type IN ('session', 'explorer')),
    session_id TEXT REFERENCES sessions(id) ON DELETE CASCADE,
    symbol TEXT NOT NULL,
    name TEXT NOT NULL DEFAULT '',
    source_kind TEXT NOT NULL CHECK (source_kind IN ('price', 'indicator')),
    source_field TEXT NOT NULL DEFAULT 'close',
    source_indicator_id TEXT REFERENCES chart_indicators(id) ON DELETE CASCADE,
    source_output_key TEXT NOT NULL DEFAULT '',
    condition TEXT NOT NULL CHECK (
        condition IN ('cross_above', 'cross_below', 'crossing', 'greater_than', 'less_than')
    ),
    target_kind TEXT NOT NULL CHECK (target_kind IN ('value', 'indicator')),
    threshold TEXT NOT NULL DEFAULT '0',
    target_indicator_id TEXT REFERENCES chart_indicators(id) ON DELETE CASCADE,
    target_output_key TEXT NOT NULL DEFAULT '',
    timeframe TEXT NOT NULL DEFAULT 'current',
    trigger_mode TEXT NOT NULL DEFAULT 'once_only' CHECK (
        trigger_mode IN ('once_only', 'once_per_bar', 'once_per_bar_close')
    ),
    enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
    triggered_count INTEGER NOT NULL DEFAULT 0,
    last_triggered_at_utc TEXT,
    last_triggered_bar_utc TEXT,
    message TEXT NOT NULL DEFAULT '',
    sound_enabled INTEGER NOT NULL DEFAULT 1 CHECK (sound_enabled IN (0, 1)),
    sound_cue TEXT NOT NULL DEFAULT 'alert_ping',
    desktop_notification INTEGER NOT NULL DEFAULT 1 CHECK (desktop_notification IN (0, 1)),
    popup_toast INTEGER NOT NULL DEFAULT 1 CHECK (popup_toast IN (0, 1)),
    color TEXT NOT NULL DEFAULT '#f59e0b',
    expires_at_utc TEXT,
    created_at_utc TEXT NOT NULL,
    updated_at_utc TEXT NOT NULL,
    CHECK (
        (scope_type = 'explorer' AND session_id IS NULL)
        OR (scope_type = 'session' AND session_id IS NOT NULL)
    )
);

CREATE INDEX IF NOT EXISTS idx_alert_rules_scope
    ON alert_rules(scope_type, session_id, symbol, created_at_utc);

CREATE TABLE IF NOT EXISTS alert_events (
    id TEXT PRIMARY KEY,
    rule_id TEXT REFERENCES alert_rules(id) ON DELETE SET NULL,
    scope_type TEXT NOT NULL CHECK (scope_type IN ('session', 'explorer')),
    session_id TEXT REFERENCES sessions(id) ON DELETE CASCADE,
    symbol TEXT NOT NULL,
    timeframe TEXT NOT NULL,
    rule_name TEXT NOT NULL,
    condition TEXT NOT NULL,
    source_label TEXT NOT NULL,
    target_label TEXT NOT NULL,
    trigger_price TEXT NOT NULL,
    source_value TEXT NOT NULL,
    target_value TEXT NOT NULL,
    bar_time_utc TEXT NOT NULL,
    triggered_at_utc TEXT NOT NULL,
    message TEXT NOT NULL DEFAULT '',
    acknowledged INTEGER NOT NULL DEFAULT 0 CHECK (acknowledged IN (0, 1))
);

CREATE INDEX IF NOT EXISTS idx_alert_events_scope_time
    ON alert_events(scope_type, session_id, symbol, triggered_at_utc DESC);
