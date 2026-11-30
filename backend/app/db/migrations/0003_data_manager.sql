-- Phase 1 Data Manager Migration: sources, resolution segments, import jobs,
-- validation issues, quarantined rows, seams, and default timezone settings.

CREATE TABLE IF NOT EXISTS data_sources (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    file_path TEXT NOT NULL,
    file_hash TEXT NOT NULL,
    imported_at TEXT NOT NULL,
    importer_version TEXT NOT NULL,
    original_timezone TEXT NOT NULL,
    priority INTEGER NOT NULL DEFAULT 100,
    row_count INTEGER NOT NULL,
    status TEXT NOT NULL,
    spread_unit TEXT,
    notes TEXT
);

CREATE INDEX IF NOT EXISTS idx_data_sources_file_hash
    ON data_sources(file_hash);

CREATE TABLE IF NOT EXISTS data_segments (
    id TEXT PRIMARY KEY,
    symbol TEXT NOT NULL REFERENCES instruments(symbol),
    native_resolution TEXT NOT NULL,
    start_utc TEXT NOT NULL,
    end_utc TEXT NOT NULL,
    row_count INTEGER NOT NULL,
    source_id TEXT NOT NULL REFERENCES data_sources(id) ON DELETE CASCADE,
    quality_score REAL NOT NULL,
    quality_breakdown_json TEXT NOT NULL,
    has_spread INTEGER NOT NULL,
    spread_from_utc TEXT,
    has_volume INTEGER NOT NULL,
    is_active INTEGER NOT NULL DEFAULT 1,
    notes TEXT
);

CREATE INDEX IF NOT EXISTS idx_data_segments_symbol_res
    ON data_segments(symbol, native_resolution, start_utc);

CREATE INDEX IF NOT EXISTS idx_data_segments_source
    ON data_segments(source_id);

CREATE TABLE IF NOT EXISTS import_jobs (
    id TEXT PRIMARY KEY,
    status TEXT NOT NULL,
    progress REAL NOT NULL DEFAULT 0.0,
    stage TEXT NOT NULL,
    total_files INTEGER NOT NULL DEFAULT 1,
    processed_files INTEGER NOT NULL DEFAULT 0,
    started_at TEXT NOT NULL,
    finished_at TEXT,
    error TEXT,
    report_json TEXT
);

CREATE TABLE IF NOT EXISTS validation_issues (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    job_id TEXT NOT NULL REFERENCES import_jobs(id) ON DELETE CASCADE,
    source_id TEXT REFERENCES data_sources(id) ON DELETE CASCADE,
    symbol TEXT NOT NULL,
    severity TEXT NOT NULL,
    type TEXT NOT NULL,
    start_utc TEXT,
    end_utc TEXT,
    count INTEGER NOT NULL,
    details_json TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_validation_issues_symbol
    ON validation_issues(symbol);

CREATE INDEX IF NOT EXISTS idx_validation_issues_job
    ON validation_issues(job_id);

CREATE TABLE IF NOT EXISTS quarantined_rows (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    job_id TEXT NOT NULL REFERENCES import_jobs(id) ON DELETE CASCADE,
    source_id TEXT REFERENCES data_sources(id) ON DELETE CASCADE,
    symbol TEXT NOT NULL,
    row_number INTEGER,
    raw_time TEXT,
    time_utc TEXT,
    reason TEXT NOT NULL,
    raw_row_json TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_quarantined_rows_job
    ON quarantined_rows(job_id);

CREATE INDEX IF NOT EXISTS idx_quarantined_rows_symbol
    ON quarantined_rows(symbol);

CREATE TABLE IF NOT EXISTS source_seams (
    id TEXT PRIMARY KEY,
    symbol TEXT NOT NULL REFERENCES instruments(symbol),
    left_source_id TEXT NOT NULL REFERENCES data_sources(id) ON DELETE CASCADE,
    right_source_id TEXT NOT NULL REFERENCES data_sources(id) ON DELETE CASCADE,
    left_resolution TEXT NOT NULL,
    right_resolution TEXT NOT NULL,
    seam_time_utc TEXT NOT NULL,
    overlap_start_utc TEXT,
    overlap_end_utc TEXT,
    overlap_bars INTEGER NOT NULL DEFAULT 0,
    max_price_diff REAL,
    mean_abs_price_diff REAL,
    gap_seconds INTEGER,
    notes TEXT
);

CREATE INDEX IF NOT EXISTS idx_source_seams_symbol
    ON source_seams(symbol);

-- Seed default app settings (user can override anytime; never overwrite existing user choice)
INSERT OR IGNORE INTO settings (key, value, updated_at_utc)
VALUES ('display_timezone', 'Asia/Kolkata', '1970-01-01T00:00:00Z');

INSERT OR IGNORE INTO settings (key, value, updated_at_utc)
VALUES ('daily_candle_anchor', '00:00', '1970-01-01T00:00:00Z');
