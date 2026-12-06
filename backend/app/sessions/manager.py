"""Phase 5 SessionManager: lifecycle, single-session consistency, background autosave & rules."""

from __future__ import annotations

import asyncio
import logging
import uuid
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime, timedelta
from decimal import ROUND_HALF_UP, Decimal
from typing import TYPE_CHECKING, Any

from app.alerts.repository import AlertRepository
from app.candles.service import CandleService
from app.chart_templates.repository import ChartTemplateRepository
from app.core.errors import ConflictError, NotFoundError, SessionReadOnlyError
from app.core.timeframes import Timeframe, ensure_utc
from app.db.repositories import DataCatalogRepository, SettingsRepository
from app.drawings.repository import DrawingRepository
from app.engine import (
    AccountConfig,
    AccountMode,
    ChallengeStatus,
    FixedRateProvider,
    IntrabarPolicy,
    MarginPriceBasis,
    OrderSide,
    StandardMarginModel,
)
from app.engine.calculations import compute_pip_value_account
from app.engine.models import InstrumentSpec, coerce_decimal
from app.indicators.repository import IndicatorRepository
from app.instruments.registry import SqliteInstrumentRegistry
from app.journal.repository import JournalRepository
from app.providers.base import DataProvider
from app.replay import ReplayEngine, ReplayManager, ReplayState, ReplayStatus, ReplayStepResult
from app.replay.window_store import bar_close_utc
from app.sessions.models import (
    SessionEndReason,
    SessionEquityPoint,
    SessionRecord,
    SessionSortField,
    SessionStatus,
    SessionSummary,
    SessionTemplateRecord,
    SessionTradeRecord,
)
from app.sessions.repository import SessionRepository
from app.sessions.schemas import (
    SessionCreateRequest,
    SessionDashboardStats,
    SessionQuotePreview,
    SessionValidationWarningSchema,
)
from app.sessions.summary import build_session_chart_state, compute_session_summary
from app.sessions.validation import inspect_range_warnings, validate_session_create
from app.trading import TradingManager, TradingRuntime
from app.trading.config_builder import build_account_config_from_attach
from app.trading.schemas import (
    ChallengeConfigInput,
    CommissionConfigInput,
    MarginCallConfigInput,
    RiskConfigInput,
    SlippageConfigInput,
    SpreadConfigInput,
    StopOutConfigInput,
    SwapConfigInput,
    TradingAttachRequest,
)

if TYPE_CHECKING:
    from app.analytics.service import AnalyticsService

logger = logging.getLogger("kandeladesk.sessions.manager")

SessionStateNotifyCallback = Callable[
    [SessionRecord, bool, datetime | None, int], Awaitable[None] | None
]
SessionEndOfRangeCallback = Callable[
    [str, str, datetime, int], Awaitable[None] | None
]
SessionFinishedCallback = Callable[
    [SessionRecord, SessionEndReason, SessionSummary], Awaitable[None] | None
]


async def _maybe_await(res: Awaitable[None] | None) -> None:
    if res is not None:
        await res


def _decimal_to_str2(val: Decimal) -> str:
    return str(val.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP))


def _extract_chart_appearance(raw: dict[str, Any] | None) -> dict[str, Any]:
    if not raw:
        return {}
    out: dict[str, Any] = {}
    if isinstance(raw.get("scale_mode"), str):
        out["scale_mode"] = raw["scale_mode"]
    if isinstance(raw.get("auto_scale"), bool):
        out["auto_scale"] = raw["auto_scale"]
    if isinstance(raw.get("invert_scale"), bool):
        out["invert_scale"] = raw["invert_scale"]
    if isinstance(raw.get("colors"), dict):
        out["colors"] = dict(raw["colors"])
    if isinstance(raw.get("legend"), dict):
        out["legend"] = dict(raw["legend"])
    if isinstance(raw.get("chart_template_id"), str) and raw["chart_template_id"].strip():
        out["chart_template_id"] = raw["chart_template_id"].strip()
    if isinstance(raw.get("chart_template_name"), str) and raw["chart_template_name"].strip():
        out["chart_template_name"] = raw["chart_template_name"].strip()
    return out


class SessionManager:
    """Orchestrates formal replay+trading backtest sessions cleanly & crash-safely."""

    def __init__(
        self,
        *,
        repo: SessionRepository,
        provider: DataProvider,
        catalog: DataCatalogRepository,
        settings_repo: SettingsRepository,
        registry: SqliteInstrumentRegistry,
        candle_service: CandleService,
        replay_manager: ReplayManager,
        trading_manager: TradingManager,
        drawing_repo: DrawingRepository | None = None,
        indicator_repo: IndicatorRepository | None = None,
        alert_repo: AlertRepository | None = None,
        journal_repo: JournalRepository | None = None,
        chart_template_repo: ChartTemplateRepository | None = None,
        autosave_interval_seconds: float = 15.0,
        on_session_state: SessionStateNotifyCallback | None = None,
        on_end_of_range: SessionEndOfRangeCallback | None = None,
        on_session_finished: SessionFinishedCallback | None = None,
    ) -> None:
        self._repo = repo
        self._provider = provider
        self._catalog = catalog
        self._settings_repo = settings_repo
        self._registry = registry
        self._candle_service = candle_service
        self._replay_manager = replay_manager
        self._trading_manager = trading_manager
        self._drawing_repo = drawing_repo
        self._indicator_repo = indicator_repo
        self._alert_repo = alert_repo
        self._journal_repo = journal_repo
        self._chart_template_repo = chart_template_repo
        self._analytics_service: AnalyticsService | None = None
        self._journal_last_pos_ids: frozenset[str] | None = None
        self._autosave_interval_seconds = max(0.01, float(autosave_interval_seconds))
        self._on_session_state = on_session_state
        self._on_end_of_range = on_end_of_range
        self._on_session_finished = on_session_finished

        self._active_session_id: str | None = None
        self._active_replay_id: str | None = None
        self._active_runtime_id: str | None = None
        self._active_symbol: str | None = None
        self._active_read_only: bool = False
        self._active_range_start_utc: datetime | None = None
        self._active_range_end_utc: datetime | None = None
        self._active_chart_state: dict[str, Any] = {}
        self._last_saved_at_utc: datetime | None = None
        self._last_state_version: int = 0

        self._dirty: bool = False
        self._autosave_task: asyncio.Task[None] | None = None
        self._save_lock = asyncio.Lock()
        self._lifecycle_lock = asyncio.Lock()
        self._autosave_write_count: int = 0
        self._end_of_range_notified_for_seq: int | None = None
        self._prev_replay_status: ReplayStatus | None = None

    def set_callbacks(
        self,
        *,
        on_session_state: SessionStateNotifyCallback | None = None,
        on_end_of_range: SessionEndOfRangeCallback | None = None,
        on_session_finished: SessionFinishedCallback | None = None,
    ) -> None:
        """Bind WebSocket/notifier callbacks after FastAPI setup."""
        self._on_session_state = on_session_state
        self._on_end_of_range = on_end_of_range
        self._on_session_finished = on_session_finished

    def bind_analytics_service(self, analytics_service: AnalyticsService) -> None:
        """Bind AnalyticsService for instant cache invalidation on trade/rewind changes."""
        self._analytics_service = analytics_service

    def get_optional_active_runtime(self, session_id: str) -> TradingRuntime | None:
        """Return live `TradingRuntime` when `session_id` is currently active in memory."""
        if self._active_session_id != session_id or self._active_replay_id is None:
            return None
        return self._trading_manager.get_optional_runtime(self._active_replay_id)

    def get_optional_active_replay(self, session_id: str) -> ReplayEngine | None:
        """Return live `ReplayEngine` when `session_id` is currently active in memory."""
        if self._active_session_id != session_id or self._active_replay_id is None:
            return None
        try:
            return self._replay_manager.get_session(self._active_replay_id)
        except NotFoundError:
            return None

    def sync_active_journal_and_analytics(self, *, force: bool = False) -> None:
        """Public hook syncing journal visibility & analytics cache for active session."""
        self._sync_journal_and_analytics_for_active(force=force)

    def _sync_journal_and_analytics_for_active(self, *, force: bool = False) -> None:
        sid = self._active_session_id
        rid = self._active_replay_id
        if sid is None or rid is None:
            return
        if self._journal_repo is not None and not self._active_read_only:
            rt = self._trading_manager.get_optional_runtime(rid)
            if rt is not None:
                pos_ids = frozenset(
                    [p.id for p in rt.engine.get_open_positions()]
                    + [p.id for p in rt.engine.get_closed_positions()]
                )
                if force or pos_ids != self._journal_last_pos_ids:
                    self._journal_repo.sync_active_positions(sid, set(pos_ids))
                    self._journal_last_pos_ids = pos_ids
                    if self._analytics_service is not None:
                        self._analytics_service.invalidate_session(sid)
                    return
        if force and self._analytics_service is not None:
            self._analytics_service.invalidate_session(sid)

    # ------------------------------------------------------------------
    # Properties & Consistency Guards
    # ------------------------------------------------------------------
    @property
    def active_session_id(self) -> str | None:
        """Currently opened session ID, or None when in Explorer mode."""
        return self._active_session_id

    @property
    def active_symbol(self) -> str | None:
        """Symbol owned by currently opened session, or None."""
        return self._active_symbol

    @property
    def active_replay_id(self) -> str | None:
        """Replay ID owned by currently opened session, or None."""
        return self._active_replay_id

    @property
    def active_runtime_id(self) -> str | None:
        """TradingRuntime ID owned by currently opened session, or None."""
        return self._active_runtime_id

    @property
    def active_read_only(self) -> bool:
        """True if currently opened session is an ended read-only session."""
        return self._active_read_only

    @property
    def last_saved_at_utc(self) -> datetime | None:
        """Timestamp of latest persisted state snapshot for the open session."""
        return self._last_saved_at_utc

    @property
    def last_state_version(self) -> int:
        """Monotonic state version persisted for current open session."""
        return self._last_state_version

    @property
    def autosave_write_count(self) -> int:
        """Diagnostic counter of completed session state saves."""
        return self._autosave_write_count

    def active_chart_state(self) -> dict[str, Any]:
        """Return shallow copy of current chart state snapshot."""
        return dict(self._active_chart_state)

    def ensure_replay_allowed(self, replay_id: str | None) -> str | None:
        """Enforce single active session isolation across replay/trading routes."""
        if self._active_session_id is None:
            return replay_id
        if replay_id is None:
            return self._active_replay_id
        if replay_id != self._active_replay_id:
            raise ConflictError(
                f"Stale or mismatched replay_id {replay_id!r} while session "
                f"{self._active_session_id!r} is open.",
                api_code="STALE_SESSION_REPLAY_ID",
                details={
                    "requested_replay_id": replay_id,
                    "active_replay_id": self._active_replay_id,
                    "active_session_id": self._active_session_id,
                },
            )
        return self._active_replay_id

    def ensure_explorer_replay_start_allowed(self) -> None:
        """Prevent starting standalone Explorer replay while a formal session is open."""
        if self._active_session_id is not None:
            raise ConflictError(
                "Close the active trading session before starting standalone Explorer replay.",
                api_code="SESSION_ACTIVE",
                details={"active_session_id": self._active_session_id},
            )

    def get_active_chart_bounds(
        self, *, symbol: str, replay_id: str | None
    ) -> tuple[datetime | None, datetime | None]:
        """Return `(min_utc, as_of_utc)` bounds enforced on `/chart/*` for a session `replay_id`."""
        if self._active_session_id is None or replay_id is None:
            return (None, None)
        norm_sym = symbol.strip().upper()
        self.ensure_replay_allowed(replay_id)
        if self._active_symbol != norm_sym:
            return (None, None)
        eng = (
            self._replay_manager.get_session(self._active_replay_id)
            if self._active_replay_id
            else None
        )
        if eng is None:
            return (self._active_range_start_utc, self._active_range_end_utc)
        snap = eng.snapshot()
        return (self._active_range_start_utc, snap.replay_time_utc)

    # ------------------------------------------------------------------
    # CRUD, Listing, Stats & Pre-Create Helpers
    # ------------------------------------------------------------------
    def _build_session_account_config(self, record: SessionRecord) -> AccountConfig:
        acc = record.account_config
        cost = record.cost_config
        risk_raw = record.risk_config or None
        chal_raw = record.challenge_config or None
        req = TradingAttachRequest(
            replay_id="session_build",
            starting_balance=acc.get("starting_balance", "10000.00"),
            currency=acc.get("currency", "USD"),
            leverage=int(acc.get("leverage", 100)),
            mode=AccountMode(acc.get("mode", AccountMode.HEDGING.value)),
            intrabar_policy=IntrabarPolicy(
                acc.get("intrabar_policy", IntrabarPolicy.PESSIMISTIC.value)
            ),
            margin_price_basis=MarginPriceBasis(
                acc.get("margin_price_basis", MarginPriceBasis.OPEN_PRICE.value)
            ),
            conversion_rates=dict(record.conversion_rates),
            spread=(
                SpreadConfigInput.model_validate(cost["spread"])
                if cost.get("spread")
                else None
            ),
            commission=(
                CommissionConfigInput.model_validate(cost["commission"])
                if cost.get("commission")
                else None
            ),
            slippage=(
                SlippageConfigInput.model_validate(cost["slippage"])
                if cost.get("slippage")
                else None
            ),
            swap=SwapConfigInput.model_validate(cost["swap"]) if cost.get("swap") else None,
            margin_call=(
                MarginCallConfigInput.model_validate(cost["margin_call"])
                if cost.get("margin_call")
                else None
            ),
            stop_out=(
                StopOutConfigInput.model_validate(cost["stop_out"])
                if cost.get("stop_out")
                else None
            ),
            risk=RiskConfigInput.model_validate(risk_raw) if risk_raw else None,
            challenge=(
                ChallengeConfigInput.model_validate(chal_raw) if chal_raw else None
            ),
            daily_anchor=self._settings_repo.get_daily_candle_anchor(),
            label=record.name,
        )
        return build_account_config_from_attach(req)

    async def check_range_and_quote(
        self,
        *,
        symbol: str,
        date_range_start_utc: datetime,
        date_range_end_utc: datetime,
        replay_start_utc: datetime | None,
        currency: str,
        leverage: int,
        conversion_rates: dict[str, Any],
    ) -> tuple[
        str,
        datetime | None,
        datetime | None,
        bool,
        list[SessionValidationWarningSchema],
        SessionQuotePreview | None,
    ]:
        """Inspect coverage gaps/warnings + compute 1-lot quote margin & pip value estimate."""
        norm_sym = symbol.strip().upper()
        inst = self._registry.get(norm_sym)
        if inst is None:
            raise NotFoundError(f"Instrument {norm_sym!r} not found.")
        start_norm = ensure_utc(date_range_start_utc, assume_utc_if_naive=False)
        end_norm = ensure_utc(date_range_end_utc, assume_utc_if_naive=False)
        rep_start = (
            ensure_utc(replay_start_utc, assume_utc_if_naive=False)
            if replay_start_utc is not None
            else start_norm
        )
        lib_rng = await self._candle_service.get_range(inst.symbol)
        bounded_rng = (
            await self._candle_service.get_range(
                inst.symbol,
                min_utc=start_norm,
                as_of_utc=end_norm + timedelta(minutes=1),
            )
            if start_norm < end_norm
            else lib_rng
        )
        has_bars = bool(
            bounded_rng.first_bar_utc is not None
            and bounded_rng.last_bar_utc is not None
            and start_norm < end_norm
        )
        raw_warnings = (
            await inspect_range_warnings(
                provider=self._provider,
                catalog=self._catalog,
                symbol=inst.symbol,
                start_utc=start_norm,
                end_utc=end_norm,
            )
            if has_bars
            else []
        )
        warnings = [
            SessionValidationWarningSchema(code=w.code, message=w.message, details=w.details)
            for w in raw_warnings
        ]

        quote_preview: SessionQuotePreview | None = None
        if has_bars and 1 <= leverage <= 5000:
            probe_end = min(end_norm, rep_start + timedelta(days=7))
            probe_bars = await self._provider.get_history(
                inst.symbol, rep_start, probe_end, resolution=Timeframe.M1
            )
            if not probe_bars:
                probe_bars = await self._provider.get_history(
                    inst.symbol,
                    start_norm,
                    min(end_norm, start_norm + timedelta(days=30)),
                    resolution=Timeframe.M1,
                )
            if probe_bars:
                px = Decimal(str(probe_bars[0].close))
                clean_curr = currency.strip().upper() or "USD"
                rates_dec = {
                    str(k): coerce_decimal(v, field_name=f"conversion_rates[{k}]")
                    for k, v in conversion_rates.items()
                    if str(k).strip()
                }
                fx = FixedRateProvider(rates_dec)
                try:
                    rate_used = (
                        Decimal("1")
                        if inst.quote_currency.upper() == clean_curr
                        else fx.get_rate(inst.quote_currency, clean_curr)
                    )
                    spec = InstrumentSpec.from_instrument(inst)
                    margin_model = StandardMarginModel()
                    margin_1lot = margin_model.required_margin_account(
                        spec=spec,
                        side=OrderSide.BUY,
                        volume=Decimal("1.00"),
                        price=px,
                        leverage=leverage,
                        account_currency=clean_curr,
                        converter=fx,
                    )
                    pip_1lot = compute_pip_value_account(
                        spec=spec,
                        volume=Decimal("1.00"),
                        account_currency=clean_curr,
                        converter=fx,
                        money_quant=Decimal("0.01"),
                    )
                    quote_preview = SessionQuotePreview(
                        symbol=inst.symbol,
                        entry_price=str(px),
                        margin_1_lot=_decimal_to_str2(margin_1lot),
                        pip_value_1_lot=_decimal_to_str2(pip_1lot),
                        currency=clean_curr,
                        leverage=leverage,
                        conversion_rate_used=str(rate_used),
                    )
                except Exception:
                    quote_preview = None

        return (
            inst.symbol,
            lib_rng.first_bar_utc,
            lib_rng.last_bar_utc,
            has_bars,
            warnings,
            quote_preview,
        )

    async def create_session(
        self,
        payload: SessionCreateRequest,
        *,
        chart_appearance_override: dict[str, Any] | None = None,
    ) -> tuple[SessionRecord, list[SessionValidationWarningSchema]]:
        """Validate all inputs cleanly and persist a new draft backtest session."""
        validated = await validate_session_create(
            registry=self._registry,
            catalog=self._catalog,
            provider=self._provider,
            candle_service=self._candle_service,
            name=payload.name,
            strategy_name=payload.strategy_name,
            notes=payload.notes,
            tags=payload.tags,
            symbol=payload.symbol,
            date_range_start_utc=payload.date_range_start_utc,
            date_range_end_utc=payload.date_range_end_utc,
            replay_start_utc=payload.replay_start_utc,
            timeframe=payload.timeframe,
            starting_balance=payload.starting_balance,
            currency=payload.currency,
            leverage=payload.leverage,
            mode=payload.mode,
            intrabar_policy=payload.intrabar_policy,
            margin_price_basis=payload.margin_price_basis,
            conversion_rates=payload.conversion_rates,
            spread=payload.spread,
            commission=payload.commission,
            slippage=payload.slippage,
            swap=payload.swap,
            margin_call=payload.margin_call,
            stop_out=payload.stop_out,
            risk=payload.risk,
            challenge=payload.challenge,
            wipeout_floor=payload.wipeout_floor,
        )
        chart_appearance: dict[str, Any] = {}
        if chart_appearance_override is not None:
            chart_appearance = _extract_chart_appearance(chart_appearance_override)
        elif self._chart_template_repo is not None:
            default_tpl = self._chart_template_repo.get_default_template()
            if default_tpl is not None:
                chart_appearance = {
                    "chart_template_id": default_tpl.id,
                    "chart_template_name": default_tpl.name,
                    "scale_mode": default_tpl.config.scale_mode,
                    "auto_scale": default_tpl.config.auto_scale,
                    "invert_scale": default_tpl.config.invert_scale,
                    "colors": default_tpl.config.colors.model_dump(mode="json"),
                    "legend": default_tpl.config.legend.model_dump(mode="json"),
                }

        now = datetime.now(tz=UTC)
        session_id = f"ses_{uuid.uuid4().hex[:16]}"
        record = SessionRecord(
            id=session_id,
            name=validated.name,
            strategy_name=validated.strategy_name,
            notes=validated.notes,
            tags=validated.tags,
            symbol=validated.symbol,
            timeframe_last_used=validated.timeframe,
            date_range_start_utc=validated.date_range_start_utc,
            date_range_end_utc=validated.date_range_end_utc,
            replay_start_utc=validated.replay_start_utc,
            status=SessionStatus.DRAFT,
            created_at_utc=now,
            updated_at_utc=now,
            account_config=validated.account_config_dict,
            cost_config=validated.cost_config_dict,
            risk_config=validated.risk_config_dict,
            challenge_config=validated.challenge_config_dict,
            conversion_rates=validated.conversion_rates_str,
            chart_appearance=chart_appearance,
            schema_version=1,
            data_version=validated.data_version,
            summary=SessionSummary(
                final_balance=str(validated.account_config.starting_balance.quantize(Decimal("0.01"))),
                final_equity=str(validated.account_config.starting_balance.quantize(Decimal("0.01"))),
                cursor_utc=validated.replay_start_utc,
            ),
        )
        created = self._repo.create_session(record)
        warnings = [
            SessionValidationWarningSchema(code=w.code, message=w.message, details=w.details)
            for w in validated.warnings
        ]
        return created, warnings

    def list_sessions(
        self,
        *,
        status: SessionStatus | None = None,
        strategy: str | None = None,
        symbol: str | None = None,
        search: str | None = None,
        include_archived: bool = False,
        sort_by: SessionSortField = SessionSortField.LAST_OPENED,
        sort_desc: bool = True,
        limit: int = 50,
        offset: int = 0,
    ) -> tuple[list[SessionRecord], int, SessionDashboardStats]:
        """List filtered sessions alongside aggregate Dashboard statistics."""
        items, total, all_non_archived = self._repo.list_sessions(
            status=status,
            strategy=strategy,
            symbol=symbol,
            search=search,
            include_archived=include_archived,
            sort_by=sort_by,
            sort_desc=sort_desc,
            limit=limit,
            offset=offset,
        )
        total_pnl = Decimal("0.00")
        by_strategy: dict[str, Decimal] = {}
        active_cnt = paused_cnt = draft_cnt = ended_cnt = 0
        for rec in all_non_archived:
            if rec.status == SessionStatus.ACTIVE:
                active_cnt += 1
            elif rec.status == SessionStatus.PAUSED:
                paused_cnt += 1
            elif rec.status == SessionStatus.DRAFT:
                draft_cnt += 1
            elif rec.status == SessionStatus.ENDED:
                ended_cnt += 1
            net_d = Decimal(rec.summary.net_pnl)
            total_pnl += net_d
            by_strategy[rec.strategy_name] = (
                by_strategy.get(rec.strategy_name, Decimal("0.00")) + net_d
            )
        best_strat: str | None = None
        best_pnl: Decimal | None = None
        for strat, pnl_sum in sorted(by_strategy.items()):
            if best_pnl is None or pnl_sum > best_pnl:
                best_pnl = pnl_sum
                best_strat = strat
        stats = SessionDashboardStats(
            total_sessions=len(all_non_archived),
            active_sessions=active_cnt,
            paused_sessions=paused_cnt,
            draft_sessions=draft_cnt,
            ended_sessions=ended_cnt,
            total_net_pnl=_decimal_to_str2(total_pnl),
            best_strategy=best_strat,
            best_strategy_net_pnl=_decimal_to_str2(best_pnl) if best_pnl is not None else None,
            strategies=self._repo.list_distinct_strategies(),
        )
        return items, total, stats

    def get_session_detail(
        self, session_id: str
    ) -> tuple[SessionRecord, list[SessionTradeRecord], list[SessionEquityPoint], int, bool]:
        """Fetch session record, persisted closed trades, equity points & staleness."""
        rec = self._repo.get_session_or_raise(session_id)
        trades = self._repo.list_trades(session_id)
        equity = self._repo.list_equity_points(session_id)
        cur_ver = self._catalog.get_symbol_data_version(rec.symbol)
        return rec, trades, equity, cur_ver, (cur_ver != rec.data_version)

    def update_session_metadata(
        self,
        session_id: str,
        *,
        name: str | None = None,
        strategy_name: str | None = None,
        notes: str | None = None,
        tags: list[str] | None = None,
    ) -> SessionRecord:
        """Update editable session metadata (never altering account/cost settings)."""
        if strategy_name is not None and not strategy_name.strip():
            raise ConflictError("Strategy name cannot be empty.")
        if name is not None and not name.strip():
            raise ConflictError("Session name cannot be empty.")
        return self._repo.update_metadata(
            session_id,
            name=name,
            strategy_name=strategy_name,
            notes=notes,
            tags=tags,
        )

    # ------------------------------------------------------------------
    # Open, Restore, Save, Pause, Close, End, Duplicate, Archive, Delete
    # ------------------------------------------------------------------
    async def open_session(
        self, session_id: str
    ) -> tuple[
        SessionRecord,
        bool,
        list[SessionValidationWarningSchema],
        ReplayEngine,
        TradingRuntime,
        dict[str, Any],
    ]:
        """Open/resume/inspect a session cleanly (only one session open at a time)."""
        async with self._lifecycle_lock:
            rec = self._repo.get_session_or_raise(session_id)

            # Check symbol data existence BEFORE touching or destroying session
            has_data = self._catalog.has_data_for_symbol(rec.symbol)
            coverage = await self._provider.get_resolution_coverage(rec.symbol) if has_data else []
            active_cov = [s for s in coverage if s.is_active and s.row_count > 0]
            if not has_data or not active_cov:
                raise ConflictError(
                    f"Market data for {rec.symbol} is missing or deleted; session "
                    f"{rec.name!r} was preserved safely without modification.",
                    api_code="SESSION_DATA_MISSING",
                    details={"session_id": session_id, "symbol": rec.symbol},
                )

            # If another session is open, save and close it cleanly first
            if self._active_session_id is not None and self._active_session_id != session_id:
                await self._close_active_unlocked()

            # Ensure no standalone Explorer replay stays running
            for existing_state in list(self._replay_manager.list_sessions()):
                if existing_state.replay_id != self._active_replay_id:
                    await self._replay_manager.stop_session(existing_state.replay_id)

            warnings: list[SessionValidationWarningSchema] = []
            cur_data_ver = self._catalog.get_symbol_data_version(rec.symbol)
            if cur_data_ver != rec.data_version:
                warnings.append(
                    SessionValidationWarningSchema(
                        code="DATA_VERSION_CHANGED",
                        message=(
                            f"Market data for {rec.symbol} changed since session creation "
                            f"(v{rec.data_version} -> v{cur_data_ver}); continuing on current data."
                        ),
                        details={
                            "created_data_version": rec.data_version,
                            "current_data_version": cur_data_ver,
                        },
                    )
                )

            # Already open in memory -> return active handles
            if (
                self._active_session_id == session_id
                and self._active_replay_id is not None
                and self._active_replay_id
                in {s.replay_id for s in self._replay_manager.list_sessions()}
            ):
                eng = self._replay_manager.get_session(self._active_replay_id)
                rt = self._trading_manager.get_runtime(self._active_replay_id)
                return (
                    rec,
                    self._active_read_only,
                    warnings,
                    eng,
                    rt,
                    dict(self._active_chart_state),
                )

            inst = self._registry.get(rec.symbol)
            if inst is None:
                raise NotFoundError(f"Instrument {rec.symbol!r} not found.")

            is_read_only = rec.status == SessionStatus.ENDED
            anchor = await asyncio.to_thread(self._settings_repo.get_daily_candle_anchor)
            bundle = await asyncio.to_thread(self._repo.load_state, session_id)
            if bundle is not None and bundle.recovered_from_backup:
                warnings.append(
                    SessionValidationWarningSchema(
                        code="STATE_RECOVERED_FROM_BACKUP",
                        message="Primary saved state failed checksum; restored verified backup.",
                        details={"state_version": bundle.state_version},
                    )
                )

            version_getter = lambda: self._catalog.get_symbol_data_version(rec.symbol)  # noqa: E731
            if bundle is not None:
                eng = await ReplayEngine.from_dict(
                    bundle.replay_state,
                    self._provider,
                    anchor=anchor,
                    instrument=inst,
                    data_version_getter=version_getter,
                    session_read_only=is_read_only,
                    min_time_override=rec.date_range_start_utc,
                    max_time_override=rec.date_range_end_utc,
                )
                await self._replay_manager.attach_session_engine(
                    eng, persist_explorer_position=False
                )
                rt = self._trading_manager.attach_restored(
                    replay_id=eng.snapshot().replay_id,
                    runtime_payload=bundle.runtime_state,
                    read_only=is_read_only,
                )
                chart_state = build_session_chart_state(
                    symbol=rec.symbol,
                    timeframe=eng.snapshot().viewed_timeframe.value,
                    anchor=anchor.model_dump(mode="json"),
                    existing=bundle.chart_state,
                    appearance_defaults=rec.chart_appearance,
                )
                self._last_saved_at_utc = bundle.saved_at_utc
                self._last_state_version = bundle.state_version
            else:
                eng = await ReplayEngine.create(
                    self._provider,
                    rec.symbol,
                    start_utc=rec.replay_start_utc,
                    viewed_timeframe=rec.timeframe_last_used,
                    anchor=anchor,
                    data_version=rec.data_version,
                    instrument=inst,
                    data_version_getter=version_getter,
                    min_time_utc=rec.date_range_start_utc,
                    max_time_utc=rec.date_range_end_utc,
                    bounded_range=True,
                    session_read_only=is_read_only,
                )
                await self._replay_manager.attach_session_engine(
                    eng, persist_explorer_position=False
                )
                acc_cfg = self._build_session_account_config(rec)
                rt = await self._trading_manager.attach(
                    replay_id=eng.snapshot().replay_id,
                    account_config=acc_cfg,
                )
                if is_read_only:
                    rt.set_read_only(True)
                    eng.set_runtime_hook(None)
                chart_state = build_session_chart_state(
                    symbol=rec.symbol,
                    timeframe=eng.snapshot().viewed_timeframe.value,
                    anchor=anchor.model_dump(mode="json"),
                    appearance_defaults=rec.chart_appearance,
                )
                self._last_saved_at_utc = None
                self._last_state_version = 0

            self._active_session_id = session_id
            self._active_replay_id = eng.snapshot().replay_id
            self._active_runtime_id = rt.runtime_id
            self._active_symbol = rec.symbol
            self._active_read_only = is_read_only
            self._active_range_start_utc = rec.date_range_start_utc
            self._active_range_end_utc = rec.date_range_end_utc
            self._active_chart_state = chart_state
            self._end_of_range_notified_for_seq = None
            self._prev_replay_status = eng.snapshot().status
            self._dirty = False
            self._journal_last_pos_ids = None
            self._sync_journal_and_analytics_for_active(force=True)

            if not is_read_only:
                updated = self._repo.update_lifecycle(
                    session_id,
                    status=SessionStatus.ACTIVE,
                    last_opened_at_utc=True,
                )
                # Persist initial state immediately for first-time Draft -> Active opens
                if bundle is None:
                    updated, saved_at, ver, _ = await self._persist_active_snapshot_unlocked(
                        status_override=SessionStatus.ACTIVE
                    )
                    self._last_saved_at_utc = saved_at
                    self._last_state_version = ver
            else:
                updated = self._repo.update_lifecycle(
                    session_id,
                    status=SessionStatus.ENDED,
                    last_opened_at_utc=True,
                )

        if self._on_session_state is not None:
            await _maybe_await(
                self._on_session_state(
                    updated, is_read_only, self._last_saved_at_utc, self._last_state_version
                )
            )
        return updated, is_read_only, warnings, eng, rt, dict(self._active_chart_state)

    async def _capture_snapshot_dicts_unlocked(
        self,
        *,
        closed_at_end_count: int = 0,
    ) -> tuple[
        str,
        SessionRecord,
        dict[str, Any],
        dict[str, Any],
        dict[str, Any],
        SessionSummary,
        list[SessionTradeRecord],
        list[SessionEquityPoint],
    ] | None:
        if self._active_session_id is None or self._active_replay_id is None:
            return None
        sid = self._active_session_id
        rec = self._repo.get_session_or_raise(sid)
        eng = self._replay_manager.get_session(self._active_replay_id)
        rt = self._trading_manager.get_runtime(self._active_replay_id)
        async with eng.exclusive_lock:
            r_dict = eng.to_dict()
            rt_dict = rt.to_dict()
            anchor = self._settings_repo.get_daily_candle_anchor()
            chart_dict = build_session_chart_state(
                symbol=rec.symbol,
                timeframe=eng.snapshot().viewed_timeframe.value,
                anchor=anchor.model_dump(mode="json"),
                existing=self._active_chart_state,
            )
            self._active_chart_state = chart_dict
            summary, trades, equity = compute_session_summary(
                session_id=sid,
                runtime=rt,
                date_range_start_utc=rec.date_range_start_utc,
                date_range_end_utc=rec.date_range_end_utc,
                closed_at_end_count=closed_at_end_count,
            )
        return sid, rec, r_dict, rt_dict, chart_dict, summary, trades, equity

    async def _persist_active_snapshot_unlocked(
        self,
        *,
        status_override: SessionStatus | None = None,
        end_reason_override: SessionEndReason | None = None,
        ended_at_utc: bool = False,
        closed_at_end_count: int = 0,
    ) -> tuple[SessionRecord, datetime, int, str]:
        async with self._save_lock:
            captured = await self._capture_snapshot_dicts_unlocked(
                closed_at_end_count=closed_at_end_count
            )
            if captured is None:
                raise NotFoundError("No active session is currently open.")
            sid, _, r_dict, rt_dict, chart_dict, summary, trades, equity = captured
            tf_str = str(chart_dict.get("timeframe", "1H"))
            bundle = await asyncio.to_thread(
                self._repo.save_state,
                session_id=sid,
                replay_state=r_dict,
                runtime_state=rt_dict,
                chart_state=chart_dict,
                summary=summary,
                trades=trades,
                equity_points=equity,
                timeframe_last_used=Timeframe(tf_str),
                status_override=status_override,
                end_reason_override=end_reason_override,
                ended_at_utc=ended_at_utc,
            )
            self._dirty = False
            self._autosave_write_count += 1
            self._last_saved_at_utc = bundle.saved_at_utc
            self._last_state_version = bundle.state_version
            updated = self._repo.get_session_or_raise(sid)
            return updated, bundle.saved_at_utc, bundle.state_version, bundle.storage_mode

    async def save_session(self, session_id: str) -> tuple[SessionRecord, datetime, int, str]:
        """Explicitly save currently active session (blocks ended read-only with 409)."""
        rec = self._repo.get_session_or_raise(session_id)
        if rec.status == SessionStatus.ENDED:
            raise SessionReadOnlyError(session_id=session_id)
        if self._active_session_id != session_id:
            raise ConflictError(
                f"Session {session_id!r} is not currently open.",
                details={"session_id": session_id, "active_session_id": self._active_session_id},
            )
        self._cancel_autosave_timer()
        res = await self._persist_active_snapshot_unlocked()
        updated, saved_at, ver, _ = res
        if self._on_session_state is not None:
            await _maybe_await(self._on_session_state(updated, False, saved_at, ver))
        return res

    async def pause_session(self, session_id: str) -> SessionRecord:
        """Pause playback (if playing) and save snapshot cleanly."""
        rec = self._repo.get_session_or_raise(session_id)
        if rec.status == SessionStatus.ENDED:
            raise SessionReadOnlyError(session_id=session_id)
        if self._active_session_id != session_id or self._active_replay_id is None:
            return self._repo.update_lifecycle(session_id, status=SessionStatus.PAUSED)
        eng = self._replay_manager.get_session(self._active_replay_id)
        if eng.snapshot().status == ReplayStatus.PLAYING:
            await eng.pause()
        self._cancel_autosave_timer()
        updated, saved_at, ver, _ = await self._persist_active_snapshot_unlocked(
            status_override=SessionStatus.PAUSED
        )
        if self._on_session_state is not None:
            await _maybe_await(self._on_session_state(updated, False, saved_at, ver))
        return updated

    async def update_chart_state(
        self,
        session_id: str,
        *,
        timeframe: Timeframe | None = None,
        scale_mode: str | None = None,
        auto_scale: bool | None = None,
        invert_scale: bool | None = None,
        visible_from_sec: int | None = None,
        visible_to_sec: int | None = None,
        ticket_prefs: dict[str, Any] | None = None,
        colors: dict[str, Any] | None = None,
        legend: dict[str, Any] | None = None,
        chart_template_id: str | None = None,
        chart_template_name: str | None = None,
        clear_chart_template: bool | None = None,
    ) -> dict[str, Any]:
        """Update and trigger autosave for chart state on the currently open session."""
        rec = self._repo.get_session_or_raise(session_id)
        if rec.status == SessionStatus.ENDED:
            raise SessionReadOnlyError(session_id=session_id)
        if self._active_session_id != session_id:
            raise ConflictError(f"Session {session_id!r} is not open.")
        state = dict(self._active_chart_state)
        if timeframe is not None:
            state["timeframe"] = timeframe.value
        if scale_mode is not None:
            state["scale_mode"] = scale_mode
        if auto_scale is not None:
            state["auto_scale"] = auto_scale
        if invert_scale is not None:
            state["invert_scale"] = invert_scale
        if visible_from_sec is not None:
            state["visible_from_sec"] = visible_from_sec
        if visible_to_sec is not None:
            state["visible_to_sec"] = visible_to_sec
        if ticket_prefs is not None:
            merged_ticket = dict(state.get("ticket_prefs") or {})
            merged_ticket.update(ticket_prefs)
            state["ticket_prefs"] = merged_ticket
        if colors is not None:
            state["colors"] = dict(colors)
        if legend is not None:
            state["legend"] = dict(legend)
        if clear_chart_template:
            state.pop("chart_template_id", None)
            state.pop("chart_template_name", None)
        else:
            if chart_template_id is not None:
                state["chart_template_id"] = chart_template_id
            if chart_template_name is not None:
                state["chart_template_name"] = chart_template_name
        self._active_chart_state = state
        self._repo.update_chart_appearance(session_id, _extract_chart_appearance(state))
        self._schedule_debounced_autosave()
        return dict(self._active_chart_state)

    async def apply_chart_appearance(
        self, session_id: str, appearance: dict[str, Any]
    ) -> None:
        """Apply Chart Template appearance properties to an active or saved writable session."""
        rec = self._repo.get_session_or_raise(session_id)
        if rec.status == SessionStatus.ENDED:
            raise SessionReadOnlyError(session_id=session_id)
        clean = _extract_chart_appearance(appearance)
        self._repo.update_chart_appearance(session_id, clean)
        if self._active_session_id == session_id:
            state = dict(self._active_chart_state)
            state.update(clean)
            self._active_chart_state = state
            self._schedule_debounced_autosave()
        else:
            bundle = await asyncio.to_thread(self._repo.load_state, session_id)
            if bundle is not None:
                merged_chart = dict(bundle.chart_state)
                merged_chart.update(clean)
                trades = self._repo.list_trades(session_id)
                equity = self._repo.list_equity_points(session_id)
                await asyncio.to_thread(
                    self._repo.save_state,
                    session_id=session_id,
                    replay_state=bundle.replay_state,
                    runtime_state=bundle.runtime_state,
                    chart_state=merged_chart,
                    summary=rec.summary,
                    trades=trades,
                    equity_points=equity,
                )

    async def end_session(
        self,
        session_id: str,
        *,
        close_open_positions: bool = True,
        cancel_pending_orders: bool = True,
        end_reason: SessionEndReason | None = None,
    ) -> tuple[SessionRecord, SessionSummary, list[SessionTradeRecord], list[SessionEquityPoint]]:
        """Finalize session, compute final stats, persist state, and freeze into read-only."""
        async with self._lifecycle_lock:
            rec = self._repo.get_session_or_raise(session_id)
            if rec.status == SessionStatus.ENDED:
                raise SessionReadOnlyError(session_id=session_id)

            if self._active_session_id != session_id:
                await self._close_active_unlocked()
                await self._open_for_internal_finish_unlocked(session_id)

            assert self._active_replay_id is not None
            rt = self._trading_manager.get_runtime(self._active_replay_id)
            eng = self._replay_manager.get_session(self._active_replay_id)
            open_before = len(rt.engine.get_open_positions()) if close_open_positions else 0

            self._cancel_autosave_timer()
            await rt.finish_session(
                close_open_positions=close_open_positions,
                cancel_pending_orders=cancel_pending_orders,
            )

            resolved_reason = end_reason or self._infer_end_reason(eng.snapshot(), rt, rec)
            updated, saved_at, ver, _ = await self._persist_active_snapshot_unlocked(
                status_override=SessionStatus.ENDED,
                end_reason_override=resolved_reason,
                ended_at_utc=True,
                closed_at_end_count=open_before,
            )
            rt.set_read_only(True)
            eng.set_session_read_only(True)
            eng.set_runtime_hook(None)
            self._active_read_only = True
            if self._journal_repo is not None:
                self._journal_repo.purge_hidden_entries(session_id)
            if self._analytics_service is not None:
                self._analytics_service.invalidate_session(session_id)
            trades = self._repo.list_trades(session_id)
            equity = self._repo.list_equity_points(session_id)

        if self._on_session_finished is not None:
            await _maybe_await(
                self._on_session_finished(updated, resolved_reason, updated.summary)
            )
        if self._on_session_state is not None:
            await _maybe_await(self._on_session_state(updated, True, saved_at, ver))
        return updated, updated.summary, trades, equity

    async def _open_for_internal_finish_unlocked(self, session_id: str) -> None:
        rec = self._repo.get_session_or_raise(session_id)
        inst = self._registry.get(rec.symbol)
        if inst is None:
            raise NotFoundError(f"Instrument {rec.symbol!r} not found.")
        anchor = self._settings_repo.get_daily_candle_anchor()
        bundle = self._repo.load_state(session_id)
        if bundle is not None:
            eng = await ReplayEngine.from_dict(
                bundle.replay_state,
                self._provider,
                anchor=anchor,
                instrument=inst,
                min_time_override=rec.date_range_start_utc,
                max_time_override=rec.date_range_end_utc,
            )
            await self._replay_manager.attach_session_engine(eng, persist_explorer_position=False)
            rt = self._trading_manager.attach_restored(
                replay_id=eng.snapshot().replay_id,
                runtime_payload=bundle.runtime_state,
            )
            self._active_chart_state = dict(bundle.chart_state)
        else:
            eng = await ReplayEngine.create(
                self._provider,
                rec.symbol,
                start_utc=rec.replay_start_utc,
                viewed_timeframe=rec.timeframe_last_used,
                anchor=anchor,
                data_version=rec.data_version,
                instrument=inst,
                min_time_utc=rec.date_range_start_utc,
                max_time_utc=rec.date_range_end_utc,
                bounded_range=True,
            )
            await self._replay_manager.attach_session_engine(eng, persist_explorer_position=False)
            rt = await self._trading_manager.attach(
                replay_id=eng.snapshot().replay_id,
                account_config=self._build_session_account_config(rec),
            )
            self._active_chart_state = build_session_chart_state(
                symbol=rec.symbol,
                timeframe=eng.snapshot().viewed_timeframe.value,
                anchor=anchor.model_dump(mode="json"),
            )
        self._active_session_id = session_id
        self._active_replay_id = eng.snapshot().replay_id
        self._active_runtime_id = rt.runtime_id
        self._active_symbol = rec.symbol
        self._active_read_only = False
        self._active_range_start_utc = rec.date_range_start_utc
        self._active_range_end_utc = rec.date_range_end_utc

    @staticmethod
    def _infer_end_reason(
        replay_snap: ReplayState, rt: TradingRuntime, rec: SessionRecord
    ) -> SessionEndReason:
        acct = rt.engine.get_account_state()
        if acct.challenge_status == ChallengeStatus.PASSED:
            return SessionEndReason.CHALLENGE_PASSED
        if acct.challenge_status == ChallengeStatus.FAILED:
            return SessionEndReason.CHALLENGE_FAILED
        wf = rec.account_config.get("wipeout_floor")
        if wf is not None and acct.balance <= Decimal(str(wf)):
            return SessionEndReason.STOP_OUT_WIPEOUT
        if replay_snap.status == ReplayStatus.ENDED:
            return SessionEndReason.END_OF_DATA
        return SessionEndReason.MANUAL

    async def close_active_session(self) -> SessionRecord | None:
        """Save (if writable) and close currently open session cleanly."""
        async with self._lifecycle_lock:
            return await self._close_active_unlocked()

    async def _close_active_unlocked(self) -> SessionRecord | None:
        if self._active_session_id is None:
            return None
        sid = self._active_session_id
        rid = self._active_replay_id
        was_read_only = self._active_read_only
        self._cancel_autosave_timer()
        saved_rec: SessionRecord | None = None
        if rid is not None:
            if not was_read_only:
                eng = self._replay_manager.get_session(rid)
                if eng.snapshot().status == ReplayStatus.PLAYING:
                    await eng.pause()
                saved_rec, _, _, _ = await self._persist_active_snapshot_unlocked(
                    status_override=SessionStatus.PAUSED
                )
            else:
                saved_rec = self._repo.get_session(sid)
            if self._trading_manager.get_optional_runtime(rid) is not None:
                await self._trading_manager.detach(rid)
            await self._replay_manager.stop_session(rid)
        else:
            saved_rec = self._repo.get_session(sid)

        self._active_session_id = None
        self._active_replay_id = None
        self._active_runtime_id = None
        self._active_symbol = None
        self._active_read_only = False
        self._active_range_start_utc = None
        self._active_range_end_utc = None
        self._active_chart_state = {}
        self._dirty = False
        return saved_rec

    async def duplicate_session(
        self,
        source_session_id: str,
        *,
        name: str | None = None,
        strategy_name: str | None = None,
        copy_period: bool = True,
        copy_drawings: bool = True,
        copy_indicators: bool = True,
        copy_alerts: bool = True,
        copy_chart_template: bool = True,
        copy_journal: bool = False,
        copy_journal_screenshots: bool = False,
        date_range_start_utc: datetime | None = None,
        date_range_end_utc: datetime | None = None,
        replay_start_utc: datetime | None = None,
    ) -> tuple[SessionRecord, list[SessionValidationWarningSchema]]:
        """Duplicate settings/strategy into a fresh DRAFT without state or trades."""
        src = self._repo.get_session_or_raise(source_session_id)
        acc = src.account_config
        cost = src.cost_config
        new_start = (
            src.date_range_start_utc
            if (copy_period or date_range_start_utc is None)
            else date_range_start_utc
        )
        new_end = (
            src.date_range_end_utc
            if (copy_period or date_range_end_utc is None)
            else date_range_end_utc
        )
        new_rep = (
            (src.replay_start_utc if copy_period else new_start)
            if replay_start_utc is None
            else replay_start_utc
        )
        req = SessionCreateRequest(
            name=(name.strip() if name is not None and name.strip() else f"{src.name} (copy)"),
            strategy_name=(
                strategy_name.strip()
                if strategy_name is not None and strategy_name.strip()
                else src.strategy_name
            ),
            notes=src.notes,
            tags=list(src.tags),
            symbol=src.symbol,
            date_range_start_utc=new_start,
            date_range_end_utc=new_end,
            replay_start_utc=new_rep,
            timeframe=src.timeframe_last_used,
            starting_balance=acc.get("starting_balance", "10000.00"),
            currency=acc.get("currency", "USD"),
            leverage=int(acc.get("leverage", 100)),
            mode=AccountMode(acc.get("mode", AccountMode.HEDGING.value)),
            intrabar_policy=IntrabarPolicy(
                acc.get("intrabar_policy", IntrabarPolicy.PESSIMISTIC.value)
            ),
            margin_price_basis=MarginPriceBasis(
                acc.get("margin_price_basis", MarginPriceBasis.OPEN_PRICE.value)
            ),
            conversion_rates=dict(src.conversion_rates),
            spread=(
                SpreadConfigInput.model_validate(cost["spread"]) if cost.get("spread") else None
            ),
            commission=(
                CommissionConfigInput.model_validate(cost["commission"])
                if cost.get("commission")
                else None
            ),
            slippage=(
                SlippageConfigInput.model_validate(cost["slippage"])
                if cost.get("slippage")
                else None
            ),
            swap=SwapConfigInput.model_validate(cost["swap"]) if cost.get("swap") else None,
            margin_call=(
                MarginCallConfigInput.model_validate(cost["margin_call"])
                if cost.get("margin_call")
                else None
            ),
            stop_out=(
                StopOutConfigInput.model_validate(cost["stop_out"])
                if cost.get("stop_out")
                else None
            ),
            risk=RiskConfigInput.model_validate(src.risk_config) if src.risk_config else None,
            challenge=(
                ChallengeConfigInput.model_validate(src.challenge_config)
                if src.challenge_config
                else None
            ),
            wipeout_floor=acc.get("wipeout_floor"),
        )
        appearance_override: dict[str, Any] = {}
        if copy_chart_template:
            if source_session_id == self._active_session_id:
                appearance_override = _extract_chart_appearance(self._active_chart_state)
            else:
                src_bundle = await asyncio.to_thread(self._repo.load_state, source_session_id)
                merged_src = dict(src.chart_appearance)
                if src_bundle is not None:
                    merged_src.update(_extract_chart_appearance(src_bundle.chart_state))
                appearance_override = _extract_chart_appearance(merged_src)
        created, warnings = await self.create_session(
            req, chart_appearance_override=appearance_override
        )
        if copy_drawings and self._drawing_repo is not None:
            self._drawing_repo.clone_session_drawings(source_session_id, created.id)
        ind_id_map: dict[str, str] = {}
        if copy_indicators and self._indicator_repo is not None:
            ind_id_map = self._indicator_repo.clone_session_indicators_with_map(
                source_session_id, created.id
            )
        if copy_alerts and self._alert_repo is not None:
            self._alert_repo.clone_session_alerts(
                source_session_id,
                created.id,
                indicator_id_map=ind_id_map,
            )
        if (copy_journal or copy_journal_screenshots) and self._journal_repo is not None:
            self._journal_repo.clone_session_journal(
                source_session_id,
                created.id,
                copy_notes=copy_journal,
                copy_screenshots=copy_journal_screenshots,
            )
        return created, warnings

    async def archive_session(self, session_id: str) -> SessionRecord:
        """Archive a session (closing it cleanly first if active)."""
        async with self._lifecycle_lock:
            rec = self._repo.get_session_or_raise(session_id)
            if rec.status == SessionStatus.ARCHIVED:
                return rec
            if self._active_session_id == session_id:
                await self._close_active_unlocked()
                rec = self._repo.get_session_or_raise(session_id)
            pre = rec.status
            return self._repo.update_lifecycle(
                session_id,
                status=SessionStatus.ARCHIVED,
                pre_archive_status=pre,
            )

    async def unarchive_session(self, session_id: str) -> SessionRecord:
        """Restore an archived session back to its prior non-archived status."""
        rec = self._repo.get_session_or_raise(session_id)
        if rec.status != SessionStatus.ARCHIVED:
            return rec
        restored = rec.pre_archive_status or (
            SessionStatus.ENDED if rec.ended_at_utc is not None else SessionStatus.DRAFT
        )
        return self._repo.update_lifecycle(
            session_id,
            status=restored,
            clear_pre_archive=True,
        )

    async def delete_session(self, session_id: str) -> bool:
        """Delete a session permanently, detaching active replay/runtime first without saving."""
        async with self._lifecycle_lock:
            if self._active_session_id == session_id:
                self._cancel_autosave_timer()
                rid = self._active_replay_id
                if rid is not None:
                    if self._trading_manager.get_optional_runtime(rid) is not None:
                        await self._trading_manager.detach(rid)
                    await self._replay_manager.stop_session(rid)
                self._active_session_id = None
                self._active_replay_id = None
                self._active_runtime_id = None
                self._active_symbol = None
                self._active_read_only = False
                self._active_range_start_utc = None
                self._active_range_end_utc = None
                self._active_chart_state = {}
                self._dirty = False
                self._journal_last_pos_ids = None
            deleted = self._repo.delete_session(session_id)
            if self._analytics_service is not None:
                self._analytics_service.invalidate_session(session_id)
            return deleted

    # ------------------------------------------------------------------
    # Background Autosave, Tick Rules & Shutdown Hooks
    # ------------------------------------------------------------------
    def _cancel_autosave_timer(self) -> None:
        task = self._autosave_task
        self._autosave_task = None
        if task is not None and not task.done():
            task.cancel()

    def _schedule_debounced_autosave(self) -> None:
        if self._active_session_id is None or self._active_read_only:
            return
        self._dirty = True
        if self._autosave_task is not None and not self._autosave_task.done():
            return

        async def _delayed_flush() -> None:
            try:
                await asyncio.sleep(self._autosave_interval_seconds)
                if (
                    self._dirty
                    and self._active_session_id is not None
                    and not self._active_read_only
                ):
                    await self.trigger_immediate_autosave()
            except asyncio.CancelledError:
                return
            except Exception as exc:
                logger.warning("Background session autosave failed: %s", exc)
            finally:
                if self._autosave_task is asyncio.current_task():
                    self._autosave_task = None

        self._autosave_task = asyncio.create_task(_delayed_flush())

    async def trigger_immediate_autosave(self) -> None:
        """Persist current writable open session off the hot path cleanly."""
        if self._active_session_id is None or self._active_read_only:
            return
        try:
            updated, saved_at, ver, _ = await self._persist_active_snapshot_unlocked()
            if self._on_session_state is not None:
                await _maybe_await(self._on_session_state(updated, False, saved_at, ver))
        except (SessionReadOnlyError, NotFoundError):
            return

    async def handle_replay_tick(self, result: ReplayStepResult) -> None:
        """Hook called after replay.tick: debounced autosave + challenge/wipeout/end check."""
        if self._active_session_id is None or result.state.replay_id != self._active_replay_id:
            return
        if self._active_read_only:
            return
        self._prev_replay_status = result.state.status
        self._sync_journal_and_analytics_for_active(force=False)
        self._schedule_debounced_autosave()
        await self._check_auto_finish_or_end_of_range(result.state)

    async def handle_replay_state(self, state: ReplayState) -> None:
        """Hook called on replay.state changes (playing->paused flushes, step/seek debounce)."""
        if self._active_session_id is None or state.replay_id != self._active_replay_id:
            return
        if self._active_read_only:
            return
        prev = self._prev_replay_status
        self._prev_replay_status = state.status
        self._sync_journal_and_analytics_for_active(force=True)
        if prev == ReplayStatus.PLAYING and state.status == ReplayStatus.PAUSED:
            await self.trigger_immediate_autosave()
        else:
            self._schedule_debounced_autosave()
        await self._check_auto_finish_or_end_of_range(state)

    async def handle_trading_rewound(self, replay_id: str) -> None:
        """Hook called after Option A rewind completes (hide undone entries, invalidate cache)."""
        if (
            self._active_session_id is None
            or replay_id != self._active_replay_id
            or self._active_read_only
        ):
            return
        self._sync_journal_and_analytics_for_active(force=True)
        self._schedule_debounced_autosave()

    async def handle_trading_mutation(self, replay_id: str) -> None:
        """Hook called after any state-changing trading command or reset."""
        if (
            self._active_session_id is None
            or replay_id != self._active_replay_id
            or self._active_read_only
        ):
            return
        self._sync_journal_and_analytics_for_active(force=True)
        eng = self._replay_manager.get_session(replay_id)
        await self.trigger_immediate_autosave()
        await self._check_auto_finish_or_end_of_range(eng.snapshot())

    async def _check_auto_finish_or_end_of_range(self, replay_state: ReplayState) -> None:
        if self._active_session_id is None or self._active_replay_id is None:
            return
        if self._active_read_only:
            return
        rec = self._repo.get_session(self._active_session_id)
        rt = self._trading_manager.get_optional_runtime(self._active_replay_id)
        if rec is None or rt is None:
            return

        acct = rt.engine.get_account_state()
        reason: SessionEndReason | None = None
        if acct.challenge_status == ChallengeStatus.PASSED:
            reason = SessionEndReason.CHALLENGE_PASSED
        elif acct.challenge_status == ChallengeStatus.FAILED:
            reason = SessionEndReason.CHALLENGE_FAILED
        else:
            wf = rec.account_config.get("wipeout_floor")
            if wf is not None and acct.balance <= Decimal(str(wf)):
                reason = SessionEndReason.STOP_OUT_WIPEOUT

        if reason is not None:
            await self.end_session(
                rec.id,
                close_open_positions=False,
                cancel_pending_orders=True,
                end_reason=reason,
            )
            return

        if (
            replay_state.status == ReplayStatus.ENDED
            and self._end_of_range_notified_for_seq != replay_state.seq
        ):
            self._end_of_range_notified_for_seq = replay_state.seq
            await self.trigger_immediate_autosave()
            if self._on_end_of_range is not None:
                await _maybe_await(
                    self._on_end_of_range(
                        rec.id,
                        replay_state.replay_id,
                        replay_state.cursor_utc,
                        len(rt.engine.get_open_positions()),
                    )
                )

    async def shutdown(self) -> None:
        """Gracefully save & close any active session on sidecar exit (`before-quit`)."""
        await self.close_active_session()

    # ------------------------------------------------------------------
    # Templates CRUD
    # ------------------------------------------------------------------
    def list_templates(self) -> list[SessionTemplateRecord]:
        """List all saved session templates (default first)."""
        return self._repo.list_templates()

    def create_template(
        self,
        *,
        name: str,
        config: dict[str, Any],
        is_default: bool = False,
    ) -> SessionTemplateRecord:
        """Persist a new reusable session template excluding symbol/dates."""
        sanitized = _sanitize_template_config(config)
        return self._repo.create_template(
            template_id=f"tpl_{uuid.uuid4().hex[:12]}",
            name=name,
            config=sanitized,
            is_default=is_default,
        )

    def update_template(
        self,
        template_id: str,
        *,
        name: str | None = None,
        config: dict[str, Any] | None = None,
        is_default: bool | None = None,
    ) -> SessionTemplateRecord:
        """Update template metadata, settings, or default flag."""
        sanitized = _sanitize_template_config(config) if config is not None else None
        return self._repo.update_template(
            template_id,
            name=name,
            config=sanitized,
            is_default=is_default,
        )

    def delete_template(self, template_id: str) -> bool:
        """Delete a template cleanly."""
        return self._repo.delete_template(template_id)


def _sanitize_template_config(raw: dict[str, Any]) -> dict[str, Any]:
    """Strip any symbol-specific or date fields so templates stay symbol/period-agnostic."""
    blocked = {
        "name",
        "symbol",
        "date_range_start_utc",
        "date_range_end_utc",
        "replay_start_utc",
    }
    return {k: v for k, v in raw.items() if k not in blocked}


__all__ = ["SessionManager", "bar_close_utc"]
