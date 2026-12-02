"""Headless UTC/Decimal alert rule evaluation engine (Phase 9)."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from decimal import Decimal, InvalidOperation

from app.alerts.schemas import (
    AlertPriceField,
    AlertRuleSchema,
    AlertSourceKind,
    AlertTargetKind,
    AlertTriggerMode,
)
from app.core.contracts import AlertConditionType, AlertRule
from app.core.timeframes import ensure_utc


def parse_decimal_safe(raw: str | float | int | Decimal | None) -> Decimal | None:
    """Convert numbers/strings into finite `Decimal` without float representation noise."""
    if raw is None:
        return None
    if isinstance(raw, Decimal):
        return raw if raw.is_finite() else None
    try:
        dec = Decimal(str(raw).strip())
    except (InvalidOperation, ValueError):
        return None
    return dec if dec.is_finite() else None


def format_decimal_clean(val: Decimal) -> str:
    """Render normalized Decimal string without trailing scientific noise."""
    if val == 0:
        return "0"
    txt = format(val.normalize(), "f")
    if "." in txt:
        txt = txt.rstrip("0").rstrip(".")
    return txt or "0"


def extract_candle_price(
    field: AlertPriceField,
    *,
    open_px: Decimal,
    high_px: Decimal,
    low_px: Decimal,
    close_px: Decimal,
) -> Decimal:
    """Extract canonical OHLC/derived price field using exact `Decimal` arithmetic."""
    if field == AlertPriceField.OPEN:
        return open_px
    if field == AlertPriceField.HIGH:
        return high_px
    if field == AlertPriceField.LOW:
        return low_px
    if field == AlertPriceField.HL2:
        return (high_px + low_px) / Decimal("2")
    if field == AlertPriceField.HLC3:
        return (high_px + low_px + close_px) / Decimal("3")
    if field == AlertPriceField.OHLC4:
        return (open_px + high_px + low_px + close_px) / Decimal("4")
    return close_px


@dataclass
class AlertCursorState:
    """Per-rule stateful tracking for deterministic cross & once-per-bar semantics."""

    prev_source: Decimal | None = None
    prev_target: Decimal | None = None
    last_bar_time_utc: datetime | None = None
    last_fired_bar_utc: datetime | None = None


@dataclass(frozen=True)
class AlertTriggerMatch:
    """Result returned when an `AlertRuleSchema` triggers on an evaluated bar/tick."""

    rule: AlertRuleSchema
    bar_time_utc: datetime
    trigger_price: Decimal
    source_value: Decimal
    target_value: Decimal


class DefaultAlertEvaluator:
    """Implements `app.core.contracts.AlertEvaluator` cleanly with Decimal & crossing tracking."""

    def __init__(self) -> None:
        self._cursors: dict[str, AlertCursorState] = {}

    def reset_rule(self, rule_id: str) -> None:
        """Clear saved observation cursor for one rule."""
        self._cursors.pop(rule_id, None)

    def clear(self) -> None:
        """Clear all saved observation cursors (e.g. on replay rewind)."""
        self._cursors.clear()

    def seed_rule(
        self,
        rule_id: str,
        *,
        source_value: Decimal,
        target_value: Decimal,
        bar_time_utc: datetime | None = None,
    ) -> None:
        """Seed initial observation right at rule creation so the very next bar detects crosses."""
        self._cursors[rule_id] = AlertCursorState(
            prev_source=source_value,
            prev_target=target_value,
            last_bar_time_utc=ensure_utc(bar_time_utc) if bar_time_utc else None,
            last_fired_bar_utc=None,
        )

    def evaluate(self, rule: AlertRule, price: float, bar_time_utc: datetime) -> bool:
        """Evaluate legacy contract `AlertRule` against a scalar price in UTC."""
        if not rule.enabled:
            return False
        utc_bar = ensure_utc(bar_time_utc, assume_utc_if_naive=False)
        curr_src = parse_decimal_safe(price)
        curr_tgt = parse_decimal_safe(rule.threshold)
        if curr_src is None or curr_tgt is None:
            return False

        cursor = self._cursors.setdefault(rule.rule_id, AlertCursorState())
        if rule.once_per_bar and cursor.last_fired_bar_utc == utc_bar:
            cursor.prev_source = curr_src
            cursor.prev_target = curr_tgt
            cursor.last_bar_time_utc = utc_bar
            return False

        prev_src = cursor.prev_source
        prev_tgt = cursor.prev_target
        matched = _match_condition(
            condition=rule.condition,
            prev_src=prev_src,
            prev_tgt=prev_tgt,
            curr_src=curr_src,
            curr_tgt=curr_tgt,
        )
        cursor.prev_source = curr_src
        cursor.prev_target = curr_tgt
        cursor.last_bar_time_utc = utc_bar
        if matched:
            cursor.last_fired_bar_utc = utc_bar
        return matched


def _match_condition(
    *,
    condition: AlertConditionType,
    prev_src: Decimal | None,
    prev_tgt: Decimal | None,
    curr_src: Decimal,
    curr_tgt: Decimal,
    wick_high: Decimal | None = None,
    wick_low: Decimal | None = None,
) -> bool:
    """Evaluate exact condition across `prev -> curr` (with optional bar wick touch)."""
    if condition == AlertConditionType.GREATER_THAN:
        if curr_src > curr_tgt:
            return True
        return wick_high is not None and wick_high > curr_tgt

    if condition == AlertConditionType.LESS_THAN:
        if curr_src < curr_tgt:
            return True
        return wick_low is not None and wick_low < curr_tgt

    # Crossing conditions compare against prior observation
    crossed_up = False
    crossed_down = False
    if prev_src is not None and prev_tgt is not None:
        was_below = prev_src < prev_tgt
        was_above = prev_src > prev_tgt
        hit_up = curr_src >= curr_tgt or (wick_high is not None and wick_high >= curr_tgt)
        hit_dn = curr_src <= curr_tgt or (wick_low is not None and wick_low <= curr_tgt)
        if was_below and hit_up:
            crossed_up = True
        if was_above and hit_dn:
            crossed_down = True
    elif wick_low is not None and wick_high is not None:
        # Unseeded single-bar intrabar range fallback (wick span bracketed target)
        if wick_low < curr_tgt <= wick_high and curr_src >= wick_low:
            crossed_up = curr_src >= curr_tgt or wick_high >= curr_tgt
        if wick_high > curr_tgt >= wick_low and curr_src <= wick_high:
            crossed_down = curr_src <= curr_tgt or wick_low <= curr_tgt

    if condition == AlertConditionType.CROSS_ABOVE:
        return crossed_up
    if condition == AlertConditionType.CROSS_BELOW:
        return crossed_down
    if condition == AlertConditionType.CROSSING:
        return crossed_up or crossed_down
    return False


class AlertEvaluatorEngine:
    """Stateful multi-rule alert evaluator for Replay and live OHLC/indicator bars."""

    def __init__(self) -> None:
        self._cursors: dict[str, AlertCursorState] = {}

    def invalidate_rule(self, rule_id: str) -> None:
        """Reset transient evaluation cursor when a rule is modified, deleted, or re-armed."""
        self._cursors.pop(rule_id, None)

    def clear_scope_cursors(self, rule_ids: list[str] | None = None) -> None:
        """Reset all cursors (or specific rules) cleanly on rewind/seek/reset."""
        if rule_ids is None:
            self._cursors.clear()
        else:
            for rid in rule_ids:
                self._cursors.pop(rid, None)

    def seed_rule(
        self,
        rule: AlertRuleSchema,
        *,
        source_value: Decimal,
        target_value: Decimal | None = None,
        bar_time_utc: datetime | None = None,
    ) -> None:
        """Seed baseline prior observation so the next revealed bar evaluates crosses cleanly."""
        tgt = (
            target_value
            if target_value is not None
            else parse_decimal_safe(rule.threshold)
        )
        if tgt is None:
            return
        self._cursors[rule.id] = AlertCursorState(
            prev_source=source_value,
            prev_target=tgt,
            last_bar_time_utc=ensure_utc(bar_time_utc) if bar_time_utc else None,
            last_fired_bar_utc=None,
        )

    def evaluate_bar(
        self,
        rules: list[AlertRuleSchema],
        *,
        bar_time_utc: datetime,
        open_px: float | Decimal,
        high_px: float | Decimal,
        low_px: float | Decimal,
        close_px: float | Decimal,
        forming: bool,
        indicator_values: dict[str, dict[str, float | None]] | None = None,
    ) -> tuple[list[AlertTriggerMatch], list[str]]:
        """
        Evaluate a list of rules against one revealed or forming candle in UTC.

        Returns `(matches, expired_rule_ids)`.
        """
        utc_bar = ensure_utc(bar_time_utc, assume_utc_if_naive=False)
        o_dec = parse_decimal_safe(open_px)
        h_dec = parse_decimal_safe(high_px)
        l_dec = parse_decimal_safe(low_px)
        c_dec = parse_decimal_safe(close_px)
        if o_dec is None or h_dec is None or l_dec is None or c_dec is None:
            return ([], [])

        ind_map = indicator_values or {}
        matches: list[AlertTriggerMatch] = []
        expired_ids: list[str] = []

        for rule in rules:
            if not rule.enabled:
                continue

            if rule.expires_at_utc is not None:
                exp = ensure_utc(rule.expires_at_utc, assume_utc_if_naive=False)
                if utc_bar >= exp:
                    expired_ids.append(rule.id)
                    continue

            # Once-per-bar-close alerts strictly ignore intra-bar forming updates
            is_close_only = rule.trigger_mode == AlertTriggerMode.ONCE_PER_BAR_CLOSE
            if is_close_only and forming:
                continue

            curr_src = _resolve_source_value(
                rule,
                o_dec=o_dec,
                h_dec=h_dec,
                l_dec=l_dec,
                c_dec=c_dec,
                ind_map=ind_map,
            )
            curr_tgt = _resolve_target_value(rule, ind_map=ind_map)
            if curr_src is None or curr_tgt is None:
                continue

            cursor = self._cursors.get(rule.id)
            if cursor is None:
                # Seed uninitialized price crossing rules from bar open when first seen cleanly
                seed_prev_src: Decimal | None = None
                seed_prev_tgt: Decimal | None = None
                if (
                    rule.source_kind == AlertSourceKind.PRICE
                    and rule.target_kind == AlertTargetKind.VALUE
                    and rule.condition
                    in (
                        AlertConditionType.CROSS_ABOVE,
                        AlertConditionType.CROSS_BELOW,
                        AlertConditionType.CROSSING,
                    )
                ):
                    seed_prev_src = o_dec
                    seed_prev_tgt = curr_tgt
                cursor = AlertCursorState(
                    prev_source=seed_prev_src,
                    prev_target=seed_prev_tgt,
                    last_bar_time_utc=None,
                    last_fired_bar_utc=rule.last_triggered_bar_utc,
                )
                self._cursors[rule.id] = cursor

            # Respect per-bar trigger gating
            if cursor.last_fired_bar_utc is not None and cursor.last_fired_bar_utc == utc_bar:
                cursor.prev_source = curr_src
                cursor.prev_target = curr_tgt
                cursor.last_bar_time_utc = utc_bar
                continue

            # Enable intrabar wick checking on price close alerts unless close-only mode selected
            use_wick = (
                rule.source_kind == AlertSourceKind.PRICE
                and rule.source_field == AlertPriceField.CLOSE
                and not is_close_only
            )
            matched = _match_condition(
                condition=rule.condition,
                prev_src=cursor.prev_source,
                prev_tgt=cursor.prev_target,
                curr_src=curr_src,
                curr_tgt=curr_tgt,
                wick_high=h_dec if use_wick else None,
                wick_low=l_dec if use_wick else None,
            )

            cursor.prev_source = curr_src
            cursor.prev_target = curr_tgt
            cursor.last_bar_time_utc = utc_bar

            if matched:
                cursor.last_fired_bar_utc = utc_bar
                reported_price = c_dec
                if (
                    use_wick
                    and rule.target_kind == AlertTargetKind.VALUE
                    and curr_tgt >= l_dec
                    and curr_tgt <= h_dec
                    and (
                        (
                            rule.condition == AlertConditionType.CROSS_ABOVE
                            and curr_src < curr_tgt
                        )
                        or (
                            rule.condition == AlertConditionType.CROSS_BELOW
                            and curr_src > curr_tgt
                        )
                    )
                ):
                    reported_price = curr_tgt

                matches.append(
                    AlertTriggerMatch(
                        rule=rule,
                        bar_time_utc=utc_bar,
                        trigger_price=reported_price,
                        source_value=reported_price if reported_price != c_dec else curr_src,
                        target_value=curr_tgt,
                    )
                )

        return (matches, expired_ids)


def _resolve_source_value(
    rule: AlertRuleSchema,
    *,
    o_dec: Decimal,
    h_dec: Decimal,
    l_dec: Decimal,
    c_dec: Decimal,
    ind_map: dict[str, dict[str, float | None]],
) -> Decimal | None:
    if rule.source_kind == AlertSourceKind.PRICE:
        return extract_candle_price(
            rule.source_field,
            open_px=o_dec,
            high_px=h_dec,
            low_px=l_dec,
            close_px=c_dec,
        )
    if not rule.source_indicator_id:
        return None
    outputs = ind_map.get(rule.source_indicator_id)
    if not outputs:
        return None
    key = rule.source_output_key or next(iter(outputs.keys()), "")
    if not key:
        return None
    return parse_decimal_safe(outputs.get(key))


def _resolve_target_value(
    rule: AlertRuleSchema,
    *,
    ind_map: dict[str, dict[str, float | None]],
) -> Decimal | None:
    if rule.target_kind == AlertTargetKind.VALUE:
        return parse_decimal_safe(rule.threshold)
    if not rule.target_indicator_id:
        return None
    outputs = ind_map.get(rule.target_indicator_id)
    if not outputs:
        return None
    key = rule.target_output_key or next(iter(outputs.keys()), "")
    if not key:
        return None
    return parse_decimal_safe(outputs.get(key))
