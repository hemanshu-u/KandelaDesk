CREATE TABLE IF NOT EXISTS chart_indicators (
    id TEXT PRIMARY KEY,
    schema_version INTEGER NOT NULL DEFAULT 1,
    scope_type TEXT NOT NULL CHECK (scope_type IN ('session', 'explorer')),
    session_id TEXT REFERENCES sessions(id) ON DELETE CASCADE,
    symbol TEXT NOT NULL,
    indicator_type TEXT NOT NULL,
    name TEXT NOT NULL DEFAULT '',
    params_json TEXT NOT NULL DEFAULT '{}',
    styles_json TEXT NOT NULL DEFAULT '{}',
    visible INTEGER NOT NULL DEFAULT 1 CHECK (visible IN (0, 1)),
    z_order INTEGER NOT NULL DEFAULT 0,
    created_at_utc TEXT NOT NULL,
    updated_at_utc TEXT NOT NULL,
    CHECK (
        (scope_type = 'explorer' AND session_id IS NULL)
        OR (scope_type = 'session' AND session_id IS NOT NULL)
    )
);

CREATE INDEX IF NOT EXISTS idx_chart_indicators_scope_z
    ON chart_indicators(scope_type, session_id, symbol, z_order, created_at_utc);

CREATE TABLE IF NOT EXISTS indicator_scope_init (
    scope_key TEXT PRIMARY KEY,
    initialized_at_utc TEXT NOT NULL
);
