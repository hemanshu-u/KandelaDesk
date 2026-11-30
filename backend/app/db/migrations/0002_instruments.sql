-- Phase 0 Instrument Registry Migration: instrument definitions and broker aliases.

CREATE TABLE IF NOT EXISTS instruments (
    symbol TEXT PRIMARY KEY,
    display_name TEXT NOT NULL,
    asset_class TEXT NOT NULL,
    digits INTEGER NOT NULL,
    pip_size REAL NOT NULL,
    tick_size REAL NOT NULL,
    tick_value REAL NOT NULL,
    contract_size REAL NOT NULL,
    lot_min REAL NOT NULL,
    lot_max REAL NOT NULL,
    lot_step REAL NOT NULL,
    base_currency TEXT NOT NULL,
    quote_currency TEXT NOT NULL,
    margin_currency TEXT NOT NULL,
    trading_hours_json TEXT,
    broker_aliases_json TEXT NOT NULL,
    updated_at_utc TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS instrument_aliases (
    alias_normalized TEXT PRIMARY KEY,
    symbol TEXT NOT NULL REFERENCES instruments(symbol) ON DELETE CASCADE,
    raw_alias TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_instrument_aliases_symbol
    ON instrument_aliases(symbol);
