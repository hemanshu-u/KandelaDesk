"""Analytics service orchestrating live/persisted datasets, caching, cohorts & comparisons."""

from __future__ import annotations

import hashlib
import json
from dataclasses import dataclass
from datetime import datetime
from decimal import Decimal
from typing import TYPE_CHECKING, Literal

from app.analytics.cache import AnalyticsCache
from app.analytics.calculator import compute_analytics_report
from app.analytics.metrics import HUNDRED, ZERO, q2s
from app.analytics.models import (
    AnalyticsSettingsSchema,
    CompareMetricCell,
    CompareMetricRow,
    CompareSessionCurve,
    CompareSessionsResponse,
    FastEquityPoint,
    FastOpenInterval,
    FastTrade,
    JournalCountsSummary,
    SessionAnalyticsResponse,
    StrategyAggregateRow,
    StrategyListAnalyticsResponse,
)
from app.analytics.series import build_normalized_compare_curve
from app.analytics.settings_repo import AnalyticsSettingsRepository
from app.core.errors import BadRequestError, NotFoundError
from app.core.timeframes import parse_iso_utc
from app.db.repositories import SettingsRepository
from app.engine.models import PositionStatus, coerce_decimal
from app.journal.repository import JournalRepository
from app.sessions.models import SessionRecord, SessionStatus

if TYPE_CHECKING:
    from app.sessions.manager import SessionManager
    from app.sessions.repository import SessionRepository


def _to_dec(val: object, default: Decimal = ZERO) -> Decimal:
    if val is None or val == "":
        return default
    return Decimal(str(val))


def _to_opt_dec(val: object) -> Decimal | None:
    if val is None or val == "":
        return None
    return Decimal(str(val))


def _settings_signature(display_timezone: str, settings: AnalyticsSettingsSchema) -> str:
    payload = {
        "tz": display_timezone,
        "windows": [w.model_dump(mode="json") for w in settings.session_windows],
        "rf": settings.risk_free_rate_annual,
    }
    raw = json.dumps(payload, sort_keys=True, separators=(",", ":")).encode("utf-8")
    return hashlib.sha1(raw).hexdigest()[:12]


@dataclass(slots=True)
class LoadedSessionDataset:
    """Resolved closed trades & full equity samples for one session (live or persisted)."""

    record: SessionRecord
    trades: list[FastTrade]
    equity_points: list[FastEquityPoint]
    open_intervals: list[FastOpenInterval]
    starting_balance: Decimal
    final_balance: Decimal
    final_equity: Decimal
    currency: str
    is_live: bool
    read_only: bool
    history_version: int
    cursor_utc: datetime | None
    fallback_ambiguous_fills: int
    fallback_spread_cost: Decimal
    fallback_slippage_cost: Decimal


class AnalyticsService:
    """Computes cached, Decimal-exact session, strategy, all-session & compare analytics."""

    def __init__(
        self,
        *,
        session_repo: SessionRepository,
        session_manager: SessionManager,
        journal_repo: JournalRepository,
        analytics_settings_repo: AnalyticsSettingsRepository,
        settings_repo: SettingsRepository,
    ) -> None:
        self._session_repo = session_repo
        self._session_manager = session_manager
        self._journal_repo = journal_repo
        self._analytics_settings = analytics_settings_repo
        self._settings_repo = settings_repo
        self._cache: AnalyticsCache[SessionAnalyticsResponse] = AnalyticsCache(max_entries=128)

    def invalidate_session(self, session_id: str) -> None:
        """Invalidate cached analytics for `session_id` and cohort rollups."""
        self._cache.invalidate_session(session_id)

    def invalidate_all(self) -> None:
        """Invalidate all cached analytics (e.g. timezone/session windows edited)."""
        self._cache.invalidate_all()

    def load_session_dataset(self, session_id: str) -> LoadedSessionDataset:
        """Load live rewind-adjusted data if session is open, else persisted SQLite/blob data."""
        rec = self._session_repo.get_session_or_raise(session_id)
        currency = str(rec.account_config.get("currency", "USD"))
        starting_balance = _to_dec(rec.account_config.get("starting_balance", "10000.00"))

        runtime = self._session_manager.get_optional_active_runtime(session_id)
        replay_engine = self._session_manager.get_optional_active_replay(session_id)
        if runtime is not None and replay_engine is not None:
            engine = runtime.engine
            acct = engine.get_account_state()
            r_snap = replay_engine.snapshot()
            cursor_utc = r_snap.cursor_utc

            fast_trades: list[FastTrade] = []
            for pos in engine.get_closed_positions():
                if (
                    pos.status != PositionStatus.CLOSED
                    or pos.close_time is None
                    or pos.close_price is None
                ):
                    continue
                enriched = runtime.enrich_position(pos)
                fast_trades.append(
                    FastTrade(
                        position_id=pos.id,
                        symbol=pos.symbol,
                        side=pos.side.value,
                        volume=pos.initial_volume,
                        open_time_utc=pos.open_time,
                        close_time_utc=pos.close_time,
                        open_price=pos.open_price,
                        close_price=pos.close_price,
                        gross_pnl=pos.gross_realized_pnl,
                        commission=pos.commission,
                        swap=pos.swap,
                        spread_cost=pos.closed_spread_cost,
                        slippage_cost=pos.closed_slippage_cost,
                        net_pnl=pos.net_realized_pnl,
                        close_reason=pos.close_reason.value if pos.close_reason else "manual",
                        r_multiple=_to_opt_dec(enriched.get("r_multiple")),
                        mae_money=_to_opt_dec(enriched.get("mae_money")),
                        mfe_money=_to_opt_dec(enriched.get("mfe_money")),
                        ambiguous=bool(pos.ambiguous),
                    )
                )

            fast_eq = [
                FastEquityPoint(
                    time_utc=pt.time_utc,
                    balance=pt.balance,
                    equity=pt.equity,
                )
                for pt in engine.get_equity_curve()
            ]
            if not fast_eq or fast_eq[-1].time_utc < acct.updated_at_utc:
                fast_eq.append(
                    FastEquityPoint(
                        time_utc=acct.updated_at_utc,
                        balance=acct.balance,
                        equity=acct.equity,
                    )
                )
            elif fast_eq[-1].time_utc == acct.updated_at_utc:
                fast_eq[-1] = FastEquityPoint(
                    time_utc=acct.updated_at_utc,
                    balance=acct.balance,
                    equity=acct.equity,
                )

            open_intervals = [
                FastOpenInterval(open_time_utc=p.open_time, end_time_utc=cursor_utc)
                for p in engine.get_open_positions()
            ]

            return LoadedSessionDataset(
                record=rec,
                trades=fast_trades,
                equity_points=fast_eq,
                open_intervals=open_intervals,
                starting_balance=engine.config.starting_balance,
                final_balance=acct.balance,
                final_equity=acct.equity,
                currency=engine.config.currency,
                is_live=True,
                read_only=(rec.status == SessionStatus.ENDED or runtime.read_only),
                history_version=runtime.runtime_seq,
                cursor_utc=cursor_utc,
                fallback_ambiguous_fills=acct.ambiguous_fills,
                fallback_spread_cost=acct.spread_cost_total,
                fallback_slippage_cost=acct.slippage_cost_total,
            )

        # Persisted session (paused, ended, draft, or archived)
        raw_trades = self._session_repo.list_trades(session_id)
        fast_trades = [
            FastTrade(
                position_id=t.position_id,
                symbol=t.symbol,
                side=t.side,
                volume=_to_dec(t.volume),
                open_time_utc=t.open_time_utc,
                close_time_utc=t.close_time_utc,
                open_price=_to_dec(t.open_price),
                close_price=_to_dec(t.close_price),
                gross_pnl=_to_dec(t.gross_pnl),
                commission=_to_dec(t.commission),
                swap=_to_dec(t.swap),
                spread_cost=_to_dec(t.spread_cost),
                slippage_cost=_to_dec(t.slippage_cost),
                net_pnl=_to_dec(t.net_pnl),
                close_reason=t.close_reason,
                r_multiple=_to_opt_dec(t.r_multiple),
                mae_money=_to_opt_dec(t.mae_money),
                mfe_money=_to_opt_dec(t.mfe_money),
                ambiguous=t.ambiguous,
            )
            for t in raw_trades
        ]

        raw_eq = self._session_repo.list_equity_points(session_id)
        fast_eq = [
            FastEquityPoint(
                time_utc=pt.time_utc,
                balance=_to_dec(pt.balance),
                equity=_to_dec(pt.equity),
            )
            for pt in raw_eq
        ]

        # If compressed/inline runtime state is stored, recover full un-downsampled equity
        # curve & per-trade spread/slippage/ambiguous telemetry cleanly.
        fallback_ambiguous = 0
        bundle = self._session_repo.load_state(session_id)
        state_ver = 0
        if bundle is not None:
            state_ver = bundle.state_version
            eng_dict = bundle.runtime_state.get("engine") or {}
            acct_dict = eng_dict.get("account") or {}
            fallback_ambiguous = int(acct_dict.get("ambiguous_fills", 0) or 0)

            full_eq_raw = eng_dict.get("equity_curve") or []
            if isinstance(full_eq_raw, list) and len(full_eq_raw) >= len(fast_eq):
                recovered_eq: list[FastEquityPoint] = []
                for item in full_eq_raw:
                    if isinstance(item, dict) and item.get("time_utc"):
                        recovered_eq.append(
                            FastEquityPoint(
                                time_utc=parse_iso_utc(str(item["time_utc"])),
                                balance=coerce_decimal(
                                    item.get("balance", "0.00"), field_name="balance"
                                ),
                                equity=coerce_decimal(
                                    item.get("equity", "0.00"), field_name="equity"
                                ),
                            )
                        )
                if acct_dict.get("updated_at_utc"):
                    up_t = parse_iso_utc(str(acct_dict["updated_at_utc"]))
                    last_b = coerce_decimal(acct_dict.get("balance", "0.00"), field_name="balance")
                    last_e = coerce_decimal(acct_dict.get("equity", "0.00"), field_name="equity")
                    if not recovered_eq or recovered_eq[-1].time_utc < up_t:
                        recovered_eq.append(FastEquityPoint(up_t, last_b, last_e))
                    elif recovered_eq[-1].time_utc == up_t:
                        recovered_eq[-1] = FastEquityPoint(up_t, last_b, last_e)
                if recovered_eq:
                    fast_eq = recovered_eq

            # Backfill closed spread/slippage/ambiguous on pre-Phase-10 persisted sessions
            positions_raw = eng_dict.get("positions") or []
            if isinstance(positions_raw, list) and fast_trades:
                pos_extra = {
                    str(p.get("id")): p
                    for p in positions_raw
                    if isinstance(p, dict) and p.get("id")
                }
                enriched_trades: list[FastTrade] = []
                for t in fast_trades:
                    pr = pos_extra.get(t.position_id)
                    if pr is not None:
                        spr = _to_dec(pr.get("closed_spread_cost"), t.spread_cost)
                        slp = _to_dec(pr.get("closed_slippage_cost"), t.slippage_cost)
                        amb = bool(pr.get("ambiguous", t.ambiguous))
                        enriched_trades.append(
                            FastTrade(
                                position_id=t.position_id,
                                symbol=t.symbol,
                                side=t.side,
                                volume=t.volume,
                                open_time_utc=t.open_time_utc,
                                close_time_utc=t.close_time_utc,
                                open_price=t.open_price,
                                close_price=t.close_price,
                                gross_pnl=t.gross_pnl,
                                commission=t.commission,
                                swap=t.swap,
                                spread_cost=spr,
                                slippage_cost=slp,
                                net_pnl=t.net_pnl,
                                close_reason=t.close_reason,
                                r_multiple=t.r_multiple,
                                mae_money=t.mae_money,
                                mfe_money=t.mfe_money,
                                ambiguous=amb,
                            )
                        )
                    else:
                        enriched_trades.append(t)
                fast_trades = enriched_trades

        sum_obj = rec.summary
        final_bal = (
            _to_dec(sum_obj.final_balance, starting_balance)
            if sum_obj.final_balance != "0.00" or fast_trades or bundle is not None
            else starting_balance
        )
        final_eq = (
            _to_dec(sum_obj.final_equity, final_bal)
            if sum_obj.final_equity != "0.00" or fast_trades or bundle is not None
            else final_bal
        )
        if fast_eq:
            final_bal = fast_eq[-1].balance
            final_eq = fast_eq[-1].equity

        return LoadedSessionDataset(
            record=rec,
            trades=fast_trades,
            equity_points=fast_eq,
            open_intervals=[],
            starting_balance=starting_balance,
            final_balance=final_bal,
            final_equity=final_eq,
            currency=currency,
            is_live=False,
            read_only=(rec.status == SessionStatus.ENDED),
            history_version=state_ver,
            cursor_utc=sum_obj.cursor_utc,
            fallback_ambiguous_fills=fallback_ambiguous,
            fallback_spread_cost=_to_dec(sum_obj.total_spread_cost),
            fallback_slippage_cost=_to_dec(sum_obj.total_slippage_cost),
        )

    def _journal_counts(self, session_id: str) -> JournalCountsSummary:
        jl = self._journal_repo.list_entries(session_id)
        return JournalCountsSummary(
            annotated_trades=len(jl.entries),
            hidden_entries=jl.hidden_count,
            has_review=(jl.review is not None and bool(jl.review.note.strip() or jl.review.rating)),
            review_rating=jl.review.rating if jl.review is not None else None,
        )

    def get_session_analytics(
        self,
        session_id: str,
        *,
        max_points: int = 600,
    ) -> SessionAnalyticsResponse:
        """Compute or serve cached analytics report for one session."""
        ds = self.load_session_dataset(session_id)
        tz = self._settings_repo.get_display_timezone()
        settings = self._analytics_settings.get_settings()
        sig = f"{_settings_signature(tz, settings)}:{max_points}"
        cache_key = ("session", session_id, ds.history_version, sig)

        cached = self._cache.get(cache_key)
        if cached is not None:
            return cached.model_copy(
                update={
                    "cache_hit": True,
                    "journal_summary": self._journal_counts(session_id),
                }
            )

        res = compute_analytics_report(
            scope="session",
            trades=ds.trades,
            equity_points=ds.equity_points,
            open_intervals=ds.open_intervals,
            starting_balance=ds.starting_balance,
            final_balance=ds.final_balance,
            final_equity=ds.final_equity,
            currency=ds.currency,
            display_timezone=tz,
            settings=settings,
            session_id=ds.record.id,
            session_name=ds.record.name,
            strategy_name=ds.record.strategy_name,
            symbol=ds.record.symbol,
            status=ds.record.status.value,
            read_only=ds.read_only,
            is_live=ds.is_live,
            history_version=ds.history_version,
            period_start_utc=ds.record.date_range_start_utc,
            period_end_utc=ds.record.date_range_end_utc,
            cursor_utc=ds.cursor_utc,
            fallback_ambiguous_fills=ds.fallback_ambiguous_fills,
            fallback_spread_cost=ds.fallback_spread_cost,
            fallback_slippage_cost=ds.fallback_slippage_cost,
            journal_summary=self._journal_counts(session_id),
            max_equity_points=max_points,
        )
        self._cache.put(cache_key, res)
        return res

    def _cohort_analytics(
        self,
        *,
        scope: str,
        cohort_key: str,
        sessions: list[SessionRecord],
        strategy_name: str | None = None,
        max_points: int = 600,
    ) -> SessionAnalyticsResponse:
        tz = self._settings_repo.get_display_timezone()
        settings = self._analytics_settings.get_settings()

        all_trades: list[FastTrade] = []
        combined_eq: list[FastEquityPoint] = []
        total_start_bal = ZERO
        total_final_bal = ZERO
        total_final_eq = ZERO
        total_spread_fb = ZERO
        total_slip_fb = ZERO
        total_amb_fb = 0
        version_sum = 0
        min_start: datetime | None = None
        max_end: datetime | None = None

        # Aggregate cohort trades cleanly and build cumulative equity curve ordered by close time
        for s in sessions:
            ds = self.load_session_dataset(s.id)
            version_sum += ds.history_version
            all_trades.extend(ds.trades)
            total_start_bal += ds.starting_balance
            total_final_bal += ds.final_balance
            total_final_eq += ds.final_equity
            total_spread_fb += ds.fallback_spread_cost
            total_slip_fb += ds.fallback_slippage_cost
            total_amb_fb += ds.fallback_ambiguous_fills
            if min_start is None or s.date_range_start_utc < min_start:
                min_start = s.date_range_start_utc
            if max_end is None or s.date_range_end_utc > max_end:
                max_end = s.date_range_end_utc

        all_trades.sort(key=lambda t: (t.close_time_utc, t.position_id))
        if all_trades:
            running_eq = total_start_bal
            if min_start is not None:
                combined_eq.append(
                    FastEquityPoint(time_utc=min_start, balance=running_eq, equity=running_eq)
                )
            for t in all_trades:
                running_eq += t.net_pnl
                combined_eq.append(
                    FastEquityPoint(
                        time_utc=t.close_time_utc,
                        balance=running_eq,
                        equity=running_eq,
                    )
                )

        sig = f"{_settings_signature(tz, settings)}:{len(sessions)}:{max_points}"
        resolved_scope: Literal["strategy", "all"] = "strategy" if scope == "strategy" else "all"
        cache_key = (resolved_scope, cohort_key, version_sum, sig)
        cached = self._cache.get(cache_key)
        if cached is not None:
            return cached.model_copy(update={"cache_hit": True})

        currencies = {str(s.account_config.get("currency", "USD")) for s in sessions}
        symbols = {s.symbol for s in sessions}
        currency = next(iter(currencies)) if len(currencies) == 1 else "MIXED"
        symbol = next(iter(symbols)) if len(symbols) == 1 else "ALL"

        res = compute_analytics_report(
            scope=resolved_scope,
            trades=all_trades,
            equity_points=combined_eq,
            starting_balance=total_start_bal,
            final_balance=total_final_bal,
            final_equity=total_final_eq,
            currency=currency,
            display_timezone=tz,
            settings=settings,
            strategy_name=strategy_name,
            symbol=symbol if sessions else None,
            history_version=version_sum,
            period_start_utc=min_start,
            period_end_utc=max_end,
            fallback_ambiguous_fills=total_amb_fb,
            fallback_spread_cost=total_spread_fb,
            fallback_slippage_cost=total_slip_fb,
            max_equity_points=max_points,
        )
        self._cache.put(cache_key, res)
        return res

    def get_strategy_analytics(
        self,
        strategy_name: str,
        *,
        include_archived: bool = False,
        max_points: int = 600,
    ) -> SessionAnalyticsResponse:
        """Compute analytics rollup across all sessions of a single strategy."""
        all_sessions, _, _ = self._session_repo.list_sessions(
            limit=5000,
            offset=0,
            include_archived=include_archived,
        )
        target = strategy_name.strip().lower()
        matching = [s for s in all_sessions if s.strategy_name.strip().lower() == target]
        if not matching:
            raise NotFoundError(
                f"No sessions found for strategy {strategy_name!r}.",
                details={"strategy_name": strategy_name},
            )
        return self._cohort_analytics(
            scope="strategy",
            cohort_key=target,
            sessions=matching,
            strategy_name=matching[0].strategy_name,
            max_points=max_points,
        )

    def get_all_sessions_analytics(
        self,
        *,
        include_archived: bool = False,
        max_points: int = 600,
    ) -> SessionAnalyticsResponse:
        """Compute global analytics rollup across all non-archived sessions."""
        all_sessions, _, _ = self._session_repo.list_sessions(
            limit=5000,
            offset=0,
            include_archived=include_archived,
        )
        return self._cohort_analytics(
            scope="all",
            cohort_key="all_sessions",
            sessions=all_sessions,
            strategy_name="All Strategies",
            max_points=max_points,
        )

    def list_strategy_aggregates(
        self,
        *,
        include_archived: bool = False,
    ) -> StrategyListAnalyticsResponse:
        """Compute per-strategy rollup table plus global totals for Dashboard Strategies view."""
        tz = self._settings_repo.get_display_timezone()
        all_sessions, _, _ = self._session_repo.list_sessions(
            limit=5000,
            offset=0,
            include_archived=include_archived,
        )
        by_strategy: dict[str, list[SessionRecord]] = {}
        for s in all_sessions:
            by_strategy.setdefault(s.strategy_name, []).append(s)

        rows: list[StrategyAggregateRow] = []
        for strat_name in sorted(by_strategy.keys(), key=str.lower):
            group = by_strategy[strat_name]
            net_sum = ZERO
            gross_sum = ZERO
            gross_profit = ZERO
            gross_loss_abs = ZERO
            total_tr = 0
            win_tr = 0
            lose_tr = 0
            dd_pcts: list[Decimal] = []
            dd_moneys: list[Decimal] = []
            symbols_set: set[str] = set()
            ended_cnt = 0

            for s in group:
                symbols_set.add(s.symbol)
                if s.status == SessionStatus.ENDED:
                    ended_cnt += 1
                rep = self.get_session_analytics(s.id, max_points=120)
                net_sum += Decimal(rep.summary.net_pnl)
                gross_sum += Decimal(rep.summary.gross_pnl)
                total_tr += rep.summary.total_trades
                win_tr += rep.summary.winning_trades
                lose_tr += rep.summary.losing_trades
                dd_pcts.append(Decimal(rep.risk.max_drawdown_percent))
                dd_moneys.append(Decimal(rep.risk.max_drawdown_money))

                ds = self.load_session_dataset(s.id)
                for tr in ds.trades:
                    if tr.net_pnl > ZERO:
                        gross_profit += tr.net_pnl
                    elif tr.net_pnl < ZERO:
                        gross_loss_abs += -tr.net_pnl

            wr = (Decimal(win_tr) * HUNDRED) / Decimal(total_tr) if total_tr > 0 else ZERO
            pf: str | None = None
            pf_disp = "n/a"
            if total_tr > 0 and gross_loss_abs > ZERO:
                pf = q2s(gross_profit / gross_loss_abs)
                pf_disp = pf
            n_sess = Decimal(len(group))
            avg_dd_pct = sum(dd_pcts, ZERO) / n_sess if group else ZERO
            avg_dd_m = sum(dd_moneys, ZERO) / n_sess if group else ZERO
            max_dd_pct = max(dd_pcts) if dd_pcts else ZERO

            rows.append(
                StrategyAggregateRow(
                    strategy_name=strat_name,
                    sessions_count=len(group),
                    ended_sessions_count=ended_cnt,
                    total_trades=total_tr,
                    winning_trades=win_tr,
                    losing_trades=lose_tr,
                    win_rate_percent=q2s(wr),
                    net_pnl=q2s(net_sum),
                    gross_pnl=q2s(gross_sum),
                    profit_factor=pf,
                    profit_factor_display=pf_disp,
                    avg_drawdown_percent=q2s(avg_dd_pct),
                    avg_drawdown_money=q2s(avg_dd_m),
                    max_drawdown_percent=q2s(max_dd_pct),
                    symbols=sorted(symbols_set),
                    session_ids=[s.id for s in group],
                )
            )

        all_rep = self._cohort_analytics(
            scope="all",
            cohort_key="all_sessions",
            sessions=all_sessions,
            strategy_name="All Strategies",
            max_points=120,
        )
        return StrategyListAnalyticsResponse(
            strategies=rows,
            all_sessions_summary=all_rep.summary,
            all_sessions_risk=all_rep.risk,
            display_timezone=tz,
        )

    def compare_sessions(
        self,
        *,
        session_ids: list[str] | None = None,
        strategy_name: str | None = None,
    ) -> CompareSessionsResponse:
        """Compare 2+ sessions with normalized equity curves and best/worst cell flags."""
        tz = self._settings_repo.get_display_timezone()
        resolved_ids: list[str] = []
        if strategy_name is not None and strategy_name.strip():
            all_sessions, _, _ = self._session_repo.list_sessions(
                limit=5000, offset=0, include_archived=False
            )
            target = strategy_name.strip().lower()
            resolved_ids = [
                s.id for s in all_sessions if s.strategy_name.strip().lower() == target
            ]
        elif session_ids:
            seen: set[str] = set()
            for sid in session_ids:
                cleaned = sid.strip()
                if cleaned and cleaned not in seen:
                    seen.add(cleaned)
                    resolved_ids.append(cleaned)

        if len(resolved_ids) < 2:
            raise BadRequestError(
                "Compare requires at least 2 distinct sessions.",
                details={"session_ids": resolved_ids},
            )

        curves: list[CompareSessionCurve] = []
        reports: list[SessionAnalyticsResponse] = []
        for sid in resolved_ids:
            ds = self.load_session_dataset(sid)
            rep = self.get_session_analytics(sid, max_points=300)
            reports.append(rep)
            norm_pts = build_normalized_compare_curve(
                ds.equity_points,
                ds.starting_balance,
                ds.record.date_range_start_utc,
                max_points=350,
            )
            curves.append(
                CompareSessionCurve(
                    session_id=ds.record.id,
                    session_name=ds.record.name,
                    strategy_name=ds.record.strategy_name,
                    symbol=ds.record.symbol,
                    currency=ds.currency,
                    status=ds.record.status.value,
                    normalized_points=norm_pts,
                )
            )

        metric_specs: list[tuple[str, str, bool, list[tuple[str, Decimal | None]]]] = [
            (
                "net_pnl",
                "Net P&L",
                True,
                [(r.session_id or "", Decimal(r.summary.net_pnl)) for r in reports],
            ),
            (
                "return_percent",
                "Return %",
                True,
                [(r.session_id or "", Decimal(r.summary.return_percent)) for r in reports],
            ),
            (
                "total_trades",
                "Trades",
                True,
                [(r.session_id or "", Decimal(r.summary.total_trades)) for r in reports],
            ),
            (
                "win_rate_percent",
                "Win Rate %",
                True,
                [(r.session_id or "", Decimal(r.summary.win_rate_percent)) for r in reports],
            ),
            (
                "profit_factor",
                "Profit Factor",
                True,
                [
                    (
                        r.session_id or "",
                        Decimal(r.summary.profit_factor)
                        if r.summary.profit_factor is not None
                        else None,
                    )
                    for r in reports
                ],
            ),
            (
                "expectancy_money",
                "Expectancy ($)",
                True,
                [(r.session_id or "", Decimal(r.summary.expectancy_money)) for r in reports],
            ),
            (
                "payoff_ratio",
                "Payoff Ratio",
                True,
                [
                    (
                        r.session_id or "",
                        Decimal(r.summary.payoff_ratio)
                        if r.summary.payoff_ratio is not None
                        else None,
                    )
                    for r in reports
                ],
            ),
            (
                "avg_r",
                "Avg R",
                True,
                [
                    (
                        r.session_id or "",
                        Decimal(r.summary.avg_r) if r.summary.avg_r is not None else None,
                    )
                    for r in reports
                ],
            ),
            (
                "max_drawdown_percent",
                "Max Drawdown %",
                False,
                [(r.session_id or "", Decimal(r.risk.max_drawdown_percent)) for r in reports],
            ),
            (
                "sharpe_ratio",
                "Sharpe Ratio",
                True,
                [
                    (
                        r.session_id or "",
                        Decimal(r.risk.sharpe_ratio)
                        if r.risk.sharpe_ratio is not None
                        else None,
                    )
                    for r in reports
                ],
            ),
            (
                "sortino_ratio",
                "Sortino Ratio",
                True,
                [
                    (
                        r.session_id or "",
                        Decimal(r.risk.sortino_ratio)
                        if r.risk.sortino_ratio is not None
                        else None,
                    )
                    for r in reports
                ],
            ),
            (
                "total_costs",
                "Total Costs",
                False,
                [(r.session_id or "", Decimal(r.summary.costs.total_costs)) for r in reports],
            ),
        ]

        rows_out: list[CompareMetricRow] = []
        for idx_spec, (m_key, label, higher_better, pairs) in enumerate(metric_specs):
            numeric_vals = [val for _, val in pairs if val is not None]
            best_val: Decimal | None = None
            worst_val: Decimal | None = None
            if len(numeric_vals) >= 2 and len(set(numeric_vals)) > 1:
                best_val = max(numeric_vals) if higher_better else min(numeric_vals)
                worst_val = min(numeric_vals) if higher_better else max(numeric_vals)

            cells: list[CompareMetricCell] = []
            for idx_rep, (sid, val) in enumerate(pairs):
                rep = reports[idx_rep]
                if m_key == "profit_factor":
                    disp = rep.summary.profit_factor_display
                elif m_key == "payoff_ratio":
                    disp = rep.summary.payoff_ratio_display
                elif m_key == "sharpe_ratio":
                    disp = rep.risk.sharpe_display
                elif m_key == "sortino_ratio":
                    disp = rep.risk.sortino_display
                elif m_key == "avg_r":
                    disp = rep.summary.avg_r if rep.summary.avg_r is not None else "n/a"
                elif m_key == "total_trades":
                    disp = str(rep.summary.total_trades)
                elif m_key in ("return_percent", "win_rate_percent", "max_drawdown_percent"):
                    disp = f"{val}%" if val is not None else "n/a"
                else:
                    disp = str(val) if val is not None else "n/a"

                cells.append(
                    CompareMetricCell(
                        session_id=sid,
                        value=disp,
                        is_best=(val is not None and best_val is not None and val == best_val),
                        is_worst=(val is not None and worst_val is not None and val == worst_val),
                    )
                )
            rows_out.append(
                CompareMetricRow(
                    metric_key=m_key,
                    label=label,
                    higher_is_better=higher_better,
                    cells=cells,
                )
            )
            _ = idx_spec  # keep loop clean

        return CompareSessionsResponse(
            sessions=curves,
            comparison_rows=rows_out,
            display_timezone=tz,
        )
