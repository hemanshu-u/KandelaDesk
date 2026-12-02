"""Runtime domain models for Phase 4C replay-bound trading sessions."""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime
from decimal import Decimal
from enum import StrEnum
from typing import Any

from app.core.timeframes import format_iso_utc, parse_iso_utc
from app.engine.calculations import LightEngineSnapshot
from app.engine.models import ZERO_MONEY, coerce_decimal, decimal_to_str


class RuntimeStatus(StrEnum):
    """Lifecycle status of a replay-bound TradingRuntime session."""

    ACTIVE = "active"
    FINISHED = "finished"
    STALE = "stale"
    FAULTED = "faulted"
    DETACHED = "detached"


class TradingCommandType(StrEnum):
    """Deterministic user commands recorded in the rewindable command journal."""

    PLACE_ORDER = "place_order"
    MODIFY_ORDER = "modify_order"
    CANCEL_ORDER = "cancel_order"
    CANCEL_ALL = "cancel_all"
    LINK_ORDERS = "link_orders"
    CLOSE_POSITION = "close_position"
    CLOSE_ALL = "close_all"
    REVERSE_POSITION = "reverse_position"
    MODIFY_POSITION = "modify_position"
    MOVE_TO_BREAK_EVEN = "move_to_break_even"


@dataclass(frozen=True, slots=True)
class CommandJournalEntry:
    """One deterministic trading command anchored to exact replay bar open & close UTC."""

    journal_seq: int
    cursor_utc: datetime
    bar_close_utc: datetime
    symbol: str
    command_type: TradingCommandType
    params: dict[str, Any] = field(default_factory=dict)

    def to_dict(self) -> dict[str, Any]:
        """Serialize journal entry cleanly."""
        return {
            "journal_seq": self.journal_seq,
            "cursor_utc": format_iso_utc(self.cursor_utc),
            "bar_close_utc": format_iso_utc(self.bar_close_utc),
            "symbol": self.symbol,
            "command_type": self.command_type.value,
            "params": dict(self.params),
        }

    @classmethod
    def from_dict(cls, payload: dict[str, Any]) -> CommandJournalEntry:
        """Reconstruct CommandJournalEntry from dict."""
        return cls(
            journal_seq=int(payload["journal_seq"]),
            cursor_utc=parse_iso_utc(str(payload["cursor_utc"])),
            bar_close_utc=parse_iso_utc(str(payload["bar_close_utc"])),
            symbol=str(payload["symbol"]),
            command_type=TradingCommandType(str(payload["command_type"])),
            params=dict(payload.get("params", {})),
        )


@dataclass(slots=True)
class PositionExcursion:
    """Tracks MAE/MFE/initial-SL risk telemetry for a position in exact Decimal math."""

    position_id: str
    symbol: str
    initial_sl: Decimal | None
    initial_risk_money: Decimal | None
    mfe_money: Decimal = ZERO_MONEY
    mae_money: Decimal = ZERO_MONEY
    mfe_price: Decimal | None = None
    mae_price: Decimal | None = None

    def clone(self) -> PositionExcursion:
        """Copy excursion record safely for light snapshots."""
        return PositionExcursion(
            position_id=self.position_id,
            symbol=self.symbol,
            initial_sl=self.initial_sl,
            initial_risk_money=self.initial_risk_money,
            mfe_money=self.mfe_money,
            mae_money=self.mae_money,
            mfe_price=self.mfe_price,
            mae_price=self.mae_price,
        )

    def to_dict(self) -> dict[str, Any]:
        """Serialize excursion metrics to JSON-safe primitives."""
        return {
            "position_id": self.position_id,
            "symbol": self.symbol,
            "initial_sl": decimal_to_str(self.initial_sl),
            "initial_risk_money": decimal_to_str(self.initial_risk_money),
            "mfe_money": decimal_to_str(self.mfe_money),
            "mae_money": decimal_to_str(self.mae_money),
            "mfe_price": decimal_to_str(self.mfe_price),
            "mae_price": decimal_to_str(self.mae_price),
        }

    @classmethod
    def from_dict(cls, payload: dict[str, Any]) -> PositionExcursion:
        """Reconstruct PositionExcursion from dict."""
        raw_sl = payload.get("initial_sl")
        raw_risk = payload.get("initial_risk_money")
        raw_mfe_px = payload.get("mfe_price")
        raw_mae_px = payload.get("mae_price")
        return cls(
            position_id=str(payload["position_id"]),
            symbol=str(payload["symbol"]),
            initial_sl=coerce_decimal(raw_sl, field_name="initial_sl") if raw_sl else None,
            initial_risk_money=(
                coerce_decimal(raw_risk, field_name="initial_risk_money") if raw_risk else None
            ),
            mfe_money=coerce_decimal(payload.get("mfe_money", "0"), field_name="mfe_money"),
            mae_money=coerce_decimal(payload.get("mae_money", "0"), field_name="mae_money"),
            mfe_price=coerce_decimal(raw_mfe_px, field_name="mfe_price") if raw_mfe_px else None,
            mae_price=coerce_decimal(raw_mae_px, field_name="mae_price") if raw_mae_px else None,
        )


@dataclass(frozen=True, slots=True)
class TradingCheckpoint:
    """Thinned rewind checkpoint holding O(1) light snapshot & journal boundary."""

    seq_idx: int
    cursor_utc: datetime
    bar_close_utc: datetime
    journal_applied: int
    snapshot: LightEngineSnapshot
    open_excursions: tuple[PositionExcursion, ...] = ()

    def to_dict(self) -> dict[str, Any]:
        """Serialize checkpoint into JSON-safe dict."""
        return {
            "seq_idx": self.seq_idx,
            "cursor_utc": format_iso_utc(self.cursor_utc),
            "bar_close_utc": format_iso_utc(self.bar_close_utc),
            "journal_applied": self.journal_applied,
            "snapshot": self.snapshot.to_dict(),
            "open_excursions": [item.to_dict() for item in self.open_excursions],
        }

    @classmethod
    def from_dict(cls, payload: dict[str, Any]) -> TradingCheckpoint:
        """Reconstruct TradingCheckpoint from dict."""
        return cls(
            seq_idx=int(payload["seq_idx"]),
            cursor_utc=parse_iso_utc(str(payload["cursor_utc"])),
            bar_close_utc=parse_iso_utc(str(payload["bar_close_utc"])),
            journal_applied=int(payload["journal_applied"]),
            snapshot=LightEngineSnapshot.from_dict(payload["snapshot"]),
            open_excursions=tuple(
                PositionExcursion.from_dict(item)
                for item in payload.get("open_excursions", [])
            ),
        )


@dataclass(frozen=True, slots=True)
class RewindSummary:
    """Telemetry returned after Option A trading rewind completes."""

    replay_id: str
    from_cursor_utc: datetime
    to_cursor_utc: datetime
    to_bar_close_utc: datetime
    restored_checkpoint_cursor_utc: datetime
    replayed_bars: int
    replayed_commands: int
    discarded_commands: int
    seq: int


@dataclass(frozen=True, slots=True)
class TradingProgressUpdate:
    """Progress notification for long forward jumps."""

    replay_id: str
    runtime_id: str
    processed_bars: int
    total_estimate: int
    percent: int
    cursor_utc: datetime
