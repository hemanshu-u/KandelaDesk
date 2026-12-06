"""Headless TradingRuntime binding one TradingEngineCore to one ReplayEngine."""

from __future__ import annotations

import asyncio
import uuid
from collections import OrderedDict
from collections.abc import Awaitable, Callable, Mapping, Sequence
from datetime import date, datetime
from decimal import Decimal
from typing import Any

from app.core.anchors import DailyCandleAnchor
from app.core.errors import BadRequestError, ConflictError, ErrorCode, SessionReadOnlyError
from app.core.timeframes import Timeframe, ensure_utc, format_iso_utc, parse_iso_utc
from app.engine import (
    AccountConfig,
    BreakEvenRule,
    DistanceUnit,
    EngineBar,
    EngineError,
    EngineErrorCode,
    EngineEvent,
    OrderPreviewResult,
    OrderSide,
    OrderStatus,
    OrderType,
    Position,
    PositionStatus,
    RiskCalculationResult,
    SymbolQuoteSnapshot,
    TimeInForce,
    TradingEngineCore,
    TrailingStopConfig,
)
from app.engine.calculations import adjust_snapshot_for_deleted_position
from app.engine.models import ZERO, ZERO_MONEY, coerce_decimal, decimal_to_str
from app.engine.pricing import calculate_raw_pnl_quote, quantize_price
from app.instruments.models import Instrument
from app.replay import ReplayEngine, ReplayState, ReplayWindowStore, RevealedBar
from app.replay.window_store import BarPos, bar_close_utc
from app.trading.models import (
    CommandJournalEntry,
    PositionExcursion,
    RewindSummary,
    RuntimeStatus,
    TradingCheckpoint,
    TradingCommandType,
    TradingProgressUpdate,
)

DEFAULT_CHECKPOINT_BAR_INTERVAL = 250
DEFAULT_CHECKPOINT_CMD_INTERVAL = 10
MAX_RECENT_DENSE_CHECKPOINTS = 64
MAX_TOTAL_CHECKPOINTS = 320
MAX_CLOSE_TIME_CACHE = 40_000
_TWO_DP = Decimal("0.01")

StateNotifyCallback = Callable[[dict[str, Any]], Awaitable[None] | None]
UpdateNotifyCallback = Callable[[dict[str, Any]], Awaitable[None] | None]
EventNotifyCallback = Callable[[str, dict[str, Any]], Awaitable[None] | None]
RewoundNotifyCallback = Callable[[RewindSummary, dict[str, Any]], Awaitable[None] | None]
ProgressNotifyCallback = Callable[[TradingProgressUpdate], Awaitable[None] | None]


async def _maybe_await(res: Awaitable[None] | None) -> None:
    if res is not None:
        await res


def _to_engine_bar(symbol: str, rev: RevealedBar) -> EngineBar:
    b = rev.bar
    return EngineBar(
        symbol=symbol,
        time_utc=b.time_utc,
        open=Decimal(str(b.open)),
        high=Decimal(str(b.high)),
        low=Decimal(str(b.low)),
        close=Decimal(str(b.close)),
        spread=Decimal(str(b.spread)) if b.spread is not None else None,
    )


class TradingRuntime:
    """Replay-bound trading coordinator with Option A light-checkpoint rewind."""

    def __init__(
        self,
        *,
        runtime_id: str,
        replay_engine: ReplayEngine,
        engine: TradingEngineCore,
        instruments: Mapping[str, Instrument],
        primary_symbol: str,
        bound_data_version: int,
        checkpoint_bar_interval: int = DEFAULT_CHECKPOINT_BAR_INTERVAL,
        checkpoint_cmd_interval: int = DEFAULT_CHECKPOINT_CMD_INTERVAL,
        on_state: StateNotifyCallback | None = None,
        on_update: UpdateNotifyCallback | None = None,
        on_event: EventNotifyCallback | None = None,
        on_rewound: RewoundNotifyCallback | None = None,
        on_progress: ProgressNotifyCallback | None = None,
    ) -> None:
        self._runtime_id = runtime_id
        self._replay_engine = replay_engine
        self._engine = engine
        self._instruments: dict[str, Instrument] = {
            sym.upper(): inst for sym, inst in instruments.items()
        }
        self._symbol = primary_symbol.strip().upper()
        self._bound_data_version = bound_data_version
        self._ckpt_bar_interval = max(1, checkpoint_bar_interval)
        self._ckpt_cmd_interval = max(1, checkpoint_cmd_interval)

        self._on_state = on_state
        self._on_update = on_update
        self._on_event = on_event
        self._on_rewound = on_rewound
        self._on_progress = on_progress

        self._status = RuntimeStatus.ACTIVE
        self._read_only = False
        self._fault_error: dict[str, str] | None = None
        self._stale_reason: str | None = None
        self._runtime_seq = 0
        self._bar_seq_idx = 0
        self._bars_since_ckpt = 0
        self._cmds_since_ckpt = 0
        self._last_ckpt_day: date | None = None

        self._next_journal_seq = 1
        self._journal: list[CommandJournalEntry] = []
        self._checkpoints: list[TradingCheckpoint] = []

        # Bounded bar close cache (key=(symbol, open_utc) -> (close_utc, resolution))
        self._bar_meta_cache: OrderedDict[tuple[str, datetime], tuple[datetime, Timeframe]] = (
            OrderedDict()
        )
        self._active_resolution: dict[str, Timeframe] = {}

        # Per-position MAE/MFE & initial-SL risk telemetry
        self._open_excursions: dict[str, PositionExcursion] = {}
        self._closed_excursions: dict[str, PositionExcursion] = {}

        # Closed trades explicitly deleted by user: pid -> (open_time_utc, close_time_utc)
        self._deleted_positions: dict[str, tuple[datetime, datetime]] = {}

        # Snapshot of update payload captured atomically inside exclusive lock before emit
        self._pending_update_payload: dict[str, Any] | None = None
        self._pending_events: list[dict[str, Any]] = []

    @classmethod
    def attach(
        cls,
        *,
        replay_engine: ReplayEngine,
        account_config: AccountConfig,
        instruments: Sequence[Instrument],
        runtime_id: str | None = None,
        checkpoint_bar_interval: int = DEFAULT_CHECKPOINT_BAR_INTERVAL,
        checkpoint_cmd_interval: int = DEFAULT_CHECKPOINT_CMD_INTERVAL,
        on_state: StateNotifyCallback | None = None,
        on_update: UpdateNotifyCallback | None = None,
        on_event: EventNotifyCallback | None = None,
        on_rewound: RewoundNotifyCallback | None = None,
        on_progress: ProgressNotifyCallback | None = None,
    ) -> TradingRuntime:
        """Create and bind a fresh TradingRuntime onto a ReplayEngine synchronously."""
        r_state = replay_engine.snapshot()
        inst_map = {inst.symbol.upper(): inst for inst in instruments}
        if r_state.symbol not in inst_map:
            raise BadRequestError(
                f"Instrument metadata missing for replay symbol {r_state.symbol!r}."
            )

        cfg_with_time = AccountConfig(
            starting_balance=account_config.starting_balance,
            currency=account_config.currency,
            leverage=account_config.leverage,
            mode=account_config.mode,
            intrabar_policy=account_config.intrabar_policy,
            conversion_rates=dict(account_config.conversion_rates),
            conversion_provider=account_config.conversion_provider,
            spread_model=account_config.spread_model,
            margin_model=account_config.margin_model,
            commission_model=account_config.commission_model,
            slippage_model=account_config.slippage_model,
            swap_config=account_config.swap_config,
            margin_price_basis=account_config.margin_price_basis,
            margin_call=account_config.margin_call,
            stop_out=account_config.stop_out,
            risk=account_config.risk,
            challenge=account_config.challenge,
            daily_anchor=account_config.daily_anchor,
            default_break_even=account_config.default_break_even,
            default_trailing_stop=account_config.default_trailing_stop,
            label=account_config.label,
            equity_sample_interval_seconds=account_config.equity_sample_interval_seconds,
            money_decimals=account_config.money_decimals,
            initial_time_utc=r_state.cursor_utc,
        )
        engine = TradingEngineCore(config=cfg_with_time, instruments=list(inst_map.values()))
        runtime = cls(
            runtime_id=runtime_id or f"trd_{uuid.uuid4().hex[:12]}",
            replay_engine=replay_engine,
            engine=engine,
            instruments=inst_map,
            primary_symbol=r_state.symbol,
            bound_data_version=r_state.data_version,
            checkpoint_bar_interval=checkpoint_bar_interval,
            checkpoint_cmd_interval=checkpoint_cmd_interval,
            on_state=on_state,
            on_update=on_update,
            on_event=on_event,
            on_rewound=on_rewound,
            on_progress=on_progress,
        )
        if r_state.last_bar is not None:
            runtime._seed_initial_bar(r_state.last_bar)
        replay_engine.set_runtime_hook(runtime)
        return runtime

    def _seed_initial_bar(self, rev_bar: RevealedBar) -> None:
        """Feed the initial revealed replay bar so MARKET quotes work immediately at attach."""
        eb = _to_engine_bar(self._symbol, rev_bar)
        self._remember_bar_meta(self._symbol, rev_bar)
        self._engine.process_bar(eb)
        snap = TradingCheckpoint(
            seq_idx=0,
            cursor_utc=rev_bar.bar.time_utc,
            bar_close_utc=rev_bar.close_utc,
            journal_applied=0,
            snapshot=self._engine.snapshot_light(),
            open_excursions=(),
        )
        self._checkpoints = [snap]
        self._last_ckpt_day = rev_bar.bar.time_utc.date()

    # ------------------------------------------------------------------
    # Properties & Read Projections
    # ------------------------------------------------------------------
    @property
    def runtime_id(self) -> str:
        """Unique identifier for this TradingRuntime instance."""
        return self._runtime_id

    @property
    def replay_id(self) -> str:
        """Replay session ID bound to this runtime."""
        return self._replay_engine.snapshot().replay_id

    @property
    def symbol(self) -> str:
        """Primary replay symbol bound to this runtime."""
        return self._symbol

    @property
    def status(self) -> RuntimeStatus:
        """Current runtime lifecycle status."""
        return self._status

    @property
    def read_only(self) -> bool:
        """True when bound to an ended read-only backtest session."""
        return self._read_only

    @property
    def runtime_seq(self) -> int:
        """Monotonic runtime history/state sequence number invalidated on trades and rewinds."""
        return self._runtime_seq

    def set_read_only(self, read_only: bool) -> None:
        """Mark runtime as permanently frozen/read-only (ended session inspection)."""
        self._read_only = read_only

    @property
    def engine(self) -> TradingEngineCore:
        """Underlying deterministic TradingEngineCore."""
        return self._engine

    @property
    def replay_engine(self) -> ReplayEngine:
        """Bound ReplayEngine."""
        return self._replay_engine

    @property
    def checkpoint_count(self) -> int:
        """Count of retained checkpoints (including baseline)."""
        return len(self._checkpoints)

    @property
    def journal_count(self) -> int:
        """Count of active journaled commands."""
        return len(self._journal)

    def _bump_runtime_seq(self) -> int:
        self._runtime_seq += 1
        return self._runtime_seq

    def _remember_bar_meta(self, symbol: str, rev_bar: RevealedBar) -> None:
        key = (symbol, rev_bar.bar.time_utc)
        self._active_resolution[symbol] = rev_bar.native_resolution
        self._bar_meta_cache[key] = (rev_bar.close_utc, rev_bar.native_resolution)
        if len(self._bar_meta_cache) > MAX_CLOSE_TIME_CACHE:
            self._bar_meta_cache.popitem(last=False)

    def resolve_bar_close_utc(self, time_utc: datetime, symbol: str | None = None) -> datetime:
        """Resolve exact `bar_close_utc` for an engine event without mutating engine timestamps."""
        norm_sym = (symbol or self._symbol).strip().upper()
        norm_t = ensure_utc(time_utc)
        cached = self._bar_meta_cache.get((norm_sym, norm_t))
        if cached is not None:
            return cached[0]
        res = self._active_resolution.get(norm_sym)
        if res is None:
            res = self._replay_engine.snapshot().native_resolution_at_cursor
        anchor = (
            self._replay_engine.store.anchor
            if hasattr(self._replay_engine, "store")
            else DailyCandleAnchor()
        )
        return bar_close_utc(norm_t, res, anchor)

    def enrich_event(self, ev: EngineEvent) -> dict[str, Any]:
        """Convert EngineEvent to JSON dict with added `bar_close_utc` projection."""
        raw = ev.to_dict()
        sym = str(raw.get("payload", {}).get("symbol") or self._symbol)
        raw["bar_close_utc"] = format_iso_utc(self.resolve_bar_close_utc(ev.time_utc, sym))
        return raw

    def enrich_position(self, pos: Position) -> dict[str, Any]:
        """Serialize Position with current quote, pips, MAE/MFE, and R-multiple telemetry."""
        data = pos.to_dict()
        spec = self._engine.get_instrument(pos.symbol)
        current_price_str: str | None = None
        floating_pips_str: str | None = None
        if spec is not None:
            ref_px: Decimal | None = None
            if pos.status == PositionStatus.OPEN:
                quotes = self._engine._get_quotes(pos.symbol)
                if quotes is not None:
                    ref_px = quotes.c_bid if pos.side == OrderSide.BUY else quotes.c_ask
            elif pos.close_price is not None:
                ref_px = pos.close_price
            if ref_px is not None:
                current_price_str = decimal_to_str(ref_px)
                diff = (
                    (ref_px - pos.open_price)
                    if pos.side == OrderSide.BUY
                    else (pos.open_price - ref_px)
                )
                pips = (diff / spec.pip_size).quantize(_TWO_DP)
                floating_pips_str = decimal_to_str(pips)

        data["current_price"] = current_price_str
        data["floating_pips"] = floating_pips_str

        exc = self._open_excursions.get(pos.id) or self._closed_excursions.get(pos.id)
        if exc is not None:
            r_mult = self._compute_r_multiple(pos, exc)
            data["initial_sl"] = decimal_to_str(exc.initial_sl)
            data["initial_risk_money"] = decimal_to_str(exc.initial_risk_money)
            data["mfe_money"] = decimal_to_str(exc.mfe_money)
            data["mae_money"] = decimal_to_str(exc.mae_money)
            data["mfe_price"] = decimal_to_str(exc.mfe_price)
            data["mae_price"] = decimal_to_str(exc.mae_price)
            data["r_multiple"] = decimal_to_str(r_mult)
        else:
            data["initial_sl"] = decimal_to_str(pos.sl)
            data["initial_risk_money"] = None
            data["mfe_money"] = "0.00"
            data["mae_money"] = "0.00"
            data["mfe_price"] = None
            data["mae_price"] = None
            data["r_multiple"] = None
        return data

    def _compute_r_multiple(self, pos: Position, exc: PositionExcursion) -> Decimal | None:
        if exc.initial_risk_money is None or exc.initial_risk_money <= ZERO:
            return None
        basis_pnl = (
            pos.net_realized_pnl
            if pos.status == PositionStatus.CLOSED
            else (pos.floating_pnl + pos.net_realized_pnl)
        )
        return (basis_pnl / exc.initial_risk_money).quantize(_TWO_DP)

    def build_state_payload(self, replay_seq: int | None = None) -> dict[str, Any]:
        """Build complete current trading state projection."""
        r_state = self._replay_engine.snapshot()
        acct = self._engine.get_account_state()
        open_positions = [self.enrich_position(p) for p in self._engine.get_open_positions()]
        pending_orders = [o.to_dict() for o in self._engine.get_pending_orders()]
        return {
            "runtime_id": self._runtime_id,
            "replay_id": r_state.replay_id,
            "symbol": self._symbol,
            "symbols": sorted(self._instruments.keys()),
            "status": self._status.value,
            "stale_reason": self._stale_reason,
            "fault_error": self._fault_error,
            "bound_data_version": self._bound_data_version,
            "runtime_seq": self._runtime_seq,
            "replay_seq": replay_seq if replay_seq is not None else r_state.seq,
            "cursor_utc": format_iso_utc(r_state.cursor_utc),
            "replay_time_utc": format_iso_utc(r_state.replay_time_utc),
            "account": acct.to_dict(),
            "open_positions": open_positions,
            "pending_orders": pending_orders,
            "checkpoint_count": len(self._checkpoints),
            "journal_count": len(self._journal),
            "rules": self._engine.get_rules_summary(),
        }

    def build_tick_update_payload(
        self,
        *,
        replay_seq: int,
        cursor_utc: datetime,
        bar_close_utc_val: datetime,
        new_events: list[dict[str, Any]],
    ) -> dict[str, Any]:
        """Construct compact live WS tick update payload aligned with replay seq."""
        acct = self._engine.get_account_state()
        open_positions = [self.enrich_position(p) for p in self._engine.get_open_positions()]
        pending_orders = [o.to_dict() for o in self._engine.get_pending_orders()]
        q = self._engine.get_symbol_quote(self._symbol)
        return {
            "runtime_id": self._runtime_id,
            "replay_id": self.replay_id,
            "symbol": self._symbol,
            "seq": replay_seq,
            "runtime_seq": self._runtime_seq,
            "status": self._status.value,
            "cursor_utc": format_iso_utc(cursor_utc),
            "bar_close_utc": format_iso_utc(bar_close_utc_val),
            "account": acct.to_dict(),
            "quote_bid": decimal_to_str(q.bid),
            "quote_ask": decimal_to_str(q.ask),
            "quote_spread_price": decimal_to_str(q.spread_price),
            "quote_spread_pips": decimal_to_str(q.spread_pips),
            "open_positions": open_positions,
            "pending_orders": pending_orders,
            "events": new_events,
        }

    def get_events(self, *, since_seq: int = 0) -> list[dict[str, Any]]:
        """Return enriched engine events strictly after `since_seq`."""
        return [self.enrich_event(ev) for ev in self._engine.get_events(since_seq=since_seq)]

    def get_equity_curve(self) -> list[dict[str, Any]]:
        """Return equity points with added `bar_close_utc` projection."""
        out: list[dict[str, Any]] = []
        for pt in self._engine.get_equity_curve():
            item = pt.to_dict()
            item["bar_close_utc"] = format_iso_utc(self.resolve_bar_close_utc(pt.time_utc))
            out.append(item)
        return out

    def get_history(
        self,
        *,
        symbol: str | None = None,
        start_utc: datetime | None = None,
        end_utc: datetime | None = None,
        window_overlap: bool = False,
        outcome: str | None = None,
        side: str | None = None,
        close_reason: str | None = None,
        sort_by: str | None = None,
        sort_desc: bool = True,
        limit: int | None = None,
        offset: int = 0,
        include_orders: bool = True,
    ) -> dict[str, Any]:
        """Return filterable, sortable, paged closed positions (with totals) & orders."""
        norm_sym = symbol.strip().upper() if symbol else None
        norm_start = ensure_utc(start_utc) if start_utc else None
        norm_end = ensure_utc(end_utc) if end_utc else None
        norm_out = outcome.strip().lower() if outcome else None
        norm_side = side.strip().lower() if side else None
        norm_reason = close_reason.strip().lower() if close_reason else None

        tot_vol = ZERO
        tot_gross = ZERO_MONEY
        tot_comm = ZERO_MONEY
        tot_swap = ZERO_MONEY
        tot_spread = ZERO_MONEY
        tot_slip = ZERO_MONEY
        tot_net = ZERO_MONEY
        tot_pips = Decimal("0.00")

        closed_out: list[dict[str, Any]] = []
        for pos in self._engine.get_closed_positions(symbol=norm_sym):
            end_t = pos.close_time or pos.open_time
            if window_overlap:
                if norm_start is not None and end_t < norm_start:
                    continue
                if norm_end is not None and pos.open_time > norm_end:
                    continue
            else:
                if norm_start is not None and end_t < norm_start:
                    continue
                if norm_end is not None and end_t > norm_end:
                    continue
            if norm_side is not None and pos.side.value != norm_side:
                continue
            if norm_reason is not None and (
                pos.close_reason is None or pos.close_reason.value != norm_reason
            ):
                continue
            if norm_out == "win" and pos.net_realized_pnl <= ZERO:
                continue
            if norm_out == "loss" and pos.net_realized_pnl >= ZERO:
                continue
            if norm_out == "breakeven" and pos.net_realized_pnl != ZERO:
                continue

            item = self.enrich_position(pos)
            closed_out.append(item)
            tot_vol += pos.initial_volume
            tot_gross += pos.gross_realized_pnl
            tot_comm += pos.commission
            tot_swap += pos.swap
            tot_spread += pos.closed_spread_cost
            tot_slip += pos.closed_slippage_cost
            tot_net += pos.net_realized_pnl
            if item.get("floating_pips") is not None:
                tot_pips += Decimal(str(item["floating_pips"]))

        if sort_by:
            norm_sort = sort_by.strip().lower()
            numeric_fields = {
                "net_realized_pnl",
                "gross_realized_pnl",
                "volume",
                "initial_volume",
                "commission",
                "swap",
                "closed_spread_cost",
                "closed_slippage_cost",
                "r_multiple",
                "floating_pips",
                "pips",
            }
            if norm_sort in numeric_fields:
                key_name = "floating_pips" if norm_sort == "pips" else norm_sort
                closed_out.sort(
                    key=lambda row: (
                        Decimal(str(row[key_name]))
                        if row.get(key_name) is not None
                        else Decimal("-999999999")
                    ),
                    reverse=sort_desc,
                )
            else:
                closed_out.sort(
                    key=lambda row: str(row.get(norm_sort) or ""),
                    reverse=sort_desc,
                )

        total_closed = len(closed_out)
        if limit is not None:
            paged_closed = closed_out[offset : offset + limit]
        elif offset > 0:
            paged_closed = closed_out[offset:]
        else:
            paged_closed = closed_out

        orders_all = [
            ord_
            for ord_ in self._engine.get_orders(symbol=norm_sym)
            if (
                (
                    norm_start is None
                    or (
                        (ord_.filled_time or ord_.cancelled_time or ord_.created_time) >= norm_start
                        if window_overlap
                        else ord_.created_time >= norm_start
                    )
                )
                and (norm_end is None or ord_.created_time <= norm_end)
                and (norm_side is None or ord_.side.value == norm_side)
            )
        ]
        total_orders = len(orders_all)
        orders_out: list[dict[str, Any]] = []
        if include_orders:
            for ord_ in orders_all:
                d = ord_.to_dict()
                d["bar_close_utc"] = format_iso_utc(
                    self.resolve_bar_close_utc(ord_.created_time, ord_.symbol)
                )
                orders_out.append(d)

        return {
            "closed_positions": paged_closed,
            "orders": orders_out,
            "total_closed_positions": total_closed,
            "total_orders": total_orders,
            "totals": {
                "count": total_closed,
                "volume": decimal_to_str(tot_vol) or "0.00",
                "gross_realized_pnl": decimal_to_str(tot_gross) or "0.00",
                "commission": decimal_to_str(tot_comm) or "0.00",
                "swap": decimal_to_str(tot_swap) or "0.00",
                "spread_cost": decimal_to_str(tot_spread) or "0.00",
                "slippage_cost": decimal_to_str(tot_slip) or "0.00",
                "net_realized_pnl": decimal_to_str(tot_net) or "0.00",
                "pips": decimal_to_str(tot_pips.quantize(_TWO_DP)) or "0.00",
            },
        }

    # ------------------------------------------------------------------
    # Side-effect-free Calculations (Quote, Risk-Calc, Preview)
    # ------------------------------------------------------------------
    def get_quote(self, symbol: str | None = None) -> SymbolQuoteSnapshot:
        """Return live quote snapshot for symbol."""
        sym = (symbol or self._symbol).strip().upper()
        return self._engine.get_symbol_quote(sym)

    def calculate_risk_size(self, **kwargs: Any) -> RiskCalculationResult:
        """Delegate pure risk sizing calculation to the bound engine."""
        if not kwargs.get("symbol"):
            kwargs["symbol"] = self._symbol
        return self._engine.calculate_risk_size(**kwargs)

    def convert_sl_tp(self, **kwargs: Any) -> dict[str, Any]:
        """Delegate two-way SL/TP conversion & R:R helper to the bound engine."""
        if not kwargs.get("symbol"):
            kwargs["symbol"] = self._symbol
        return self._engine.convert_sl_tp_value(**kwargs)

    def preview_order(self, **kwargs: Any) -> OrderPreviewResult:
        """Delegate zero-side-effect order preview to the bound engine."""
        if not kwargs.get("symbol"):
            kwargs["symbol"] = self._symbol
        oco_link_id = kwargs.pop("oco_link_order_id", None)
        res = self._engine.preview_order(**kwargs)
        if res.valid and oco_link_id:
            oco_err = self._engine.validate_oco_link_candidate(
                str(oco_link_id).strip(),
                order_type=res.order_type or OrderType.MARKET,
            )
            if oco_err is not None:
                return OrderPreviewResult(
                    valid=False,
                    rejection_code=oco_err[0],
                    rejection_reason=oco_err[1],
                    symbol=res.symbol,
                    action=res.action,
                    side=res.side,
                    order_type=res.order_type,
                    volume=res.volume,
                    entry_price=res.entry_price,
                    sl=res.sl,
                    tp=res.tp,
                    current_bid=res.current_bid,
                    current_ask=res.current_ask,
                    spread_price=res.spread_price,
                    required_margin=res.required_margin,
                    projected_used_margin=res.projected_used_margin,
                    free_margin_after=res.free_margin_after,
                    margin_level_after=res.margin_level_after,
                    estimated_open_commission=res.estimated_open_commission,
                    estimated_spread_cost=res.estimated_spread_cost,
                    pnl_at_sl=res.pnl_at_sl,
                    pnl_at_tp=res.pnl_at_tp,
                    risk_reward_ratio=res.risk_reward_ratio,
                    pip_value=res.pip_value,
                    pip_value_per_lot=res.pip_value_per_lot,
                    sl_pips=res.sl_pips,
                    tp_pips=res.tp_pips,
                )
        return res

    def preview_position_modify(self, position_id: str, **kwargs: Any) -> OrderPreviewResult:
        """Delegate zero-side-effect SL/TP edit preview to the bound engine."""
        return self._engine.preview_position_modify(position_id, **kwargs)

    def preview_order_modify(self, order_id: str, **kwargs: Any) -> OrderPreviewResult:
        """Delegate zero-side-effect pending order edit preview to the bound engine."""
        return self._engine.preview_order_modify(order_id, **kwargs)

    def preview_position_tool(self, **kwargs: Any) -> dict[str, Any]:
        """Delegate Phase 6B Long/Short planning tool preview to the bound engine."""
        if not kwargs.get("symbol"):
            kwargs["symbol"] = self._symbol
        return self._engine.preview_position_tool(**kwargs)

    # ------------------------------------------------------------------
    # ReplayRuntimeHook Implementation (Atomic Tick & Option A Rewind)
    # ------------------------------------------------------------------
    def ensure_can_advance(self) -> None:
        """Guard forward replay steps against faulted, stale, finished, or detached states."""
        if self._status == RuntimeStatus.FAULTED:
            raise ConflictError(
                "Trading runtime is faulted; rewind or reset before advancing replay.",
                details={
                    "runtime_id": self._runtime_id,
                    "status": self._status.value,
                    "fault_error": self._fault_error,
                },
            )
        if self._status == RuntimeStatus.STALE:
            raise ConflictError(
                "Trading runtime is stale after market data change; reset or acknowledge first.",
                details={
                    "runtime_id": self._runtime_id,
                    "status": self._status.value,
                    "stale_reason": self._stale_reason,
                },
            )
        if self._status == RuntimeStatus.FINISHED:
            raise ConflictError(
                "Trading session is finished; reset or detach before continuing replay.",
                details={"runtime_id": self._runtime_id, "status": self._status.value},
            )
        if self._status == RuntimeStatus.DETACHED:
            raise ConflictError(
                "Trading runtime is detached.",
                details={"runtime_id": self._runtime_id, "status": self._status.value},
            )

    def _ensure_command_allowed(self) -> None:
        if self._read_only:
            raise SessionReadOnlyError()
        if self._status != RuntimeStatus.ACTIVE:
            raise ConflictError(
                f"Trading commands are disabled while runtime is {self._status.value}.",
                details={"runtime_id": self._runtime_id, "status": self._status.value},
            )

    def _init_excursion_for_position(self, pos: Position) -> PositionExcursion:
        spec = self._engine.get_instrument(pos.symbol)
        risk_money: Decimal | None = None
        if spec is not None and pos.sl is not None:
            raw_q = abs(
                calculate_raw_pnl_quote(
                    side=pos.side,
                    open_price=pos.open_price,
                    exit_price=pos.sl,
                    volume=pos.initial_volume,
                    contract_size=spec.contract_size,
                )
            )
            risk_money = self._engine._convert_quote_money(raw_q, spec.quote_currency)
        return PositionExcursion(
            position_id=pos.id,
            symbol=pos.symbol,
            initial_sl=pos.sl,
            initial_risk_money=risk_money,
            mfe_money=max(ZERO_MONEY, pos.floating_pnl),
            mae_money=min(ZERO_MONEY, pos.floating_pnl),
            mfe_price=pos.open_price,
            mae_price=pos.open_price,
        )

    def _update_excursions_after_bar(
        self,
        *,
        symbol: str,
        eb: EngineBar,
        prev_open_ids: set[str],
    ) -> None:
        spec = self._engine.get_instrument(symbol)
        if spec is None:
            return
        spread = self._engine._spread_model.get_spread(
            spec,
            eb.close,
            time_utc=eb.time_utc,
            bar_spread=eb.spread,
        )
        h_bid = quantize_price(eb.high, spec)
        l_bid = quantize_price(eb.low, spec)
        h_ask = quantize_price(h_bid + spread, spec)
        l_ask = quantize_price(l_bid + spread, spec)

        cur_open = self._engine._open_by_symbol.get(symbol, ())
        cur_open_ids = {p.id for p in cur_open}

        # Newly opened on this bar
        for pos in cur_open:
            exc = self._open_excursions.get(pos.id)
            if exc is None:
                exc = self._init_excursion_for_position(pos)
                self._open_excursions[pos.id] = exc
            else:
                fav_px = h_bid if pos.side == OrderSide.BUY else l_ask
                adv_px = l_bid if pos.side == OrderSide.BUY else h_ask
                fav_q = calculate_raw_pnl_quote(
                    side=pos.side,
                    open_price=pos.open_price,
                    exit_price=fav_px,
                    volume=pos.volume,
                    contract_size=spec.contract_size,
                )
                adv_q = calculate_raw_pnl_quote(
                    side=pos.side,
                    open_price=pos.open_price,
                    exit_price=adv_px,
                    volume=pos.volume,
                    contract_size=spec.contract_size,
                )
                fav_m = (
                    self._engine._convert_quote_money(fav_q, spec.quote_currency)
                    + pos.net_realized_pnl
                )
                adv_m = (
                    self._engine._convert_quote_money(adv_q, spec.quote_currency)
                    + pos.net_realized_pnl
                )
                if fav_m > exc.mfe_money:
                    exc.mfe_money = fav_m
                    exc.mfe_price = fav_px
                if adv_m < exc.mae_money:
                    exc.mae_money = adv_m
                    exc.mae_price = adv_px

        # Positions closed during this bar move to _closed_excursions cleanly.
        for closed_id in prev_open_ids - cur_open_ids:
            exc_c = self._open_excursions.pop(closed_id, None)
            pos_c = self._engine._positions.get(closed_id)
            if exc_c is None and pos_c is not None:
                exc_c = self._init_excursion_for_position(pos_c)
            if exc_c is not None and pos_c is not None:
                if pos_c.net_realized_pnl > exc_c.mfe_money:
                    exc_c.mfe_money = pos_c.net_realized_pnl
                    exc_c.mfe_price = pos_c.close_price
                if pos_c.net_realized_pnl < exc_c.mae_money:
                    exc_c.mae_money = pos_c.net_realized_pnl
                    exc_c.mae_price = pos_c.close_price
                self._closed_excursions[closed_id] = exc_c

    def _feed_single_revealed_bar(self, rev_bar: RevealedBar) -> None:
        self._remember_bar_meta(self._symbol, rev_bar)
        eb = _to_engine_bar(self._symbol, rev_bar)
        prev_open_ids = {p.id for p in self._engine._open_by_symbol.get(self._symbol, ())}
        self._engine.process_bar(eb)
        self._update_excursions_after_bar(symbol=self._symbol, eb=eb, prev_open_ids=prev_open_ids)
        self._bar_seq_idx += 1
        self._bars_since_ckpt += 1
        cur_day = eb.time_utc.date()
        if (
            self._bars_since_ckpt >= self._ckpt_bar_interval
            or self._cmds_since_ckpt >= self._ckpt_cmd_interval
            or (self._last_ckpt_day is not None and cur_day != self._last_ckpt_day)
        ):
            self._capture_checkpoint(cursor_utc=eb.time_utc, bar_close_utc=rev_bar.close_utc)

    def _capture_checkpoint(self, *, cursor_utc: datetime, bar_close_utc: datetime) -> None:
        # Never duplicate checkpoint for the exact same cursor timestamp.
        if self._checkpoints and self._checkpoints[-1].cursor_utc == cursor_utc:
            return
        open_exc = tuple(
            exc.clone()
            for exc in sorted(self._open_excursions.values(), key=lambda item: item.position_id)
        )
        ckpt = TradingCheckpoint(
            seq_idx=self._bar_seq_idx,
            cursor_utc=cursor_utc,
            bar_close_utc=bar_close_utc,
            journal_applied=len(self._journal),
            snapshot=self._engine.snapshot_light(),
            open_excursions=open_exc,
        )
        self._checkpoints.append(ckpt)
        self._bars_since_ckpt = 0
        self._cmds_since_ckpt = 0
        self._last_ckpt_day = cursor_utc.date()
        if len(self._checkpoints) > MAX_TOTAL_CHECKPOINTS:
            self._thin_checkpoints()

    def _thin_checkpoints(self) -> None:
        """Retain baseline permanently + dense recent window + daily/weekly thinned middle."""
        if len(self._checkpoints) <= MAX_TOTAL_CHECKPOINTS:
            return
        baseline = self._checkpoints[0]
        recent_start = max(1, len(self._checkpoints) - MAX_RECENT_DENSE_CHECKPOINTS)
        middle = self._checkpoints[1:recent_start]
        recent = self._checkpoints[recent_start:]

        by_day: dict[date, TradingCheckpoint] = {}
        for ck in middle:
            day = ck.cursor_utc.date()
            if day not in by_day:
                by_day[day] = ck
        thinned_middle = sorted(by_day.values(), key=lambda c: c.cursor_utc)

        # If full-year span exceeds budget, coarsen oldest entries to 1 per ISO week.
        max_middle = MAX_TOTAL_CHECKPOINTS - 1 - len(recent)
        if len(thinned_middle) > max_middle and max_middle > 0:
            overflow = len(thinned_middle) - max_middle
            oldest = thinned_middle[: overflow + max(1, max_middle // 4)]
            tail_mid = thinned_middle[len(oldest) :]
            by_week: dict[tuple[int, int], TradingCheckpoint] = {}
            for ck in oldest:
                iso = ck.cursor_utc.isocalendar()
                wk_key = (iso.year, iso.week)
                if wk_key not in by_week:
                    by_week[wk_key] = ck
            thinned_middle = [*sorted(by_week.values(), key=lambda c: c.cursor_utc), *tail_mid]

        self._checkpoints = [baseline, *thinned_middle, *recent]

    def on_bars_revealed(
        self,
        bars: Sequence[RevealedBar],
        *,
        seq: int,
        replay_state: ReplayState,
    ) -> None:
        """Process revealed bars synchronously inside replay lock BEFORE tick emit."""
        prev_ev_seq = self._engine._events.last_seq
        for rev in bars:
            self._feed_single_revealed_bar(rev)
        new_evs = [self.enrich_event(ev) for ev in self._engine.get_events(since_seq=prev_ev_seq)]
        self._bump_runtime_seq()
        self._pending_events = new_evs
        self._pending_update_payload = self.build_tick_update_payload(
            replay_seq=seq,
            cursor_utc=replay_state.cursor_utc,
            bar_close_utc_val=replay_state.replay_time_utc,
            new_events=new_evs,
        )

    def consume_pending_tick_update(self) -> tuple[dict[str, Any] | None, list[dict[str, Any]]]:
        """Atomically pop latest prepared update payload and events for WS broadcast."""
        upd = self._pending_update_payload
        evs = self._pending_events
        self._pending_update_payload = None
        self._pending_events = []
        return upd, evs

    async def on_forward_seek_chunk(
        self,
        bars: Sequence[RevealedBar],
        *,
        processed_count: int,
        total_estimate: int,
        replay_id: str,
    ) -> None:
        """Feed one forward jump batch and emit throttled `trading.progress` notification."""
        for rev in bars:
            self._feed_single_revealed_bar(rev)
        done = processed_count + len(bars)
        pct = min(99, int((done * 100) / max(1, total_estimate)))
        if self._on_progress is not None and bars:
            await _maybe_await(
                self._on_progress(
                    TradingProgressUpdate(
                        replay_id=replay_id,
                        runtime_id=self._runtime_id,
                        processed_bars=done,
                        total_estimate=max(done, total_estimate),
                        percent=pct,
                        cursor_utc=bars[-1].bar.time_utc,
                    )
                )
            )
        await asyncio.sleep(0)

    async def on_forward_jump_complete(
        self,
        *,
        seq: int,
        replay_state: ReplayState,
        processed_bars: int,
    ) -> None:
        """Finalize forward seek / next-day jump and broadcast completion progress + state."""
        _ = processed_bars
        self._bump_runtime_seq()
        if self._on_progress is not None:
            await _maybe_await(
                self._on_progress(
                    TradingProgressUpdate(
                        replay_id=replay_state.replay_id,
                        runtime_id=self._runtime_id,
                        processed_bars=processed_bars,
                        total_estimate=processed_bars,
                        percent=100,
                        cursor_utc=replay_state.cursor_utc,
                    )
                )
            )
        if self._on_update is not None:
            upd = self.build_tick_update_payload(
                replay_seq=seq,
                cursor_utc=replay_state.cursor_utc,
                bar_close_utc_val=replay_state.replay_time_utc,
                new_events=[],
            )
            await _maybe_await(self._on_update(upd))
        if self._on_state is not None:
            await _maybe_await(self._on_state(self.build_state_payload(replay_seq=seq)))

    async def on_rewind(
        self,
        *,
        target_pos: BarPos,
        target_bar: RevealedBar,
        store: ReplayWindowStore,
        seq: int,
        replay_state: ReplayState,
    ) -> None:
        """Rewind complete trading state cleanly to `target_bar` (Option A)."""
        prev_cursor = self._engine.current_time_utc
        target_t = target_bar.bar.time_utc
        self._remember_bar_meta(self._symbol, target_bar)

        surviving_journal = [e for e in self._journal if e.cursor_utc <= target_t]
        discarded_count = len(self._journal) - len(surviving_journal)

        baseline = self._checkpoints[0] if self._checkpoints else None
        if baseline is None or target_t < baseline.cursor_utc:
            # Rewind went earlier than initial attach bar: rebuild clean engine at target_t.
            self._rebuild_engine_at_bar(target_bar)
            restored_ckpt_cursor = target_t
            replayed_bars = 0
            replayed_cmds = 0
        else:
            candidates = [c for c in self._checkpoints if c.cursor_utc <= target_t]
            ckpt = candidates[-1] if candidates else baseline
            restored_ckpt_cursor = ckpt.cursor_utc

            self._engine.restore_light(ckpt.snapshot)
            self._bar_seq_idx = ckpt.seq_idx
            self._bars_since_ckpt = 0
            self._cmds_since_ckpt = 0
            self._last_ckpt_day = ckpt.cursor_utc.date()

            # Restore open excursions from checkpoint and drop future closed excursions.
            self._open_excursions = {
                item.position_id: item.clone() for item in ckpt.open_excursions
            }
            valid_pos_ids = set(self._engine._positions.keys())
            self._closed_excursions = {
                pid: exc
                for pid, exc in self._closed_excursions.items()
                if pid in valid_pos_ids and pid not in self._open_excursions
            }

            if self._status == RuntimeStatus.FAULTED:
                self._status = RuntimeStatus.ACTIVE
                self._fault_error = None

            pending_cmds = [e for e in surviving_journal if e.journal_seq > ckpt.journal_applied]
            cmd_idx = 0
            replayed_cmds = 0
            replayed_bars = 0

            # Commands that ran at ckpt.cursor_utc right after ckpt was taken
            while (
                cmd_idx < len(pending_cmds)
                and pending_cmds[cmd_idx].cursor_utc <= ckpt.cursor_utc
            ):
                self._replay_journal_entry(pending_cmds[cmd_idx])
                cmd_idx += 1
                replayed_cmds += 1
            self._purge_deleted_positions_for_replay_time(ckpt.cursor_utc)

            # Stream bars strictly in (ckpt_pos, target_pos]
            if ckpt.cursor_utc < target_t:
                ckpt_res = await store.find_bar_at_or_before(ckpt.cursor_utc)
                if ckpt_res is None:
                    raise EngineError(
                        EngineErrorCode.SERIALIZATION_ERROR,
                        f"Checkpoint timestamp {ckpt.cursor_utc} missing from ReplayWindowStore.",
                    )
                ckpt_pos, _ = ckpt_res
                async for batch in store.iter_bar_chunks(ckpt_pos, target_pos, batch_size=2048):
                    for rev in batch:
                        self._feed_single_revealed_bar(rev)
                        replayed_bars += 1
                        b_t = rev.bar.time_utc
                        while (
                            cmd_idx < len(pending_cmds) and pending_cmds[cmd_idx].cursor_utc <= b_t
                        ):
                            self._replay_journal_entry(pending_cmds[cmd_idx])
                            cmd_idx += 1
                            replayed_cmds += 1
                        self._purge_deleted_positions_for_replay_time(b_t)

            while cmd_idx < len(pending_cmds):
                self._replay_journal_entry(pending_cmds[cmd_idx])
                cmd_idx += 1
                replayed_cmds += 1
            self._purge_deleted_positions_for_replay_time(target_t)

            self._checkpoints = [c for c in self._checkpoints if c.cursor_utc <= target_t]

        self._deleted_positions = {
            pid: (ot, ct)
            for pid, (ot, ct) in self._deleted_positions.items()
            if ct <= target_t
        }
        if baseline is None or target_t < baseline.cursor_utc:
            self._deleted_positions.clear()

        self._journal = surviving_journal
        self._next_journal_seq = (self._journal[-1].journal_seq + 1) if self._journal else 1
        self._cmds_since_ckpt = 0
        self._pending_update_payload = None
        self._pending_events = []
        self._bump_runtime_seq()

        summary = RewindSummary(
            replay_id=replay_state.replay_id,
            from_cursor_utc=prev_cursor,
            to_cursor_utc=target_t,
            to_bar_close_utc=target_bar.close_utc,
            restored_checkpoint_cursor_utc=restored_ckpt_cursor,
            replayed_bars=replayed_bars,
            replayed_commands=replayed_cmds,
            discarded_commands=discarded_count,
            seq=seq,
        )
        state_payload = self.build_state_payload(replay_seq=seq)
        if self._on_rewound is not None:
            await _maybe_await(self._on_rewound(summary, state_payload))
        if self._on_state is not None:
            await _maybe_await(self._on_state(state_payload))

    def _rebuild_engine_at_bar(self, target_bar: RevealedBar) -> None:
        orig_cfg = self._engine.config
        clean_cfg = AccountConfig(
            starting_balance=orig_cfg.starting_balance,
            currency=orig_cfg.currency,
            leverage=orig_cfg.leverage,
            mode=orig_cfg.mode,
            intrabar_policy=orig_cfg.intrabar_policy,
            conversion_rates=dict(orig_cfg.conversion_rates),
            conversion_provider=orig_cfg.conversion_provider,
            spread_model=orig_cfg.spread_model,
            margin_model=orig_cfg.margin_model,
            commission_model=orig_cfg.commission_model,
            slippage_model=orig_cfg.slippage_model,
            swap_config=orig_cfg.swap_config,
            margin_price_basis=orig_cfg.margin_price_basis,
            margin_call=orig_cfg.margin_call,
            stop_out=orig_cfg.stop_out,
            risk=orig_cfg.risk,
            challenge=orig_cfg.challenge,
            daily_anchor=orig_cfg.daily_anchor,
            default_break_even=orig_cfg.default_break_even,
            default_trailing_stop=orig_cfg.default_trailing_stop,
            label=orig_cfg.label,
            equity_sample_interval_seconds=orig_cfg.equity_sample_interval_seconds,
            money_decimals=orig_cfg.money_decimals,
            initial_time_utc=target_bar.bar.time_utc,
        )
        self._engine = TradingEngineCore(
            config=clean_cfg,
            instruments=list(self._instruments.values()),
        )
        self._open_excursions.clear()
        self._closed_excursions.clear()
        self._bar_seq_idx = 0
        self._bars_since_ckpt = 0
        self._cmds_since_ckpt = 0
        if self._status == RuntimeStatus.FAULTED:
            self._status = RuntimeStatus.ACTIVE
            self._fault_error = None
        self._seed_initial_bar(target_bar)

    async def on_data_changed(
        self,
        *,
        new_data_version: int,
        replay_state: ReplayState,
    ) -> None:
        """Transition runtime to STALE when underlying stored bars change."""
        self._bound_data_version = new_data_version
        self._status = RuntimeStatus.STALE
        self._stale_reason = (
            f"Market data updated for {self._symbol} (version {new_data_version}); "
            "trading paused until reset or acknowledgement."
        )
        self._bump_runtime_seq()
        if self._on_state is not None:
            await _maybe_await(
                self._on_state(self.build_state_payload(replay_seq=replay_state.seq))
            )

    async def on_playback_error(
        self,
        exc: Exception,
        replay_state: ReplayState,
    ) -> None:
        """Fault runtime cleanly and emit error details when an engine error occurs mid-bar."""
        err_code = (
            exc.code.value
            if isinstance(exc, EngineError)
            else ErrorCode.INTERNAL_ERROR.value
        )
        self._status = RuntimeStatus.FAULTED
        self._fault_error = {"code": err_code, "message": str(exc)}
        self._bump_runtime_seq()
        if self._on_state is not None:
            await _maybe_await(
                self._on_state(self.build_state_payload(replay_seq=replay_state.seq))
            )

    async def on_replay_stopped(self, replay_id: str) -> None:
        """Detach cleanly when the bound ReplayEngine session is stopped."""
        if self.replay_id == replay_id or self._status != RuntimeStatus.DETACHED:
            self._replay_engine.set_runtime_hook(None)
            self._status = RuntimeStatus.DETACHED
            self._bump_runtime_seq()

    # ------------------------------------------------------------------
    # Command Execution & Journaled Actions
    # ------------------------------------------------------------------
    async def execute_command(
        self,
        command_type: TradingCommandType,
        params: dict[str, Any],
    ) -> Any:
        """Execute a mutating trading command atomically under ReplayEngine exclusive lock."""
        async with self._replay_engine.exclusive_lock:
            self._ensure_command_allowed()
            r_state = self._replay_engine.snapshot()
            prev_ev_seq = self._engine._events.last_seq
            prev_open_ids = {p.id for p in self._engine._open_positions}

            result, should_journal = self._apply_engine_command(command_type, params)
            if should_journal:
                entry = CommandJournalEntry(
                    journal_seq=self._next_journal_seq,
                    cursor_utc=r_state.cursor_utc,
                    bar_close_utc=r_state.replay_time_utc,
                    symbol=str(params.get("symbol", self._symbol)).strip().upper(),
                    command_type=command_type,
                    params=dict(params),
                )
                self._next_journal_seq += 1
                self._journal.append(entry)
                self._cmds_since_ckpt += 1

            self._sync_excursions_after_command(prev_open_ids=prev_open_ids)
            new_evs = [
                self.enrich_event(ev) for ev in self._engine.get_events(since_seq=prev_ev_seq)
            ]
            self._bump_runtime_seq()
            state_payload = self.build_state_payload(replay_seq=r_state.seq)

        if self._on_event is not None:
            for ev_dict in new_evs:
                await _maybe_await(self._on_event(r_state.replay_id, ev_dict))
        if self._on_state is not None:
            await _maybe_await(self._on_state(state_payload))
        return result

    def _delete_position_from_engine_and_checkpoints(self, position_id: str) -> Position:
        deleted_pos, deleted_idx, removed_ev_times, daily_deltas, ambiguous_delta = (
            self._engine.delete_closed_position(position_id)
        )
        self._closed_excursions.pop(position_id, None)

        close_t = deleted_pos.close_time or deleted_pos.open_time
        q = self._engine.config.quantize_money
        balance_delta = q(deleted_pos.realized_pnl + deleted_pos.swap - deleted_pos.commission)
        mc_cfg = self._engine.config.margin_call
        mc_level = mc_cfg.level if (mc_cfg is not None and mc_cfg.enabled) else None
        eq_points = self._engine.get_equity_curve()
        start_bal = q(self._engine.config.starting_balance)

        updated_checkpoints: list[TradingCheckpoint] = []
        for idx, ck in enumerate(self._checkpoints):
            snap = ck.snapshot
            if deleted_idx >= snap.position_history_count:
                updated_checkpoints.append(ck)
                continue
            if any(open_p.id == deleted_pos.id for _, open_p in snap.open_positions):
                if idx == 0:
                    updated_checkpoints.append(ck)
                continue
            removed_before = sum(1 for t in removed_ev_times if t <= ck.cursor_utc)
            new_bal = q(snap.balance - balance_delta)
            new_eq = new_bal + snap.floating_pnl
            hwm_candidates = [start_bal, new_eq]
            hwm_candidates.extend(pt.equity for pt in eq_points if pt.time_utc <= ck.cursor_utc)
            new_snap = adjust_snapshot_for_deleted_position(
                snap,
                deleted_idx=deleted_idx,
                pos=deleted_pos,
                close_time_utc=close_t,
                balance_delta=balance_delta,
                ambiguous_delta=ambiguous_delta,
                removed_events_count=removed_before,
                daily_deltas=daily_deltas,
                high_water_mark_equity=max(hwm_candidates),
                quantize_money=q,
                margin_call_level=mc_level,
            )
            updated_checkpoints.append(
                TradingCheckpoint(
                    seq_idx=ck.seq_idx,
                    cursor_utc=ck.cursor_utc,
                    bar_close_utc=ck.bar_close_utc,
                    journal_applied=ck.journal_applied,
                    snapshot=new_snap,
                    open_excursions=ck.open_excursions,
                )
            )
        self._checkpoints = updated_checkpoints
        return deleted_pos

    def _purge_deleted_positions_for_replay_time(self, replay_time_utc: datetime) -> None:
        if not self._deleted_positions:
            return
        for pid, (_ot, close_t) in self._deleted_positions.items():
            if close_t <= replay_time_utc:
                pos_cur = self._engine.get_position(pid)
                if pos_cur is not None and pos_cur.status == PositionStatus.CLOSED:
                    self._delete_position_from_engine_and_checkpoints(pid)

    async def delete_closed_position(self, position_id: str) -> Position:
        """Delete a closed trade from history and reconcile account, equity & checkpoints."""
        async with self._replay_engine.exclusive_lock:
            self._ensure_command_allowed()
            r_state = self._replay_engine.snapshot()
            deleted_pos = self._delete_position_from_engine_and_checkpoints(position_id)
            open_t = deleted_pos.open_time
            close_t = deleted_pos.close_time or open_t
            self._deleted_positions[deleted_pos.id] = (open_t, close_t)
            self._bump_runtime_seq()
            state_payload = self.build_state_payload(replay_seq=r_state.seq)

        if self._on_state is not None:
            await _maybe_await(self._on_state(state_payload))
        return deleted_pos

    def _sync_excursions_after_command(self, *, prev_open_ids: set[str]) -> None:
        cur_open_ids = {p.id for p in self._engine._open_positions}
        for pos in self._engine._open_positions:
            if pos.id not in self._open_excursions:
                self._open_excursions[pos.id] = self._init_excursion_for_position(pos)
        for closed_id in prev_open_ids - cur_open_ids:
            exc_c = self._open_excursions.pop(closed_id, None)
            pos_c = self._engine._positions.get(closed_id)
            if exc_c is not None and pos_c is not None:
                if pos_c.net_realized_pnl > exc_c.mfe_money:
                    exc_c.mfe_money = pos_c.net_realized_pnl
                    exc_c.mfe_price = pos_c.close_price
                if pos_c.net_realized_pnl < exc_c.mae_money:
                    exc_c.mae_money = pos_c.net_realized_pnl
                    exc_c.mae_price = pos_c.close_price
                self._closed_excursions[closed_id] = exc_c

    def _replay_journal_entry(self, entry: CommandJournalEntry) -> None:
        prev_open_ids = {p.id for p in self._engine._open_positions}
        self._apply_engine_command(entry.command_type, entry.params)
        self._sync_excursions_after_command(prev_open_ids=prev_open_ids)

    def _apply_engine_command(
        self,
        command_type: TradingCommandType,
        params: dict[str, Any],
    ) -> tuple[Any, bool]:
        """Dispatch normalized command to TradingEngineCore and return (result, journal_flag)."""
        if command_type == TradingCommandType.PLACE_ORDER:
            raw_exp = params.get("expire_time")
            exp_dt = parse_iso_utc(str(raw_exp)) if raw_exp else None
            raw_ts = params.get("trailing_stop")
            ts_cfg = TrailingStopConfig.from_dict(raw_ts) if raw_ts else None
            raw_be = params.get("break_even")
            be_cfg = BreakEvenRule.from_dict(raw_be) if raw_be else None
            oco_link_id = (
                str(params["oco_link_order_id"]).strip()
                if params.get("oco_link_order_id")
                else None
            )
            if oco_link_id is not None:
                oco_err = self._engine.validate_oco_link_candidate(
                    oco_link_id, order_type=str(params["order_type"])
                )
                if oco_err is not None:
                    raise EngineError(oco_err[0], oco_err[1])
            ord_res = self._engine.place_order(
                symbol=str(params.get("symbol", self._symbol)),
                side=OrderSide(str(params["side"])),
                order_type=OrderType(str(params["order_type"])),
                volume=coerce_decimal(params["volume"], field_name="volume"),
                price=params.get("price"),
                stop_price=params.get("stop_price"),
                limit_price=params.get("limit_price"),
                sl=params.get("sl"),
                tp=params.get("tp"),
                time_in_force=TimeInForce(str(params.get("time_in_force", TimeInForce.GTC.value))),
                expire_time=exp_dt,
                trailing_stop=ts_cfg,
                break_even=be_cfg,
                tag=str(params.get("tag", "")),
                comment=str(params.get("comment", "")),
            )
            if oco_link_id is not None and ord_res.status == OrderStatus.PENDING:
                link_res = self._engine.link_orders(
                    [oco_link_id, ord_res.id],
                    cancel_on_manual_cancel=bool(params.get("oco_cancel_on_manual_cancel", False)),
                )
                if link_res.ok:
                    updated_ord = self._engine.get_order(ord_res.id)
                    if updated_ord is not None:
                        ord_res = updated_ord.clone()
            # Even REJECTED place_order increments order seq & emits ORDER_REJECTED event.
            return ord_res, True

        if command_type == TradingCommandType.MODIFY_ORDER:
            res = self._engine.modify_order(
                str(params["order_id"]),
                price=params.get("price"),
                stop_price=params.get("stop_price"),
                limit_price=params.get("limit_price"),
                sl=params.get("sl"),
                tp=params.get("tp"),
                clear_sl=bool(params.get("clear_sl", False)),
                clear_tp=bool(params.get("clear_tp", False)),
            )
            return res, res.ok

        if command_type == TradingCommandType.CANCEL_ORDER:
            res = self._engine.cancel_order(str(params["order_id"]))
            return res, res.ok

        if command_type == TradingCommandType.CANCEL_ALL:
            sym = params.get("symbol")
            res = self._engine.cancel_all_orders(symbol=str(sym) if sym else None)
            return res, res.ok

        if command_type == TradingCommandType.LINK_ORDERS:
            res = self._engine.link_orders(
                [str(x) for x in params["order_ids"]],
                cancel_on_manual_cancel=bool(params.get("cancel_on_manual_cancel", False)),
            )
            return res, res.ok

        if command_type == TradingCommandType.CLOSE_POSITION:
            res = self._engine.close_position(
                str(params["position_id"]),
                volume=params.get("volume"),
            )
            return res, res.ok

        if command_type == TradingCommandType.CLOSE_ALL:
            sym = params.get("symbol")
            flt = str(params.get("filter", "all"))
            res = self._engine.close_all(
                symbol=str(sym) if sym else None,
                filter_mode=flt,
            )
            return res, res.ok

        if command_type == TradingCommandType.REVERSE_POSITION:
            res = self._engine.reverse_position(
                str(params["position_id"]),
                sl=params.get("sl"),
                tp=params.get("tp"),
            )
            return res, res.ok

        if command_type == TradingCommandType.MODIFY_POSITION:
            raw_ts = params.get("trailing_stop")
            raw_be = params.get("break_even")
            res = self._engine.modify_position(
                str(params["position_id"]),
                sl=params.get("sl"),
                tp=params.get("tp"),
                clear_sl=bool(params.get("clear_sl", False)),
                clear_tp=bool(params.get("clear_tp", False)),
                trailing_stop=TrailingStopConfig.from_dict(raw_ts) if raw_ts else None,
                clear_trailing_stop=bool(params.get("clear_trailing_stop", False)),
                break_even=BreakEvenRule.from_dict(raw_be) if raw_be else None,
                clear_break_even=bool(params.get("clear_break_even", False)),
            )
            return res, res.ok

        if command_type == TradingCommandType.MOVE_TO_BREAK_EVEN:
            res = self._engine.move_to_break_even(
                str(params["position_id"]),
                offset=params.get("offset", "0"),
                offset_unit=DistanceUnit(str(params.get("offset_unit", DistanceUnit.PRICE.value))),
                account_for_costs=bool(params.get("account_for_costs", False)),
            )
            return res, res.ok

        raise BadRequestError(f"Unsupported command type: {command_type!r}")

    # ------------------------------------------------------------------
    # Reset, Acknowledge Stale, Finish Session, Detach
    # ------------------------------------------------------------------
    async def reset(self, *, account_config: AccountConfig | None = None) -> dict[str, Any]:
        """Reset engine, checkpoints, and journal cleanly at current replay cursor."""
        async with self._replay_engine.exclusive_lock:
            if self._read_only:
                raise SessionReadOnlyError()
            r_state = self._replay_engine.snapshot()
            cfg = account_config or self._engine.config
            clean_cfg = AccountConfig(
                starting_balance=cfg.starting_balance,
                currency=cfg.currency,
                leverage=cfg.leverage,
                mode=cfg.mode,
                intrabar_policy=cfg.intrabar_policy,
                conversion_rates=dict(cfg.conversion_rates),
                conversion_provider=cfg.conversion_provider,
                spread_model=cfg.spread_model,
                margin_model=cfg.margin_model,
                commission_model=cfg.commission_model,
                slippage_model=cfg.slippage_model,
                swap_config=cfg.swap_config,
                margin_price_basis=cfg.margin_price_basis,
                margin_call=cfg.margin_call,
                stop_out=cfg.stop_out,
                risk=cfg.risk,
                challenge=cfg.challenge,
                daily_anchor=cfg.daily_anchor,
                default_break_even=cfg.default_break_even,
                default_trailing_stop=cfg.default_trailing_stop,
                label=cfg.label,
                equity_sample_interval_seconds=cfg.equity_sample_interval_seconds,
                money_decimals=cfg.money_decimals,
                initial_time_utc=r_state.cursor_utc,
            )
            self._engine = TradingEngineCore(
                config=clean_cfg,
                instruments=list(self._instruments.values()),
            )
            self._status = RuntimeStatus.ACTIVE
            self._fault_error = None
            self._stale_reason = None
            self._bound_data_version = r_state.data_version
            self._journal.clear()
            self._checkpoints.clear()
            self._open_excursions.clear()
            self._closed_excursions.clear()
            self._deleted_positions.clear()
            self._pending_update_payload = None
            self._pending_events = []
            self._next_journal_seq = 1
            self._bar_seq_idx = 0
            self._bars_since_ckpt = 0
            self._cmds_since_ckpt = 0
            if r_state.last_bar is not None:
                self._seed_initial_bar(r_state.last_bar)
            self._bump_runtime_seq()
            payload = self.build_state_payload(replay_seq=r_state.seq)

        if self._on_state is not None:
            await _maybe_await(self._on_state(payload))
        return payload

    async def acknowledge_stale(self) -> dict[str, Any]:
        """Clear STALE status if data update does not require full reset."""
        async with self._replay_engine.exclusive_lock:
            if self._read_only:
                raise SessionReadOnlyError()
            if self._status != RuntimeStatus.STALE:
                return self.build_state_payload()
            r_state = self._replay_engine.snapshot()
            self._bound_data_version = r_state.data_version
            self._status = RuntimeStatus.ACTIVE
            self._stale_reason = None
            self._bump_runtime_seq()
            payload = self.build_state_payload(replay_seq=r_state.seq)
        if self._on_state is not None:
            await _maybe_await(self._on_state(payload))
        return payload

    async def finish_session(
        self,
        *,
        close_open_positions: bool = True,
        cancel_pending_orders: bool = True,
    ) -> dict[str, Any]:
        """Finalize session, optionally flattening open trades & cancelling pending orders."""
        paused = False
        if self._replay_engine.snapshot().status.value == "playing":
            await self._replay_engine.pause()
            paused = True
        _ = paused

        async with self._replay_engine.exclusive_lock:
            if self._read_only:
                raise SessionReadOnlyError()
            if self._status == RuntimeStatus.DETACHED:
                raise ConflictError("Trading runtime is detached.")
            r_state = self._replay_engine.snapshot()
            prev_ev_seq = self._engine._events.last_seq
            prev_open_ids = {p.id for p in self._engine._open_positions}

            if close_open_positions and self._engine.get_open_positions():
                self._engine.close_all()
            if cancel_pending_orders:
                for pending in list(self._engine.get_pending_orders()):
                    if pending.status == OrderStatus.PENDING:
                        self._engine.cancel_order(pending.id)

            self._sync_excursions_after_command(prev_open_ids=prev_open_ids)
            self._status = RuntimeStatus.FINISHED
            self._bump_runtime_seq()
            new_evs = [
                self.enrich_event(ev) for ev in self._engine.get_events(since_seq=prev_ev_seq)
            ]
            state_payload = self.build_state_payload(replay_seq=r_state.seq)
            summary = {
                "runtime_id": self._runtime_id,
                "replay_id": r_state.replay_id,
                "status": self._status.value,
                "account": self._engine.get_account_state().to_dict(),
                "history": self.get_history(),
                "equity_curve": self.get_equity_curve(),
                "events": self.get_events(),
            }

        if self._on_event is not None:
            for ev_dict in new_evs:
                await _maybe_await(self._on_event(r_state.replay_id, ev_dict))
        if self._on_state is not None:
            await _maybe_await(self._on_state(state_payload))
        return summary

    async def detach(self) -> dict[str, Any]:
        """Unbind this runtime cleanly from its ReplayEngine."""
        async with self._replay_engine.exclusive_lock:
            r_state = self._replay_engine.snapshot()
            self._replay_engine.set_runtime_hook(None)
            self._status = RuntimeStatus.DETACHED
            self._bump_runtime_seq()
            payload = self.build_state_payload(replay_seq=r_state.seq)
        if self._on_state is not None:
            await _maybe_await(self._on_state(payload))
        return payload

    # ------------------------------------------------------------------
    # Full Runtime Serialization (Phase 5 Save/Restore Ready)
    # ------------------------------------------------------------------
    def to_dict(self) -> dict[str, Any]:
        """Serialize complete TradingRuntime state (engine, journal, checkpoints, excursions)."""
        return {
            "schema_version": 1,
            "runtime_id": self._runtime_id,
            "replay_id": self.replay_id,
            "symbol": self._symbol,
            "instruments": [
                inst.model_dump(mode="json") for _, inst in sorted(self._instruments.items())
            ],
            "bound_data_version": self._bound_data_version,
            "checkpoint_bar_interval": self._ckpt_bar_interval,
            "checkpoint_cmd_interval": self._ckpt_cmd_interval,
            "status": self._status.value,
            "read_only": self._read_only,
            "fault_error": self._fault_error,
            "stale_reason": self._stale_reason,
            "runtime_seq": self._runtime_seq,
            "bar_seq_idx": self._bar_seq_idx,
            "bars_since_ckpt": self._bars_since_ckpt,
            "cmds_since_ckpt": self._cmds_since_ckpt,
            "last_ckpt_day": self._last_ckpt_day.isoformat() if self._last_ckpt_day else None,
            "next_journal_seq": self._next_journal_seq,
            "engine": self._engine.to_dict(),
            "journal": [entry.to_dict() for entry in self._journal],
            "checkpoints": [ckpt.to_dict() for ckpt in self._checkpoints],
            "open_excursions": [
                exc.to_dict()
                for _, exc in sorted(self._open_excursions.items())
            ],
            "closed_excursions": [
                exc.to_dict()
                for _, exc in sorted(self._closed_excursions.items())
            ],
            "deleted_positions": [
                {
                    "position_id": pid,
                    "open_time_utc": format_iso_utc(times[0]),
                    "close_time_utc": format_iso_utc(times[1]),
                }
                for pid, times in sorted(self._deleted_positions.items())
            ],
            "active_resolution": {k: v.value for k, v in sorted(self._active_resolution.items())},
        }

    @classmethod
    def from_dict(
        cls,
        payload: dict[str, Any],
        *,
        replay_engine: ReplayEngine,
        on_state: StateNotifyCallback | None = None,
        on_update: UpdateNotifyCallback | None = None,
        on_event: EventNotifyCallback | None = None,
        on_rewound: RewoundNotifyCallback | None = None,
        on_progress: ProgressNotifyCallback | None = None,
    ) -> TradingRuntime:
        """Rehydrate a TradingRuntime cleanly and attach to `replay_engine`."""
        engine = TradingEngineCore.from_dict(payload["engine"])
        instruments = {
            inst.symbol.upper(): inst
            for inst in (
                Instrument.model_validate(item) for item in payload.get("instruments", [])
            )
        }
        runtime = cls(
            runtime_id=str(payload["runtime_id"]),
            replay_engine=replay_engine,
            engine=engine,
            instruments=instruments,
            primary_symbol=str(payload["symbol"]),
            bound_data_version=int(payload["bound_data_version"]),
            checkpoint_bar_interval=int(
                payload.get("checkpoint_bar_interval", DEFAULT_CHECKPOINT_BAR_INTERVAL)
            ),
            checkpoint_cmd_interval=int(
                payload.get("checkpoint_cmd_interval", DEFAULT_CHECKPOINT_CMD_INTERVAL)
            ),
            on_state=on_state,
            on_update=on_update,
            on_event=on_event,
            on_rewound=on_rewound,
            on_progress=on_progress,
        )
        runtime._status = RuntimeStatus(str(payload.get("status", RuntimeStatus.ACTIVE.value)))
        runtime._read_only = bool(payload.get("read_only", False))
        runtime._fault_error = payload.get("fault_error")
        runtime._stale_reason = payload.get("stale_reason")
        runtime._runtime_seq = int(payload.get("runtime_seq", 0))
        runtime._bar_seq_idx = int(payload.get("bar_seq_idx", 0))
        runtime._bars_since_ckpt = int(payload.get("bars_since_ckpt", 0))
        runtime._cmds_since_ckpt = int(payload.get("cmds_since_ckpt", 0))
        raw_day = payload.get("last_ckpt_day")
        runtime._last_ckpt_day = date.fromisoformat(str(raw_day)) if raw_day else None
        runtime._next_journal_seq = int(payload.get("next_journal_seq", 1))
        runtime._journal = [
            CommandJournalEntry.from_dict(item) for item in payload.get("journal", [])
        ]
        runtime._checkpoints = [
            TradingCheckpoint.from_dict(item) for item in payload.get("checkpoints", [])
        ]
        runtime._open_excursions = {
            item["position_id"]: PositionExcursion.from_dict(item)
            for item in payload.get("open_excursions", [])
        }
        runtime._closed_excursions = {
            item["position_id"]: PositionExcursion.from_dict(item)
            for item in payload.get("closed_excursions", [])
        }
        runtime._deleted_positions = {
            str(item["position_id"]): (
                parse_iso_utc(str(item["open_time_utc"])),
                parse_iso_utc(str(item["close_time_utc"])),
            )
            for item in payload.get("deleted_positions", [])
        }
        runtime._active_resolution = {
            str(sym): Timeframe(str(tf))
            for sym, tf in payload.get("active_resolution", {}).items()
        }
        if runtime._status != RuntimeStatus.DETACHED:
            replay_engine.set_runtime_hook(runtime)
        return runtime
