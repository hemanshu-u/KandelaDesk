"""Deterministic JSON-driven scenario runner for TradingEngineCore."""

from __future__ import annotations

import json
from dataclasses import dataclass
from decimal import Decimal
from pathlib import Path
from typing import Any

from app.core.anchors import parse_daily_candle_anchor
from app.core.timeframes import parse_iso_utc
from app.engine.contracts import OrderSide, OrderType
from app.engine.costs import (
    MarginCallConfig,
    StopOutConfig,
    SwapConfig,
    commission_model_from_dict,
    slippage_model_from_dict,
)
from app.engine.engine import TradingEngineCore
from app.engine.errors import EngineError, EngineErrorCode
from app.engine.models import (
    AccountConfig,
    AccountMode,
    ActionResult,
    BreakEvenRule,
    CloseReason,
    DistanceUnit,
    EngineBar,
    IntrabarPolicy,
    MarginPriceBasis,
    Order,
    Position,
    TimeInForce,
    TrailingStopConfig,
    coerce_decimal,
)
from app.engine.pricing import spread_model_from_dict
from app.engine.risk import ChallengeConfig, RiskConfig
from app.instruments import Instrument, load_instrument_presets


@dataclass(frozen=True, slots=True)
class ScenarioResult:
    """Completed execution report for a JSON scenario file."""

    name: str
    description: str
    steps_executed: int
    engine: TradingEngineCore


_DECIMAL_ACCOUNT_KEYS = {
    "balance",
    "equity",
    "used_margin",
    "free_margin",
    "margin_level",
    "floating_pnl",
    "realized_pnl",
    "commission_total",
    "swap_total",
    "spread_cost_total",
    "slippage_cost_total",
    "gross_realized_pnl",
    "net_realized_pnl",
}
_DECIMAL_RECORD_KEYS = {
    "volume",
    "initial_volume",
    "price",
    "stop_price",
    "limit_price",
    "sl",
    "tp",
    "filled_volume",
    "filled_price",
    "open_price",
    "close_price",
    "realized_pnl",
    "floating_pnl",
    "margin",
    "commission",
    "swap",
    "spread_cost",
    "slippage",
    "slippage_cost",
    "gross_realized_pnl",
    "net_realized_pnl",
    "closed_spread_cost",
    "closed_slippage_cost",
}


def _resolve_instruments(raw_instruments: list[str | dict[str, Any]]) -> list[Instrument]:
    presets: dict[str, Instrument] | None = None
    resolved: list[Instrument] = []
    for entry in raw_instruments:
        if isinstance(entry, str):
            if presets is None:
                presets = {inst.symbol: inst for inst in load_instrument_presets()}
            inst = presets.get(entry.strip())
            if inst is None:
                raise EngineError(
                    EngineErrorCode.UNKNOWN_SYMBOL,
                    f"Scenario references unknown preset instrument {entry!r}.",
                )
            resolved.append(inst)
        else:
            resolved.append(Instrument.model_validate(entry))
    return resolved


def _resolve_order_id(
    step: dict[str, Any],
    order_refs: dict[str, str],
) -> str:
    if "order_id" in step:
        return str(step["order_id"])
    ref = str(step["order_ref"])
    if ref not in order_refs:
        raise AssertionError(f"Unknown scenario order_ref {ref!r}")
    return order_refs[ref]


def _resolve_position_id(
    step: dict[str, Any],
    engine: TradingEngineCore,
    order_refs: dict[str, str],
    pos_refs: dict[str, str],
) -> str:
    if "position_id" in step:
        return str(step["position_id"])
    if "position_ref" in step:
        ref = str(step["position_ref"])
        if ref not in pos_refs:
            raise AssertionError(f"Unknown scenario position_ref {ref!r}")
        return pos_refs[ref]
    if "order_ref" in step:
        oid = _resolve_order_id(step, order_refs)
        order = engine.get_order(oid)
        if order is None or order.position_id is None:
            raise AssertionError(f"Order {oid!r} has no associated position_id yet.")
        return order.position_id
    raise AssertionError(f"Step requires position_id, position_ref, or order_ref: {step}")


def _assert_field_matches(
    *,
    label: str,
    actual_value: Any,
    expected_value: Any,
    decimal_keys: set[str],
    field_key: str,
) -> None:
    if field_key in decimal_keys:
        if expected_value is None:
            assert actual_value is None, f"{label}.{field_key}: expected None, got {actual_value}"
            return
        exp_dec = coerce_decimal(expected_value, field_name=f"{label}.{field_key}")
        act_dec = (
            actual_value
            if isinstance(actual_value, Decimal)
            else coerce_decimal(actual_value, field_name=f"{label}.{field_key}")
        )
        assert act_dec == exp_dec, (
            f"{label}.{field_key}: expected {exp_dec}, got {act_dec}"
        )
        return

    actual_cmp = actual_value.value if hasattr(actual_value, "value") else actual_value
    assert actual_cmp == expected_value, (
        f"{label}.{field_key}: expected {expected_value!r}, got {actual_cmp!r}"
    )


def _assert_account(engine: TradingEngineCore, expected: dict[str, Any], context: str) -> None:
    acct = engine.get_account_state()
    for key, exp_val in expected.items():
        if not hasattr(acct, key):
            raise AssertionError(f"{context}: unknown AccountState field {key!r}")
        _assert_field_matches(
            label=f"{context}.account",
            actual_value=getattr(acct, key),
            expected_value=exp_val,
            decimal_keys=_DECIMAL_ACCOUNT_KEYS,
            field_key=key,
        )


def _assert_record_list(
    records: list[Order] | list[Position],
    expected_list: list[dict[str, Any]],
    *,
    label: str,
) -> None:
    assert len(records) == len(expected_list), (
        f"{label}: expected {len(expected_list)} items, got {len(records)}"
    )
    for idx, (rec, exp_dict) in enumerate(zip(records, expected_list, strict=True)):
        for key, exp_val in exp_dict.items():
            if not hasattr(rec, key):
                raise AssertionError(f"{label}[{idx}]: unknown field {key!r}")
            _assert_field_matches(
                label=f"{label}[{idx}]",
                actual_value=getattr(rec, key),
                expected_value=exp_val,
                decimal_keys=_DECIMAL_RECORD_KEYS,
                field_key=key,
            )


def _execute_step(
    *,
    step_idx: int,
    step: dict[str, Any],
    engine: TradingEngineCore,
    order_refs: dict[str, str],
    pos_refs: dict[str, str],
) -> None:
    op = str(step["op"])
    ctx = f"step[{step_idx}] ({op})"

    if op == "bar":
        engine.process_bar(
            EngineBar.create(
                symbol=str(step["symbol"]),
                time_utc=str(step["time_utc"]),
                open=step["open"],
                high=step["high"],
                low=step["low"],
                close=step["close"],
                spread=step.get("spread"),
            )
        )
        return

    if op == "place_order":
        raw_exp = step.get("expire_time")
        ts_cfg = (
            TrailingStopConfig.from_dict(step["trailing_stop"])
            if step.get("trailing_stop")
            else None
        )
        be_rule = (
            BreakEvenRule.from_dict(step["break_even"])
            if step.get("break_even")
            else None
        )
        order = engine.place_order(
            symbol=str(step["symbol"]),
            side=OrderSide(str(step["side"])),
            order_type=OrderType(str(step["order_type"])),
            volume=step["volume"],
            price=step.get("price"),
            stop_price=step.get("stop_price"),
            limit_price=step.get("limit_price"),
            sl=step.get("sl"),
            tp=step.get("tp"),
            time_in_force=TimeInForce(str(step.get("time_in_force", TimeInForce.GTC.value))),
            expire_time=parse_iso_utc(str(raw_exp)) if raw_exp else None,
            trailing_stop=ts_cfg,
            break_even=be_rule,
            tag=str(step.get("tag", "")),
            comment=str(step.get("comment", "")),
        )
        if "ref" in step:
            order_refs[str(step["ref"])] = order.id
            if order.position_id is not None:
                pos_refs[str(step["ref"])] = order.position_id
        if "expect_status" in step:
            assert order.status.value == step["expect_status"], (
                f"{ctx}: expected status {step['expect_status']!r}, "
                f"got {order.status.value!r} ({order.reject_reason})"
            )
        if "expect_reject_code" in step:
            code = order.reject_code.value if order.reject_code else None
            assert code == step["expect_reject_code"], (
                f"{ctx}: expected reject_code {step['expect_reject_code']!r}, got {code!r}"
            )
        return

    if op == "place_bracket":
        raw_exp = step.get("expire_time")
        order = engine.place_bracket(
            symbol=str(step["symbol"]),
            side=OrderSide(str(step["side"])),
            order_type=OrderType(str(step["order_type"])),
            volume=step["volume"],
            price=step.get("price"),
            stop_price=step.get("stop_price"),
            limit_price=step.get("limit_price"),
            sl=step["sl"],
            tp=step["tp"],
            time_in_force=TimeInForce(str(step.get("time_in_force", TimeInForce.GTC.value))),
            expire_time=parse_iso_utc(str(raw_exp)) if raw_exp else None,
            trailing_stop=(
                TrailingStopConfig.from_dict(step["trailing_stop"])
                if step.get("trailing_stop")
                else None
            ),
            break_even=(
                BreakEvenRule.from_dict(step["break_even"])
                if step.get("break_even")
                else None
            ),
            tag=str(step.get("tag", "")),
            comment=str(step.get("comment", "")),
        )
        if "ref" in step:
            order_refs[str(step["ref"])] = order.id
            if order.position_id is not None:
                pos_refs[str(step["ref"])] = order.position_id
        return

    res: ActionResult
    if op == "link_orders":
        oids = [_resolve_order_id({"order_ref": r}, order_refs) for r in step["order_refs"]]
        res = engine.link_orders(
            oids, cancel_on_manual_cancel=bool(step.get("cancel_on_manual_cancel", False))
        )
    elif op == "move_to_break_even":
        pid = _resolve_position_id(step, engine, order_refs, pos_refs)
        res = engine.move_to_break_even(
            pid,
            offset=step.get("offset", "0"),
            offset_unit=DistanceUnit(str(step.get("offset_unit", DistanceUnit.PRICE.value))),
            account_for_costs=bool(step.get("account_for_costs", False)),
        )
    elif op == "modify_order":
        oid = _resolve_order_id(step, order_refs)
        res = engine.modify_order(
            oid,
            price=step.get("price"),
            stop_price=step.get("stop_price"),
            limit_price=step.get("limit_price"),
            sl=step.get("sl"),
            tp=step.get("tp"),
            clear_sl=bool(step.get("clear_sl", False)),
            clear_tp=bool(step.get("clear_tp", False)),
        )
    elif op == "cancel_order":
        oid = _resolve_order_id(step, order_refs)
        res = engine.cancel_order(oid, reason=str(step.get("reason", "")))
    elif op == "modify_position":
        pid = _resolve_position_id(step, engine, order_refs, pos_refs)
        res = engine.modify_position(
            pid,
            sl=step.get("sl"),
            tp=step.get("tp"),
            clear_sl=bool(step.get("clear_sl", False)),
            clear_tp=bool(step.get("clear_tp", False)),
            trailing_stop=(
                TrailingStopConfig.from_dict(step["trailing_stop"])
                if step.get("trailing_stop")
                else None
            ),
            clear_trailing_stop=bool(step.get("clear_trailing_stop", False)),
            break_even=(
                BreakEvenRule.from_dict(step["break_even"])
                if step.get("break_even")
                else None
            ),
            clear_break_even=bool(step.get("clear_break_even", False)),
        )
    elif op == "close_position":
        pid = _resolve_position_id(step, engine, order_refs, pos_refs)
        res = engine.close_position(
            pid,
            volume=step.get("volume"),
            reason=CloseReason(str(step.get("reason", CloseReason.MANUAL.value))),
        )
    elif op == "reverse_position":
        pid = _resolve_position_id(step, engine, order_refs, pos_refs)
        res = engine.reverse_position(
            pid,
            sl=step.get("sl"),
            tp=step.get("tp"),
        )
        if res.ok and "new_ref" in step and len(res.position_ids) >= 2:
            pos_refs[str(step["new_ref"])] = res.position_ids[1]
    elif op == "close_all":
        res = engine.close_all(symbol=step.get("symbol"))
    elif op == "assert_step":
        if "account" in step:
            _assert_account(engine, step["account"], ctx)
        if "open_positions_count" in step:
            actual_open = len(engine.get_open_positions())
            assert actual_open == int(step["open_positions_count"]), (
                f"{ctx}: expected open_positions_count={step['open_positions_count']}, "
                f"got {actual_open}"
            )
        if "pending_orders_count" in step:
            actual_pend = len(engine.get_pending_orders())
            assert actual_pend == int(step["pending_orders_count"]), (
                f"{ctx}: expected pending_orders_count={step['pending_orders_count']}, "
                f"got {actual_pend}"
            )
        if "order_ref" in step and "order_fields" in step:
            oid = _resolve_order_id(step, order_refs)
            loaded = engine.get_order(oid)
            assert loaded is not None
            for k, v in step.get("order_fields", {}).items():
                _assert_field_matches(
                    label=f"{ctx}.order",
                    actual_value=getattr(loaded, k),
                    expected_value=v,
                    decimal_keys=_DECIMAL_RECORD_KEYS,
                    field_key=k,
                )
        if "position_fields" in step:
            pid = _resolve_position_id(step, engine, order_refs, pos_refs)
            loaded_p = engine.get_position(pid)
            assert loaded_p is not None
            for k, v in step.get("position_fields", {}).items():
                _assert_field_matches(
                    label=f"{ctx}.position",
                    actual_value=getattr(loaded_p, k),
                    expected_value=v,
                    decimal_keys=_DECIMAL_RECORD_KEYS,
                    field_key=k,
                )
        return
    else:
        raise AssertionError(f"Unknown scenario step operation {op!r} at {ctx}")

    if "expect_ok" in step:
        assert res.ok is bool(step["expect_ok"]), (
            f"{ctx}: expected ok={step['expect_ok']}, got ok={res.ok} "
            f"({res.error_code}: {res.error_message})"
        )
    if "expect_error_code" in step:
        code = res.error_code.value if res.error_code else None
        assert code == step["expect_error_code"], (
            f"{ctx}: expected error_code {step['expect_error_code']!r}, got {code!r}"
        )


def run_scenario(spec: dict[str, Any]) -> ScenarioResult:
    """Execute an in-memory JSON scenario dict and assert every expected post-condition."""
    acct_cfg = spec["account"]
    config = AccountConfig(
        starting_balance=coerce_decimal(
            acct_cfg["starting_balance"], field_name="starting_balance"
        ),
        currency=str(acct_cfg.get("currency", "USD")),
        leverage=int(acct_cfg.get("leverage", 100)),
        mode=AccountMode(str(acct_cfg.get("mode", AccountMode.HEDGING.value))),
        intrabar_policy=IntrabarPolicy(
            str(acct_cfg.get("intrabar_policy", IntrabarPolicy.PESSIMISTIC.value))
        ),
        conversion_rates={
            str(k): coerce_decimal(v, field_name=f"conversion_rates[{k}]")
            for k, v in acct_cfg.get("conversion_rates", {}).items()
        },
        spread_model=(
            spread_model_from_dict(acct_cfg["spread_model"])
            if acct_cfg.get("spread_model") is not None
            else None
        ),
        commission_model=(
            commission_model_from_dict(acct_cfg["commission_model"])
            if acct_cfg.get("commission_model") is not None
            else None
        ),
        slippage_model=(
            slippage_model_from_dict(acct_cfg["slippage_model"])
            if acct_cfg.get("slippage_model") is not None
            else None
        ),
        swap_config=(
            SwapConfig.from_dict(acct_cfg["swap_config"])
            if acct_cfg.get("swap_config") is not None
            else None
        ),
        margin_price_basis=MarginPriceBasis(
            str(acct_cfg.get("margin_price_basis", MarginPriceBasis.CURRENT_PRICE.value))
        ),
        margin_call=(
            MarginCallConfig.from_dict(acct_cfg["margin_call"])
            if acct_cfg.get("margin_call") is not None
            else None
        ),
        stop_out=(
            StopOutConfig.from_dict(acct_cfg["stop_out"])
            if acct_cfg.get("stop_out") is not None
            else None
        ),
        risk=(
            RiskConfig.from_dict(acct_cfg["risk"])
            if acct_cfg.get("risk") is not None
            else None
        ),
        challenge=(
            ChallengeConfig.from_dict(acct_cfg["challenge"])
            if acct_cfg.get("challenge") is not None
            else None
        ),
        daily_anchor=(
            parse_daily_candle_anchor(acct_cfg["daily_anchor"])
            if acct_cfg.get("daily_anchor") is not None
            else None
        ),
        default_trailing_stop=(
            TrailingStopConfig.from_dict(acct_cfg["default_trailing_stop"])
            if acct_cfg.get("default_trailing_stop") is not None
            else None
        ),
        default_break_even=(
            BreakEvenRule.from_dict(acct_cfg["default_break_even"])
            if acct_cfg.get("default_break_even") is not None
            else None
        ),
        label=str(acct_cfg.get("label", spec.get("name", ""))),
        equity_sample_interval_seconds=int(
            acct_cfg.get("equity_sample_interval_seconds", 3600)
        ),
    )
    instruments = _resolve_instruments(spec.get("instruments", []))
    engine = TradingEngineCore(config=config, instruments=instruments)

    order_refs: dict[str, str] = {}
    pos_refs: dict[str, str] = {}
    steps = list(spec.get("steps", []))
    for idx, step in enumerate(steps):
        _execute_step(
            step_idx=idx,
            step=step,
            engine=engine,
            order_refs=order_refs,
            pos_refs=pos_refs,
        )

    expect = spec.get("expect", {})
    if "account" in expect:
        _assert_account(engine, expect["account"], "final")
    if "open_positions_count" in expect:
        assert len(engine.get_open_positions()) == int(expect["open_positions_count"])
    if "closed_positions_count" in expect:
        assert len(engine.get_closed_positions()) == int(expect["closed_positions_count"])
    if "pending_orders_count" in expect:
        assert len(engine.get_pending_orders()) == int(expect["pending_orders_count"])
    if "open_positions" in expect:
        _assert_record_list(
            engine.get_open_positions(),
            expect["open_positions"],
            label="final.open_positions",
        )
    if "closed_positions" in expect:
        _assert_record_list(
            engine.get_closed_positions(),
            expect["closed_positions"],
            label="final.closed_positions",
        )
    if "orders" in expect:
        _assert_record_list(
            engine.get_orders(),
            expect["orders"],
            label="final.orders",
        )
    if "required_event_types" in expect:
        seen_types = {ev.type.value for ev in engine.get_events()}
        for required_type in expect["required_event_types"]:
            assert required_type in seen_types, (
                f"final.events: missing expected event type {required_type!r}"
            )
    events = engine.get_events()
    for seq_expected, ev in enumerate(events, start=1):
        assert ev.seq == seq_expected, f"Event seq gap at {seq_expected}: {ev.seq}"

    return ScenarioResult(
        name=str(spec.get("name", "unnamed")),
        description=str(spec.get("description", "")),
        steps_executed=len(steps),
        engine=engine,
    )


def run_scenario_file(path: Path) -> ScenarioResult:
    """Load and execute a scenario JSON file from disk."""
    raw = json.loads(path.read_text(encoding="utf-8"))
    return run_scenario(raw)
