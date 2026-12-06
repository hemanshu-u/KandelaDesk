"""InstrumentRegistry protocol and SQLite-backed implementation."""

from __future__ import annotations

import json
import sqlite3
import sys
from pathlib import Path
from typing import Protocol, runtime_checkable

from app.core.errors import ConflictError, StorageError
from app.core.timeframes import format_iso_utc, utc_now
from app.db.connection import SQLiteConnectionManager
from app.instruments.models import AssetClass, Instrument, MarginMode, TradingHoursHint


def _resolve_default_presets_path() -> Path:
    local = Path(__file__).resolve().parent / "presets.json"
    if local.is_file():
        return local
    meipass = getattr(sys, "_MEIPASS", None)
    if meipass:
        bundled = Path(meipass) / "app" / "instruments" / "presets.json"
        if bundled.is_file():
            return bundled
    return local


DEFAULT_PRESETS_PATH = _resolve_default_presets_path()


@runtime_checkable
class InstrumentRegistry(Protocol):
    """Contract for resolving, listing, and persisting instrument metadata."""

    def get(self, symbol: str) -> Instrument | None:
        """Return an instrument by canonical symbol, or None if missing."""
        ...

    def list(self) -> list[Instrument]:
        """Return all registered instruments ordered by canonical symbol."""
        ...

    def upsert(self, instrument: Instrument) -> Instrument:
        """Create or update an instrument definition and its alias mappings."""
        ...

    def delete(self, symbol: str) -> bool:
        """Delete an instrument by canonical symbol; return True if removed."""
        ...

    def resolve_alias(self, name: str) -> Instrument | None:
        """Resolve either a canonical symbol or a broker alias to an Instrument."""
        ...


def load_instrument_presets(presets_path: Path | None = None) -> list[Instrument]:
    """Load instrument presets from a JSON data file (never hardcoded in logic)."""
    path = presets_path or DEFAULT_PRESETS_PATH
    if not path.exists():
        raise StorageError(
            "Instrument presets data file not found.",
            details={"presets_path": str(path)},
        )
    raw = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(raw, list):
        raise StorageError(
            "Instrument presets file must contain a JSON array.",
            details={"presets_path": str(path)},
        )
    return [Instrument.model_validate(item) for item in raw]


class SqliteInstrumentRegistry:
    """SQLite-persisted implementation of `InstrumentRegistry`."""

    def __init__(self, conn_mgr: SQLiteConnectionManager) -> None:
        self._conn_mgr = conn_mgr

    @staticmethod
    def _row_to_instrument(row: sqlite3.Row) -> Instrument:
        trading_hours_raw = row["trading_hours_json"]
        trading_hours = (
            TradingHoursHint.model_validate_json(trading_hours_raw)
            if trading_hours_raw
            else None
        )
        aliases = json.loads(row["broker_aliases_json"])
        return Instrument(
            symbol=str(row["symbol"]),
            display_name=str(row["display_name"]),
            asset_class=AssetClass(str(row["asset_class"])),
            digits=int(row["digits"]),
            pip_size=float(row["pip_size"]),
            tick_size=float(row["tick_size"]),
            tick_value=float(row["tick_value"]),
            contract_size=float(row["contract_size"]),
            lot_min=float(row["lot_min"]),
            lot_max=float(row["lot_max"]),
            lot_step=float(row["lot_step"]),
            base_currency=str(row["base_currency"]),
            quote_currency=str(row["quote_currency"]),
            margin_currency=str(row["margin_currency"]),
            margin_mode=MarginMode(str(row["margin_mode"])),
            trading_hours=trading_hours,
            broker_aliases=[str(a) for a in aliases],
        )

    def get(self, symbol: str) -> Instrument | None:
        cleaned = symbol.strip()
        if not cleaned:
            return None
        with self._conn_mgr.connect() as conn:
            row = conn.execute(
                "SELECT * FROM instruments WHERE symbol = ?;",
                (cleaned,),
            ).fetchone()
            if row is None:
                return None
            return self._row_to_instrument(row)

    def list(self) -> list[Instrument]:
        with self._conn_mgr.connect() as conn:
            rows = conn.execute(
                "SELECT * FROM instruments ORDER BY symbol ASC;"
            ).fetchall()
            return [self._row_to_instrument(r) for r in rows]

    def upsert(self, instrument: Instrument) -> Instrument:
        now_utc = format_iso_utc(utc_now())
        trading_hours_json = (
            instrument.trading_hours.model_dump_json()
            if instrument.trading_hours is not None
            else None
        )
        aliases_json = json.dumps(instrument.broker_aliases)

        with self._conn_mgr.transaction() as conn:
            # Verify no alias collides with another registered canonical symbol.
            for alias in instrument.broker_aliases:
                norm_alias = alias.casefold()
                existing = conn.execute(
                    "SELECT symbol FROM instrument_aliases WHERE alias_normalized = ?;",
                    (norm_alias,),
                ).fetchone()
                if existing is not None and str(existing["symbol"]) != instrument.symbol:
                    raise ConflictError(
                        f"Alias {alias!r} is already bound to symbol {existing['symbol']!r}.",
                        details={
                            "alias": alias,
                            "existing_symbol": str(existing["symbol"]),
                            "requested_symbol": instrument.symbol,
                        },
                    )
                canonical_collision = conn.execute(
                    "SELECT symbol FROM instruments "
                    "WHERE LOWER(symbol) = LOWER(?) AND symbol != ?;",
                    (alias, instrument.symbol),
                ).fetchone()
                if canonical_collision is not None:
                    existing_sym = str(canonical_collision["symbol"])
                    raise ConflictError(
                        f"Alias {alias!r} collides with canonical symbol {existing_sym!r}.",
                        details={"alias": alias, "existing_symbol": existing_sym},
                    )

            conn.execute(
                """
                INSERT INTO instruments (
                    symbol, display_name, asset_class, digits,
                    pip_size, tick_size, tick_value, contract_size,
                    lot_min, lot_max, lot_step,
                    base_currency, quote_currency, margin_currency, margin_mode,
                    trading_hours_json, broker_aliases_json, updated_at_utc
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(symbol) DO UPDATE SET
                    display_name = excluded.display_name,
                    asset_class = excluded.asset_class,
                    digits = excluded.digits,
                    pip_size = excluded.pip_size,
                    tick_size = excluded.tick_size,
                    tick_value = excluded.tick_value,
                    contract_size = excluded.contract_size,
                    lot_min = excluded.lot_min,
                    lot_max = excluded.lot_max,
                    lot_step = excluded.lot_step,
                    base_currency = excluded.base_currency,
                    quote_currency = excluded.quote_currency,
                    margin_currency = excluded.margin_currency,
                    margin_mode = excluded.margin_mode,
                    trading_hours_json = excluded.trading_hours_json,
                    broker_aliases_json = excluded.broker_aliases_json,
                    updated_at_utc = excluded.updated_at_utc;
                """,
                (
                    instrument.symbol,
                    instrument.display_name,
                    instrument.asset_class.value,
                    instrument.digits,
                    instrument.pip_size,
                    instrument.tick_size,
                    instrument.tick_value,
                    instrument.contract_size,
                    instrument.lot_min,
                    instrument.lot_max,
                    instrument.lot_step,
                    instrument.base_currency,
                    instrument.quote_currency,
                    instrument.margin_currency,
                    instrument.margin_mode.value,
                    trading_hours_json,
                    aliases_json,
                    now_utc,
                ),
            )

            conn.execute(
                "DELETE FROM instrument_aliases WHERE symbol = ?;",
                (instrument.symbol,),
            )
            for alias in instrument.broker_aliases:
                conn.execute(
                    """
                    INSERT INTO instrument_aliases (alias_normalized, symbol, raw_alias)
                    VALUES (?, ?, ?);
                    """,
                    (alias.casefold(), instrument.symbol, alias),
                )

        return instrument

    def delete(self, symbol: str) -> bool:
        cleaned = symbol.strip()
        if not cleaned:
            return False
        with self._conn_mgr.transaction() as conn:
            seg_table = conn.execute(
                "SELECT 1 FROM sqlite_master WHERE type='table' AND name='data_segments';"
            ).fetchone()
            if seg_table is not None:
                seg_row = conn.execute(
                    "SELECT COUNT(*) AS cnt FROM data_segments WHERE symbol = ?;",
                    (cleaned,),
                ).fetchone()
                seg_count = int(seg_row["cnt"]) if seg_row else 0
                if seg_count > 0:
                    raise ConflictError(
                        f"Cannot delete instrument {cleaned!r} because {seg_count} imported "
                        "data segment(s) reference it. Delete symbol data first.",
                        details={"symbol": cleaned, "segment_count": seg_count},
                    )
            cursor = conn.execute(
                "DELETE FROM instruments WHERE symbol = ?;",
                (cleaned,),
            )
            return cursor.rowcount > 0

    def resolve_alias(self, name: str) -> Instrument | None:
        cleaned = name.strip()
        if not cleaned:
            return None
        with self._conn_mgr.connect() as conn:
            direct = conn.execute(
                "SELECT * FROM instruments WHERE LOWER(symbol) = LOWER(?);",
                (cleaned,),
            ).fetchone()
            if direct is not None:
                return self._row_to_instrument(direct)

            aliased = conn.execute(
                """
                SELECT i.*
                FROM instrument_aliases a
                JOIN instruments i ON i.symbol = a.symbol
                WHERE a.alias_normalized = ?;
                """,
                (cleaned.casefold(),),
            ).fetchone()
            if aliased is not None:
                return self._row_to_instrument(aliased)
            return None

    def seed_presets(
        self,
        presets_path: Path | None = None,
        *,
        overwrite: bool = False,
    ) -> int:
        """Load JSON preset instruments without overwriting existing entries unless forced."""
        presets = load_instrument_presets(presets_path)
        count = 0
        for preset in presets:
            if not overwrite and self.get(preset.symbol) is not None:
                continue
            self.upsert(preset)
            count += 1
        return count
