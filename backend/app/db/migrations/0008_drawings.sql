CREATE TABLE IF NOT EXISTS chart_drawings (
    id TEXT PRIMARY KEY,
    schema_version INTEGER NOT NULL DEFAULT 1,
    scope_type TEXT NOT NULL CHECK (scope_type IN ('session', 'explorer')),
    session_id TEXT REFERENCES sessions(id) ON DELETE CASCADE,
    symbol TEXT NOT NULL,
    tool_type TEXT NOT NULL CHECK (
        tool_type IN (
            'trendline',
            'ray',
            'horizontal_line',
            'vertical_line',
            'rectangle',
            'parallel_channel',
            'fib_retracement',
            'fib_extension',
            'text',
            'arrow'
        )
    ),
    name TEXT NOT NULL DEFAULT '',
    anchors_json TEXT NOT NULL,
    props_json TEXT NOT NULL DEFAULT '{}',
    visible_timeframes_json TEXT NOT NULL DEFAULT '[]',
    z_order INTEGER NOT NULL DEFAULT 0,
    locked INTEGER NOT NULL DEFAULT 0 CHECK (locked IN (0, 1)),
    hidden INTEGER NOT NULL DEFAULT 0 CHECK (hidden IN (0, 1)),
    created_at_utc TEXT NOT NULL,
    updated_at_utc TEXT NOT NULL,
    CHECK (
        (scope_type = 'explorer' AND session_id IS NULL)
        OR (scope_type = 'session' AND session_id IS NOT NULL)
    )
);

CREATE INDEX IF NOT EXISTS idx_chart_drawings_session_symbol_z
    ON chart_drawings(session_id, symbol, z_order, created_at_utc);

CREATE INDEX IF NOT EXISTS idx_chart_drawings_explorer_symbol_z
    ON chart_drawings(scope_type, symbol, z_order, created_at_utc);

CREATE TABLE IF NOT EXISTS drawing_tool_defaults (
    tool_type TEXT PRIMARY KEY,
    props_json TEXT NOT NULL DEFAULT '{}',
    updated_at_utc TEXT NOT NULL
);
