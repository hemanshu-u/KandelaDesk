"""Account state container enforcing Decimal money and cost-breakdown invariants."""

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
    ChallengeStatus,
    Position,
    coerce_decimal,
    decimal_to_str,
)


class AccountLedger:
    """Mutable internal account ledger with exact Decimal balance, cost, and margin math."""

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

        # Phase 4B cost totals & risk/margin safety statuses (all 0/inactive by default)
        self.commission_total: Decimal = self._zero_money
        self.swap_total: Decimal = self._zero_money
        self.spread_cost_total: Decimal = self._zero_money
        self.slippage_cost_total: Decimal = self._zero_money
        self.closed_spread_cost_total: Decimal = self._zero_money
        self.closed_slippage_cost_total: Decimal = self._zero_money
        self.gross_realized_pnl: Decimal = self._zero_money
        self.net_realized_pnl: Decimal = self._zero_money

        self.margin_call_active: bool = False
        self.risk_locked: bool = False
        self.risk_lock_reason: str | None = None
        self.challenge_status: ChallengeStatus = ChallengeStatus.DISABLED
        self.challenge_reason: str | None = None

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

    def apply_realized_pnl(
        self,
        realized_amount: Decimal,
        *,
        at_utc: datetime,
        closed_spread_cost: Decimal = ZERO_MONEY,
        closed_slippage_cost: Decimal = ZERO_MONEY,
    ) -> Decimal:
        """Add quantized execution P&L to balance and update gross/net realized P&L."""
        q_amount = self.config.quantize_money(realized_amount)
        q_spread = self.config.quantize_money(closed_spread_cost)
        q_slip = self.config.quantize_money(closed_slippage_cost)

        self.balance = self.balance + q_amount
        self.realized_pnl = self.realized_pnl + q_amount
        self.closed_spread_cost_total = self.closed_spread_cost_total + q_spread
        self.closed_slippage_cost_total = self.closed_slippage_cost_total + q_slip
        self.gross_realized_pnl = self.gross_realized_pnl + q_amount + q_spread + q_slip
        self.net_realized_pnl = self.net_realized_pnl + q_amount
        self.updated_at_utc = at_utc
        self._sync_derived()
        return q_amount

    def apply_commission(self, commission_amount: Decimal, *, at_utc: datetime) -> Decimal:
        """Deduct quantized commission immediately from balance and net realized P&L."""
        q_fee = self.config.quantize_money(commission_amount)
        if q_fee == self._zero_money:
            return self._zero_money
        self.balance = self.balance - q_fee
        self.commission_total = self.commission_total + q_fee
        self.net_realized_pnl = self.net_realized_pnl - q_fee
        self.updated_at_utc = at_utc
        self._sync_derived()
        return q_fee

    def apply_swap(self, swap_amount: Decimal, *, at_utc: datetime) -> Decimal:
        """Apply signed overnight swap credit/debit immediately to balance and net P&L."""
        q_swap = self.config.quantize_money(swap_amount)
        if q_swap == self._zero_money:
            return self._zero_money
        self.balance = self.balance + q_swap
        self.swap_total = self.swap_total + q_swap
        self.net_realized_pnl = self.net_realized_pnl + q_swap
        self.updated_at_utc = at_utc
        self._sync_derived()
        return q_swap

    def record_spread_cost(self, spread_cost: Decimal) -> Decimal:
        """Track cumulative embedded bid/ask spread cost across opened positions."""
        q_spread = self.config.quantize_money(spread_cost)
        if q_spread != self._zero_money:
            self.spread_cost_total = self.spread_cost_total + q_spread
        return q_spread

    def record_slippage_cost(self, slippage_cost: Decimal) -> Decimal:
        """Track cumulative embedded adverse slippage cost across executions."""
        q_slip = self.config.quantize_money(slippage_cost)
        if q_slip != self._zero_money:
            self.slippage_cost_total = self.slippage_cost_total + q_slip
        return q_slip

    def recompute_totals(self, open_positions: list[Position], *, at_utc: datetime) -> None:
        """Synchronize floating_pnl and used_margin exactly from open positions."""
        n_pos = len(open_positions)
        if n_pos == 0:
            if self.floating_pnl == self._zero_money and self.used_margin == self._zero_money:
                self.updated_at_utc = at_utc
                return
            self.floating_pnl = self._zero_money
            self.used_margin = self._zero_money
            self.updated_at_utc = at_utc
            self._sync_derived()
            return

        if n_pos == 1:
            pos = open_positions[0]
            # Position floating_pnl and margin are already quantized to money_quant.
            self.floating_pnl = pos.floating_pnl
            self.used_margin = pos.margin
        else:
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
        """Produce an AccountState snapshot."""
        # Positional construction avoids binding 24 keyword arguments per bar on 1M-bar runs.
        return AccountState(
            self.balance,
            self._equity,
            self.used_margin,
            self._free_margin,
            self._margin_level,
            self.floating_pnl,
            self.realized_pnl,
            self._currency,
            self._mode,
            self._leverage,
            self._label,
            self.ambiguous_fills,
            self.updated_at_utc,
            self.commission_total,
            self.swap_total,
            self.spread_cost_total,
            self.slippage_cost_total,
            self.gross_realized_pnl,
            self.net_realized_pnl,
            self.margin_call_active,
            self.risk_locked,
            self.risk_lock_reason,
            self.challenge_status,
            self.challenge_reason,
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
            "commission_total": decimal_to_str(self.commission_total),
            "swap_total": decimal_to_str(self.swap_total),
            "spread_cost_total": decimal_to_str(self.spread_cost_total),
            "slippage_cost_total": decimal_to_str(self.slippage_cost_total),
            "closed_spread_cost_total": decimal_to_str(self.closed_spread_cost_total),
            "closed_slippage_cost_total": decimal_to_str(self.closed_slippage_cost_total),
            "gross_realized_pnl": decimal_to_str(self.gross_realized_pnl),
            "net_realized_pnl": decimal_to_str(self.net_realized_pnl),
            "margin_call_active": self.margin_call_active,
            "risk_locked": self.risk_locked,
            "risk_lock_reason": self.risk_lock_reason,
            "challenge_status": self.challenge_status.value,
            "challenge_reason": self.challenge_reason,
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
        ledger.commission_total = config.quantize_money(
            coerce_decimal(payload.get("commission_total", "0.00"), field_name="commission_total")
        )
        ledger.swap_total = config.quantize_money(
            coerce_decimal(payload.get("swap_total", "0.00"), field_name="swap_total")
        )
        ledger.spread_cost_total = config.quantize_money(
            coerce_decimal(
                payload.get("spread_cost_total", "0.00"), field_name="spread_cost_total"
            )
        )
        ledger.slippage_cost_total = config.quantize_money(
            coerce_decimal(
                payload.get("slippage_cost_total", "0.00"), field_name="slippage_cost_total"
            )
        )
        ledger.closed_spread_cost_total = config.quantize_money(
            coerce_decimal(
                payload.get("closed_spread_cost_total", "0.00"),
                field_name="closed_spread_cost_total",
            )
        )
        ledger.closed_slippage_cost_total = config.quantize_money(
            coerce_decimal(
                payload.get("closed_slippage_cost_total", "0.00"),
                field_name="closed_slippage_cost_total",
            )
        )
        ledger.gross_realized_pnl = config.quantize_money(
            coerce_decimal(
                payload.get("gross_realized_pnl", payload["realized_pnl"]),
                field_name="gross_realized_pnl",
            )
        )
        ledger.net_realized_pnl = config.quantize_money(
            coerce_decimal(
                payload.get("net_realized_pnl", payload["realized_pnl"]),
                field_name="net_realized_pnl",
            )
        )
        ledger.margin_call_active = bool(payload.get("margin_call_active", False))
        ledger.risk_locked = bool(payload.get("risk_locked", False))
        ledger.risk_lock_reason = payload.get("risk_lock_reason")
        ledger.challenge_status = ChallengeStatus(
            str(payload.get("challenge_status", ChallengeStatus.DISABLED.value))
        )
        ledger.challenge_reason = payload.get("challenge_reason")
        ledger._sync_derived()
        return ledger
