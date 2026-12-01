"""Account state container enforcing Decimal money invariants."""

from __future__ import annotations

from datetime import datetime
from decimal import Decimal
from typing import Any

from app.core.timeframes import ensure_utc, format_iso_utc, parse_iso_utc
from app.engine.models import (
    MARGIN_LEVEL_QUANT,
    ZERO,
    ZERO_MONEY,
    AccountConfig,
    AccountState,
    Position,
    coerce_decimal,
    decimal_to_str,
)


class AccountLedger:
    """Mutable internal account ledger with exact Decimal balance/margin/equity math."""

    def __init__(
        self,
        *,
        config: AccountConfig,
        initial_time_utc: datetime,
    ) -> None:
        self.config = config
        self._zero_money: Decimal = config.quantize_money(ZERO)
        self._currency: str = config.currency
        self._mode = config.mode
        self._leverage: int = config.leverage
        self._label: str = config.label
        starting = config.quantize_money(config.starting_balance)
        self.balance: Decimal = starting
        self.realized_pnl: Decimal = self._zero_money
        self.floating_pnl: Decimal = self._zero_money
        self.used_margin: Decimal = self._zero_money
        self.ambiguous_fills: int = 0
        self.updated_at_utc: datetime = ensure_utc(initial_time_utc)
        self._equity: Decimal = starting
        self._free_margin: Decimal = starting
        self._margin_level: Decimal | None = None

    def _sync_derived(self) -> None:
        self._equity = self.balance + self.floating_pnl
        self._free_margin = self._equity - self.used_margin
        if self.used_margin <= ZERO:
            self._margin_level = None
        else:
            self._margin_level = (self._equity / self.used_margin).quantize(MARGIN_LEVEL_QUANT)

    @property
    def equity(self) -> Decimal:
        """Current equity = balance + floating_pnl."""
        return self._equity

    @property
    def free_margin(self) -> Decimal:
        """Current free margin = equity - used_margin."""
        return self._free_margin

    @property
    def margin_level(self) -> Decimal | None:
        """Ratio equity / used_margin, or None when no margin is used."""
        return self._margin_level

    def apply_realized_pnl(self, realized_amount: Decimal, *, at_utc: datetime) -> Decimal:
        """Add quantized realized P&L to balance and cumulative realized_pnl."""
        q_amount = self.config.quantize_money(realized_amount)
        self.balance = self.balance + q_amount
        self.realized_pnl = self.realized_pnl + q_amount
        self.updated_at_utc = at_utc
        self._sync_derived()
        return q_amount

    def recompute_totals(self, open_positions: list[Position], *, at_utc: datetime) -> None:
        """Synchronize floating_pnl and used_margin exactly from open positions."""
        if not open_positions:
            if self.floating_pnl == self._zero_money and self.used_margin == self._zero_money:
                self.updated_at_utc = at_utc
                return
            self.floating_pnl = self._zero_money
            self.used_margin = self._zero_money
            self.updated_at_utc = at_utc
            self._sync_derived()
            return

        total_float = ZERO_MONEY
        total_margin = ZERO_MONEY
        for pos in open_positions:
            total_float += pos.floating_pnl
            total_margin += pos.margin
        self.floating_pnl = self.config.quantize_money(total_float)
        self.used_margin = self.config.quantize_money(total_margin)
        self.updated_at_utc = at_utc
        self._sync_derived()

    def snapshot(self) -> AccountState:
        """Produce an immutable AccountState snapshot."""
        return AccountState(
            balance=self.balance,
            equity=self._equity,
            used_margin=self.used_margin,
            free_margin=self._free_margin,
            margin_level=self._margin_level,
            floating_pnl=self.floating_pnl,
            realized_pnl=self.realized_pnl,
            currency=self._currency,
            mode=self._mode,
            leverage=self._leverage,
            label=self._label,
            ambiguous_fills=self.ambiguous_fills,
            updated_at_utc=self.updated_at_utc,
        )

    def to_dict(self) -> dict[str, Any]:
        """Serialize mutable ledger fields."""
        return {
            "balance": decimal_to_str(self.balance),
            "realized_pnl": decimal_to_str(self.realized_pnl),
            "floating_pnl": decimal_to_str(self.floating_pnl),
            "used_margin": decimal_to_str(self.used_margin),
            "ambiguous_fills": self.ambiguous_fills,
            "updated_at_utc": format_iso_utc(self.updated_at_utc),
        }

    @classmethod
    def from_dict(cls, config: AccountConfig, payload: dict[str, Any]) -> AccountLedger:
        """Restore AccountLedger from serialized dict."""
        ledger = cls(
            config=config,
            initial_time_utc=parse_iso_utc(str(payload["updated_at_utc"])),
        )
        ledger.balance = config.quantize_money(
            coerce_decimal(payload["balance"], field_name="balance")
        )
        ledger.realized_pnl = config.quantize_money(
            coerce_decimal(payload["realized_pnl"], field_name="realized_pnl")
        )
        ledger.floating_pnl = config.quantize_money(
            coerce_decimal(payload["floating_pnl"], field_name="floating_pnl")
        )
        ledger.used_margin = config.quantize_money(
            coerce_decimal(payload["used_margin"], field_name="used_margin")
        )
        ledger.ambiguous_fills = int(payload.get("ambiguous_fills", 0))
        ledger._sync_derived()
        return ledger
