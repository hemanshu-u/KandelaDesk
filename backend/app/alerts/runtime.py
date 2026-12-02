"""Headless Phase 9 alert evaluation runtime bound to Replay, Indicators, and WebSocketHub."""

from __future__ import annotations

import logging
from datetime import datetime
from typing import TYPE_CHECKING

from app.alerts.engine import (
    AlertEvaluatorEngine,
    format_decimal_clean,
    parse_decimal_safe,
)
from app.alerts.repository import AlertRepository
from app.alerts.schemas import (
    AlertCreateRequest,
    AlertEvaluateRequest,
    AlertEvaluateResponse,
    AlertEventsAckRequest,
    AlertEventsAckResponse,
    AlertEventSchema,
    AlertListResponse,
    AlertRuleSchema,
    AlertScopeType,
    AlertSourceKind,
    AlertTargetKind,
    AlertUpdateRequest,
    WsAlertStatePayload,
    WsAlertTriggeredPayload,
    normalize_alert_symbol,
)
from app.candles.models import Candle
from app.core.constants import WS_CHANNEL_ALERT_STATE, WS_CHANNEL_ALERT_TRIGGERED
from app.core.timeframes import Timeframe, ensure_utc, utc_now_ms
from app.indicators.schemas import IndicatorComputeRequest, IndicatorScopeType, IndicatorTickPoint
from app.replay.models import ReplayState, RevealedBar
from app.ws.hub import WebSocketHub

if TYPE_CHECKING:
    from app.indicators.runtime import IndicatorRuntime
    from app.sessions.manager import SessionManager

logger = logging.getLogger("trading_astra.alerts.runtime")


class AlertRuntime:
    """Manages active scoped alert rules, deterministic evaluation, rewind sync, and WS push."""

    def __init__(
        self,
        *,
        repo: AlertRepository,
        ws_hub: WebSocketHub,
        indicator_runtime: IndicatorRuntime | None = None,
    ) -> None:
        self._repo = repo
        self._ws_hub = ws_hub
        self._indicator_runtime = indicator_runtime
        self._session_manager: SessionManager | None = None
        self._evaluator = AlertEvaluatorEngine()
        # Scope key `(scope_type, session_id or '', symbol)` -> cached list of armed AlertRuleSchema
        self._armed_cache: dict[tuple[str, str, str], list[AlertRuleSchema]] = {}
        # Cache triggered events by (replay_id, seq) so step_forward/on_tick never double-evals
        self._last_step_events: dict[str, tuple[int, list[AlertEventSchema]]] = {}

    def bind_session_manager(self, session_manager: SessionManager) -> None:
        """Bind SessionManager so active session scope & read-only checks stay aligned."""
        self._session_manager = session_manager

    @staticmethod
    def _scope_cache_key(
        scope_type: AlertScopeType, session_id: str | None, symbol: str
    ) -> tuple[str, str, str]:
        return (scope_type.value, session_id or "", normalize_alert_symbol(symbol))

    def invalidate_scope(
        self,
        *,
        scope_type: AlertScopeType | None = None,
        session_id: str | None = None,
        symbol: str | None = None,
    ) -> None:
        """Invalidate cached armed rules cleanly after REST mutations or session switch."""
        if scope_type is None or symbol is None:
            self._armed_cache.clear()
            return
        self._armed_cache.pop(self._scope_cache_key(scope_type, session_id, symbol), None)

    def _get_armed_rules(
        self, scope_type: AlertScopeType, session_id: str | None, symbol: str
    ) -> list[AlertRuleSchema]:
        key = self._scope_cache_key(scope_type, session_id, symbol)
        cached = self._armed_cache.get(key)
        if cached is None:
            listed = self._repo.list_alerts(
                scope_type=scope_type,
                symbol=symbol,
                session_id=session_id,
                events_limit=1,
            )
            cached = [r for r in listed.rules if r.enabled]
            self._armed_cache[key] = cached
        return cached

    def list_alerts(
        self,
        *,
        scope_type: AlertScopeType,
        symbol: str,
        session_id: str | None = None,
    ) -> AlertListResponse:
        """List rules and recent trigger events for a session or Explorer symbol."""
        return self._repo.list_alerts(
            scope_type=scope_type,
            symbol=symbol,
            session_id=session_id,
        )

    def create_rule(self, payload: AlertCreateRequest) -> AlertRuleSchema:
        """Create a persisted alert rule and optionally seed its baseline observation."""
        created = self._repo.create_rule(payload)
        self.invalidate_scope(
            scope_type=created.scope_type,
            session_id=created.session_id,
            symbol=created.symbol,
        )
        if payload.seed_price is not None and created.source_kind == AlertSourceKind.PRICE:
            seed_dec = parse_decimal_safe(payload.seed_price)
            if seed_dec is not None:
                self._evaluator.seed_rule(created, source_value=seed_dec)
        return created

    def update_rule(self, rule_id: str, payload: AlertUpdateRequest) -> AlertRuleSchema:
        """Update an alert rule and reset its transient crossing cursor."""
        updated = self._repo.update_rule(rule_id, payload)
        self._evaluator.invalidate_rule(rule_id)
        self.invalidate_scope(
            scope_type=updated.scope_type,
            session_id=updated.session_id,
            symbol=updated.symbol,
        )
        if payload.seed_price is not None and updated.source_kind == AlertSourceKind.PRICE:
            seed_dec = parse_decimal_safe(payload.seed_price)
            if seed_dec is not None:
                self._evaluator.seed_rule(updated, source_value=seed_dec)
        return updated

    def delete_rule(self, rule_id: str) -> bool:
        """Delete an alert rule and purge cached state."""
        deleted_rule = self._repo.delete_rule(rule_id)
        if deleted_rule is None:
            return False
        self._evaluator.invalidate_rule(rule_id)
        self.invalidate_scope(
            scope_type=deleted_rule.scope_type,
            session_id=deleted_rule.session_id,
            symbol=deleted_rule.symbol,
        )
        return True

    def acknowledge_or_clear(self, payload: AlertEventsAckRequest) -> AlertEventsAckResponse:
        """Acknowledge notifications or clear trigger log."""
        changed, unacked = self._repo.acknowledge_or_clear_events(payload)
        return AlertEventsAckResponse(
            acknowledged_count=changed,
            unacknowledged_count=unacked,
            cleared=payload.clear_all,
        )

    async def _broadcast_triggered(
        self,
        *,
        seq: int,
        replay_id: str | None,
        event: AlertEventSchema,
        updated_rule: AlertRuleSchema,
    ) -> None:
        payload = WsAlertTriggeredPayload(
            seq=seq,
            replay_id=replay_id,
            scope_type=event.scope_type,
            session_id=event.session_id,
            symbol=event.symbol,
            event=event,
            updated_rule=updated_rule,
        ).model_dump(mode="json")
        await self._ws_hub.broadcast(
            {
                "type": WS_CHANNEL_ALERT_TRIGGERED,
                "channel": WS_CHANNEL_ALERT_TRIGGERED,
                "ts": utc_now_ms(),
                "payload": payload,
            }
        )

    async def _broadcast_state(
        self,
        *,
        scope_type: AlertScopeType,
        session_id: str | None,
        symbol: str,
        reason: str,
    ) -> None:
        snapshot = self._repo.list_alerts(
            scope_type=scope_type,
            symbol=symbol,
            session_id=session_id,
        )
        payload = WsAlertStatePayload(
            scope_type=scope_type,
            session_id=session_id,
            symbol=symbol,
            rules=snapshot.rules,
            events=snapshot.events,
            unacknowledged_count=snapshot.unacknowledged_count,
            reason=reason,
        ).model_dump(mode="json")
        await self._ws_hub.broadcast(
            {
                "type": WS_CHANNEL_ALERT_STATE,
                "channel": WS_CHANNEL_ALERT_STATE,
                "ts": utc_now_ms(),
                "payload": payload,
            }
        )

    def _resolve_scope(self, symbol: str) -> tuple[AlertScopeType, str | None, bool]:
        del symbol
        sm = self._session_manager
        if sm is not None and sm.active_session_id is not None:
            return (AlertScopeType.SESSION, sm.active_session_id, sm.active_read_only)
        return (AlertScopeType.EXPLORER, None, False)

    async def evaluate_manual_bar(self, payload: AlertEvaluateRequest) -> AlertEvaluateResponse:
        """Evaluate scoped rules against one explicitly supplied bar and broadcast matches."""
        rules = self._get_armed_rules(
            payload.scope_type, payload.session_id, payload.symbol
        )
        if not rules:
            return AlertEvaluateResponse(triggered=[])

        matches, expired_ids = self._evaluator.evaluate_bar(
            rules,
            bar_time_utc=payload.bar_time_utc,
            open_px=payload.open,
            high_px=payload.high,
            low_px=payload.low,
            close_px=payload.close,
            forming=payload.forming,
            indicator_values=payload.indicator_values,
        )
        if expired_ids:
            self._repo.disable_expired_rules(expired_ids)
            self.invalidate_scope(
                scope_type=payload.scope_type,
                session_id=payload.session_id,
                symbol=payload.symbol,
            )
            await self._broadcast_state(
                scope_type=payload.scope_type,
                session_id=payload.session_id,
                symbol=payload.symbol,
                reason="expired",
            )

        triggered_events: list[AlertEventSchema] = []
        for m in matches:
            evt, updated_rule = self._repo.record_trigger(
                rule=m.rule,
                timeframe=payload.timeframe,
                bar_time_utc=m.bar_time_utc,
                trigger_price=format_decimal_clean(m.trigger_price),
                source_value=format_decimal_clean(m.source_value),
                target_value=format_decimal_clean(m.target_value),
            )
            triggered_events.append(evt)
            self.invalidate_scope(
                scope_type=payload.scope_type,
                session_id=payload.session_id,
                symbol=payload.symbol,
            )
            await self._broadcast_triggered(
                seq=0,
                replay_id=None,
                event=evt,
                updated_rule=updated_rule,
            )

        return AlertEvaluateResponse(triggered=triggered_events)

    async def _fill_missing_indicator_values(
        self,
        *,
        rules: list[AlertRuleSchema],
        scope_type: AlertScopeType,
        session_id: str | None,
        symbol: str,
        timeframe: Timeframe,
        replay_id: str,
        as_of_utc: datetime,
        min_utc: datetime | None,
        existing_map: dict[str, dict[str, float | None]],
    ) -> dict[str, dict[str, float | None]]:
        needed_ids: list[str] = []
        for r in rules:
            if (
                r.source_kind == AlertSourceKind.INDICATOR
                and r.source_indicator_id
                and r.source_indicator_id not in existing_map
                and r.source_indicator_id not in needed_ids
            ):
                needed_ids.append(r.source_indicator_id)
            if (
                r.target_kind == AlertTargetKind.INDICATOR
                and r.target_indicator_id
                and r.target_indicator_id not in existing_map
                and r.target_indicator_id not in needed_ids
            ):
                needed_ids.append(r.target_indicator_id)

        if not needed_ids or self._indicator_runtime is None:
            return existing_map

        try:
            comp = await self._indicator_runtime.compute_window(
                IndicatorComputeRequest(
                    scope_type=(
                        IndicatorScopeType.SESSION
                        if scope_type == AlertScopeType.SESSION
                        else IndicatorScopeType.EXPLORER
                    ),
                    session_id=session_id,
                    symbol=symbol,
                    timeframe=timeframe,
                    limit=1,
                    replay_id=replay_id,
                    instance_ids=needed_ids,
                ),
                min_utc=min_utc,
                as_of_utc=as_of_utc,
            )
        except Exception:
            logger.debug("Fallback indicator compute for alert evaluation failed", exc_info=True)
            return existing_map

        merged = dict(existing_map)
        for item in comp.items:
            merged[item.instance.id] = dict(item.series.latest_values)
        return merged

    async def evaluate_replay_step(
        self,
        *,
        replay_id: str,
        state: ReplayState,
        revealed_bars: list[RevealedBar],
        tail: Candle | None,
        indicator_updates: list[IndicatorTickPoint],
    ) -> list[AlertEventSchema]:
        """Evaluate armed alerts strictly on newly revealed/forming bars without look-ahead."""
        cached_step = self._last_step_events.get(replay_id)
        if cached_step is not None and cached_step[0] == state.seq:
            return list(cached_step[1])

        scope_type, session_id, is_read_only = self._resolve_scope(state.symbol)
        if is_read_only:
            return []

        rules = self._get_armed_rules(scope_type, session_id, state.symbol)
        if not rules:
            return []

        # Index per-tick indicator updates emitted by IndicatorRuntime
        ind_by_time: dict[int, dict[str, dict[str, float | None]]] = {}
        for upd in indicator_updates:
            slot = ind_by_time.setdefault(upd.time, {})
            slot[upd.indicator_id] = dict(upd.values)

        bars_to_eval: list[tuple[datetime, float, float, float, float, bool]] = []
        tail_epoch = int(tail.time_utc.timestamp()) if tail is not None else None
        for rb in revealed_bars:
            b = rb.bar
            b_epoch = int(b.time_utc.timestamp())
            # Avoid duplicate check on exact same candle timestamp when `tail` represents it cleanly
            if tail_epoch is not None and b_epoch == tail_epoch:
                continue
            bars_to_eval.append((b.time_utc, b.open, b.high, b.low, b.close, False))
        if tail is not None:
            bars_to_eval.append(
                (tail.time_utc, tail.open, tail.high, tail.low, tail.close, tail.forming)
            )
        elif state.last_bar is not None and not bars_to_eval:
            b = state.last_bar.bar
            bars_to_eval.append((b.time_utc, b.open, b.high, b.low, b.close, False))

        if not bars_to_eval:
            return []

        min_utc: datetime | None = None
        if self._session_manager is not None and scope_type == AlertScopeType.SESSION:
            bounds = self._session_manager.get_active_chart_bounds(
                symbol=state.symbol, replay_id=replay_id
            )
            min_utc = bounds[0]

        triggered_events: list[AlertEventSchema] = []
        expired_accum: list[str] = []
        last_idx = len(bars_to_eval) - 1

        for idx, (bar_dt, o_px, h_px, l_px, c_px, is_forming) in enumerate(bars_to_eval):
            b_sec = int(ensure_utc(bar_dt, assume_utc_if_naive=False).timestamp())
            ind_map = ind_by_time.get(b_sec, {})
            if idx == last_idx:
                active_rules = [r for r in rules if r.enabled]
                if any(
                    r.source_kind == AlertSourceKind.INDICATOR
                    or r.target_kind == AlertTargetKind.INDICATOR
                    for r in active_rules
                ):
                    ind_map = await self._fill_missing_indicator_values(
                        rules=active_rules,
                        scope_type=scope_type,
                        session_id=session_id,
                        symbol=state.symbol,
                        timeframe=state.viewed_timeframe,
                        replay_id=replay_id,
                        as_of_utc=state.replay_time_utc,
                        min_utc=min_utc,
                        existing_map=ind_map,
                    )

            matches, expired_ids = self._evaluator.evaluate_bar(
                rules,
                bar_time_utc=bar_dt,
                open_px=o_px,
                high_px=h_px,
                low_px=l_px,
                close_px=c_px,
                forming=is_forming,
                indicator_values=ind_map,
            )
            if expired_ids:
                expired_accum.extend(expired_ids)

            for m in matches:
                evt, updated_rule = self._repo.record_trigger(
                    rule=m.rule,
                    timeframe=state.viewed_timeframe.value,
                    bar_time_utc=m.bar_time_utc,
                    trigger_price=format_decimal_clean(m.trigger_price),
                    source_value=format_decimal_clean(m.source_value),
                    target_value=format_decimal_clean(m.target_value),
                )
                triggered_events.append(evt)
                # Refresh rule in local list so subsequent bars in batch respect once_only disable
                rules = [updated_rule if r.id == updated_rule.id else r for r in rules]
                await self._broadcast_triggered(
                    seq=state.seq,
                    replay_id=replay_id,
                    event=evt,
                    updated_rule=updated_rule,
                )

        if expired_accum or triggered_events:
            if expired_accum:
                self._repo.disable_expired_rules(expired_accum)
            self.invalidate_scope(
                scope_type=scope_type, session_id=session_id, symbol=state.symbol
            )
            if expired_accum:
                await self._broadcast_state(
                    scope_type=scope_type,
                    session_id=session_id,
                    symbol=state.symbol,
                    reason="expired",
                )

        self._last_step_events[replay_id] = (state.seq, list(triggered_events))
        return triggered_events

    async def handle_replay_rewind(
        self,
        *,
        symbol: str,
        replay_time_utc: datetime,
        replay_id: str | None = None,
    ) -> None:
        """Reset evaluator cursors and prune undone future trigger log entries on rewind."""
        if replay_id is not None:
            self._last_step_events.pop(replay_id, None)
        else:
            self._last_step_events.clear()
        scope_type, session_id, is_read_only = self._resolve_scope(symbol)
        if is_read_only:
            self._evaluator.clear_scope_cursors()
            return
        listed = self._repo.list_alerts(
            scope_type=scope_type, symbol=symbol, session_id=session_id, events_limit=1
        )
        self._evaluator.clear_scope_cursors([r.id for r in listed.rules])
        pruned = self._repo.prune_replay_events_after(
            scope_type=scope_type,
            session_id=session_id,
            symbol=symbol,
            replay_time_utc=replay_time_utc,
        )
        self.invalidate_scope(scope_type=scope_type, session_id=session_id, symbol=symbol)
        if pruned > 0:
            await self._broadcast_state(
                scope_type=scope_type,
                session_id=session_id,
                symbol=symbol,
                reason="rewound",
            )
