-- Phase 11 Workspace & Chart Templates Migration:
-- 1. Persisted appearance-only chart templates (indicators, scale mode, colors, legend options).
-- 2. Session & Explorer appearance persistence columns for restart restore and duplicate cloning.

CREATE TABLE IF NOT EXISTS chart_templates (
    id TEXT PRIMARY KEY,
    schema_version INTEGER NOT NULL DEFAULT 1,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    config_json TEXT NOT NULL,
    is_default INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0, 1)),
    created_at_utc TEXT NOT NULL,
    updated_at_utc TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_chart_templates_default_name
    ON chart_templates(is_default, LOWER(name));

ALTER TABLE sessions ADD COLUMN chart_appearance_json TEXT NOT NULL DEFAULT '{}';

ALTER TABLE chart_symbol_prefs ADD COLUMN auto_scale INTEGER NOT NULL DEFAULT 1;
ALTER TABLE chart_symbol_prefs ADD COLUMN appearance_json TEXT NOT NULL DEFAULT '{}';
