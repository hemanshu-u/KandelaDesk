"""Backend tests for deleting closed trades: engine ledger reconciliation, rewind parity & API."""

from __future__ import annotations

import asyncio
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from tests.test_analytics_journal_api import _import_symbol, _write_csv
from tests.test_trading_runtime_rewind import Synthetic1MProvider

from app.core.config import Settings
from app.engine import (
    AccountConfig,
    AccountMode,
    ChallengeConfig,
    EngineBar,
    EngineError,
    EngineErrorCode,
    FixedPerLotCommission,
    FixedSlippage,
    FixedSpread,
    OrderSide,
    OrderType,
    SwapConfig,
    SwapRate,
    TradingEngineCore,
)
from app.instruments import Instrument, load_instrument_presets
from app.main import create_app
from app.replay import ReplayEngine
from app.trading import TradingCommandType, TradingRuntime


def _xau_inst() -> Instrument:
    for inst in load_instrument_presets():
        if inst.symbol == "XAUUSD":
            return inst
    raise RuntimeError("XAUUSD preset missing")


def _make_bar(t: datetime, o: str, h: str, low_px: str, c: str) -> EngineBar:
    return EngineBar.create(symbol="XAUUSD", time_utc=t, open=o, high=h, low=low_px, close=c)


def _run_sequence(*, include_middle_trade: bool) -> TradingEngineCore:
    inst = _xau_inst()
    cfg = AccountConfig(
        starting_balance=Decimal("10000.00"),
        currency="USD",
        leverage=100,
        mode=AccountMode.HEDGING,
        spread_model=FixedSpread(Decimal("0.20")),
        commission_model=FixedPerLotCommission(Decimal("7.00")),
        slippage_model=FixedSlippage(Decimal("0.05")),
        swap_config=SwapConfig(
            enabled=True,
            per_symbol={
                "XAUUSD": SwapRate(long_rate=Decimal("-2.50"), short_rate=Decimal("1.10"))
            },
        ),
        challenge=ChallengeConfig(enabled=True),
        equity_sample_interval_seconds=60,
    )
    eng = TradingEngineCore(config=cfg, instruments=[inst])
    t0 = datetime(2025, 2, 3, 21, 58, tzinfo=UTC)

    # Bar 0
    eng.process_bar(_make_bar(t0, "2800.00", "2801.00", "2799.00", "2800.50"))
    # Trade 1 (kept)
    o1 = eng.place_order(
        symbol="XAUUSD", side=OrderSide.BUY, order_type=OrderType.MARKET, volume=Decimal("0.10")
    )
    p1 = o1.position_id
    assert p1 is not None

    # Bar 1 -> close Trade 1
    eng.process_bar(
        _make_bar(t0 + timedelta(minutes=1), "2800.50", "2806.00", "2800.00", "2805.00")
    )
    assert eng.close_position(p1).ok

    # Bar 2 -> Trade 2 (the mistaken trade, held across midnight swap rollover!)
    eng.process_bar(
        _make_bar(t0 + timedelta(minutes=2), "2805.00", "2805.50", "2802.00", "2803.00")
    )
    p2: str | None = None
    if include_middle_trade:
        o2 = eng.place_order(
            symbol="XAUUSD", side=OrderSide.BUY, order_type=OrderType.MARKET, volume=Decimal("0.20")
        )
        p2 = o2.position_id
        assert p2 is not None

    # Bar 3 (crosses 22:00 UTC rollover -> charges swap on Trade 2 if open)
    eng.process_bar(
        _make_bar(t0 + timedelta(minutes=4), "2803.00", "2804.00", "2798.00", "2799.00")
    )
    if include_middle_trade and p2 is not None:
        assert eng.close_position(p2).ok

    # Bar 4 -> Trade 3 (kept) + an open Trade 4 (kept open)
    eng.process_bar(
        _make_bar(t0 + timedelta(minutes=6), "2799.00", "2802.00", "2798.50", "2801.50")
    )
    o3 = eng.place_order(
        symbol="XAUUSD", side=OrderSide.SELL, order_type=OrderType.MARKET, volume=Decimal("0.10")
    )
    p3 = o3.position_id
    assert p3 is not None

    eng.process_bar(
        _make_bar(t0 + timedelta(minutes=8), "2801.50", "2802.00", "2796.00", "2797.00")
    )
    assert eng.close_position(p3).ok

    # Still open Trade 4
    eng.place_order(
        symbol="XAUUSD", side=OrderSide.BUY, order_type=OrderType.MARKET, volume=Decimal("0.05")
    )
    eng.process_bar(
        _make_bar(t0 + timedelta(minutes=10), "2797.00", "2799.00", "2796.50", "2798.50")
    )
    return eng


def test_engine_delete_closed_position_reconciles_all_ledger_fields_and_preserves_ids() -> None:
    """Deleting a closed trade matches a clean baseline run without it, preserving IDs."""
    with_mistake = _run_sequence(include_middle_trade=True)
    clean_baseline = _run_sequence(include_middle_trade=False)

    closed_before = with_mistake.get_closed_positions()
    assert [p.id for p in closed_before] == ["pos-000001", "pos-000002", "pos-000003"]
    assert [p.id for p in with_mistake.get_open_positions()] == ["pos-000004"]

    deleted_pos, deleted_idx, _ev_times, _daily, _ambig = with_mistake.delete_closed_position(
        "pos-000002"
    )
    assert deleted_pos.id == "pos-000002"
    assert deleted_idx == 1

    # IDs of surviving trades stay untouched; next trade gets pos-000005.
    assert [p.id for p in with_mistake.get_closed_positions()] == ["pos-000001", "pos-000003"]
    assert [p.id for p in with_mistake.get_open_positions()] == ["pos-000004"]

    a_del = with_mistake.get_account_state()
    a_base = clean_baseline.get_account_state()
    assert a_del.balance == a_base.balance
    assert a_del.equity == a_base.equity
    assert a_del.realized_pnl == a_base.realized_pnl
    assert a_del.gross_realized_pnl == a_base.gross_realized_pnl
    assert a_del.net_realized_pnl == a_base.net_realized_pnl
    assert a_del.commission_total == a_base.commission_total
    assert a_del.swap_total == a_base.swap_total
    assert a_del.spread_cost_total == a_base.spread_cost_total
    assert a_del.slippage_cost_total == a_base.slippage_cost_total
    assert (
        with_mistake._ledger.closed_spread_cost_total
        == clean_baseline._ledger.closed_spread_cost_total
    )
    assert (
        with_mistake._ledger.closed_slippage_cost_total
        == clean_baseline._ledger.closed_slippage_cost_total
    )

    # Events for deleted position removed, trailing equity curve matches baseline balance/equity.
    assert all(ev.payload.get("position_id") != "pos-000002" for ev in with_mistake.get_events())
    assert with_mistake.get_equity_curve()[-1].balance == a_base.balance
    assert with_mistake.get_equity_curve()[-1].equity == a_base.equity

    # Guards: missing position & still-open position.
    with pytest.raises(EngineError) as exc_missing:
        with_mistake.delete_closed_position("pos-999999")
    assert exc_missing.value.code == EngineErrorCode.POSITION_NOT_FOUND

    with pytest.raises(EngineError) as exc_open:
        with_mistake.delete_closed_position("pos-000004")
    assert exc_open.value.code == EngineErrorCode.POSITION_NOT_CLOSED


def test_runtime_delete_closed_trade_survives_rewind_and_serialization() -> None:
    """Deleting a closed trade stays deleted across checkpoints, rewind & state round-trip."""

    async def _run() -> None:
        t0 = datetime(2025, 1, 6, 8, 0, tzinfo=UTC)
        inst = _xau_inst()
        provider = Synthetic1MProvider("XAUUSD", t0, 120)
        replay = await ReplayEngine.create(
            provider,
            "XAUUSD",
            start_utc=t0,
            instrument=inst,
        )
        cfg = AccountConfig(
            starting_balance=Decimal("10000.00"),
            currency="USD",
            leverage=100,
            mode=AccountMode.HEDGING,
            spread_model=FixedSpread(Decimal("0.20")),
            commission_model=FixedPerLotCommission(Decimal("5.00")),
        )
        rt = TradingRuntime.attach(
            replay_engine=replay,
            account_config=cfg,
            instruments=[_xau_inst()],
            checkpoint_bar_interval=5,
            checkpoint_cmd_interval=2,
        )

        # Trade 1: bars 1..4
        await replay.step_forward(steps=1)
        o1 = await rt.execute_command(
            TradingCommandType.PLACE_ORDER,
            {"symbol": "XAUUSD", "side": "buy", "order_type": "market", "volume": "0.10"},
        )
        await replay.step_forward(steps=3)
        await rt.execute_command(
            TradingCommandType.CLOSE_POSITION, {"position_id": o1.position_id}
        )

        # Trade 2 (mistaken): bars 6..14 (spans intermediate checkpoint at bar 10!)
        await replay.step_forward(steps=2)
        o2 = await rt.execute_command(
            TradingCommandType.PLACE_ORDER,
            {"symbol": "XAUUSD", "side": "buy", "order_type": "market", "volume": "0.20"},
        )
        await replay.step_forward(steps=8)
        await rt.execute_command(
            TradingCommandType.CLOSE_POSITION, {"position_id": o2.position_id}
        )

        # Trade 3: bars 16..24 (later checkpoints exist at bars 15, 20, 25)
        await replay.step_forward(steps=2)
        o3 = await rt.execute_command(
            TradingCommandType.PLACE_ORDER,
            {"symbol": "XAUUSD", "side": "sell", "order_type": "market", "volume": "0.10"},
        )
        await replay.step_forward(steps=8)
        await rt.execute_command(
            TradingCommandType.CLOSE_POSITION, {"position_id": o3.position_id}
        )
        await replay.step_forward(steps=4)

        assert [p.id for p in rt.engine.get_closed_positions()] == [
            "pos-000001",
            "pos-000002",
            "pos-000003",
        ]

        # Delete mistaken middle trade pos-000002
        await rt.delete_closed_position("pos-000002")
        assert [p.id for p in rt.engine.get_closed_positions()] == ["pos-000001", "pos-000003"]
        bal_after_delete = rt.engine.get_account_state().balance

        # Rewind back a few bars (after pos-000003): must remain deleted with exact IDs & balance
        await replay.seek(t0 + timedelta(minutes=26))
        assert [p.id for p in rt.engine.get_closed_positions()] == ["pos-000001", "pos-000003"]
        assert rt.engine.get_account_state().balance == bal_after_delete

        # Rewind between pos-000002 close (min 14) and pos-000003 open (min 16):
        # falls back cleanly across dropped in-trade checkpoint and stays deleted!
        await replay.seek(t0 + timedelta(minutes=15))
        assert [p.id for p in rt.engine.get_closed_positions()] == ["pos-000001"]

        # Re-serialize & restore, then verify rewind before Trade 2 open forgets tombstone cleanly
        dumped = rt.to_dict()
        rt2 = TradingRuntime.from_dict(dumped, replay_engine=replay)
        assert rt2.engine.get_closed_positions()[0].id == "pos-000001"
        await replay.seek(t0 + timedelta(minutes=2))
        assert rt2.engine.get_closed_positions() == []

    asyncio.run(_run())


def test_delete_closed_trade_api_analytics_journal_and_readonly_guards(tmp_path: Path) -> None:
    """DELETE /trading/positions/{id} reconciles session, analytics, journal & blocks ended."""
    token = "del-trade-secret"
    headers = {"Authorization": f"Bearer {token}"}
    data_dir = tmp_path / "appdata"
    csv_path = tmp_path / "xau_del.csv"
    t0 = datetime(2025, 3, 3, 8, 0, tzinfo=UTC)
    _write_csv(csv_path, t0, 120)

    app = create_app(Settings(data_dir=data_dir, auth_token=token), console_logging=False)
    with TestClient(app) as client:
        _import_symbol(client, headers, csv_path)

        start_iso = t0.isoformat()
        end_iso = (t0 + timedelta(minutes=100)).isoformat()
        s_resp = client.post(
            "/api/v1/sessions",
            headers=headers,
            json={
                "name": "Delete Trade Test",
                "strategy_name": "Scalp",
                "symbol": "XAUUSD",
                "date_range_start_utc": start_iso,
                "date_range_end_utc": end_iso,
                "replay_start_utc": start_iso,
                "timeframe": "1m",
                "starting_balance": "10000.00",
            },
        )
        assert s_resp.status_code in (200, 201), s_resp.text
        sid = s_resp.json()["session"]["id"]

        open_resp = client.post(f"/api/v1/sessions/{sid}/open", headers=headers)
        assert open_resp.status_code == 200
        rid = open_resp.json()["replay_state"]["state"]["replay_id"]

        # Place & close 2 trades, leaving a 3rd trade open
        for _ in range(2):
            assert (
                client.post(
                    "/api/v1/replay/step",
                    headers=headers,
                    json={"replay_id": rid, "direction": "forward", "steps": 2},
                ).status_code
                == 200
            )
            o_res = client.post(
                "/api/v1/trading/orders",
                headers=headers,
                json={
                    "replay_id": rid,
                    "symbol": "XAUUSD",
                    "side": "buy",
                    "order_type": "market",
                    "volume": "0.10",
                },
            )
            assert o_res.status_code == 200
            pid = o_res.json()["state"]["open_positions"][-1]["id"]
            assert (
                client.post(
                    "/api/v1/replay/step",
                    headers=headers,
                    json={"replay_id": rid, "direction": "forward", "steps": 2},
                ).status_code
                == 200
            )
            assert (
                client.post(
                    f"/api/v1/trading/positions/{pid}/close",
                    headers=headers,
                    json={"replay_id": rid},
                ).status_code
                == 200
            )

        # Open a 3rd trade and leave it open
        o3_res = client.post(
            "/api/v1/trading/orders",
            headers=headers,
            json={
                "replay_id": rid,
                "symbol": "XAUUSD",
                "side": "sell",
                "order_type": "market",
                "volume": "0.10",
            },
        )
        assert o3_res.status_code == 200
        open_pid = o3_res.json()["state"]["open_positions"][-1]["id"]

        # Deleting an open trade must fail with 409
        del_open = client.delete(
            f"/api/v1/trading/positions/{open_pid}",
            params={"replay_id": rid},
            headers=headers,
        )
        assert del_open.status_code == 409

        # Add a journal note to pos-000002 before deleting it
        assert (
            client.put(
                f"/api/v1/journal/sessions/{sid}/positions/pos-000002",
                headers=headers,
                json={"note": "Opened by mistake", "tags": ["mistake"]},
            ).status_code
            == 200
        )

        # Analytics sees 2 trades before deletion
        a_before = client.get(f"/api/v1/analytics/sessions/{sid}", headers=headers).json()
        assert a_before["summary"]["total_trades"] == 2

        # Delete closed trade pos-000002
        del_resp = client.delete(
            "/api/v1/trading/positions/pos-000002",
            params={"replay_id": rid},
            headers=headers,
        )
        assert del_resp.status_code == 200, del_resp.text
        del_payload = del_resp.json()
        assert del_payload["ok"] is True
        assert del_payload["position_ids"] == ["pos-000002"]

        # History shows only pos-000001 and exact remaining balance
        hist = client.get(
            "/api/v1/trading/history", params={"replay_id": rid}, headers=headers
        ).json()
        assert [p["id"] for p in hist["closed_positions"]] == ["pos-000001"]
        expected_bal = Decimal("10000.00") + Decimal(hist["totals"]["net_realized_pnl"])
        assert Decimal(del_payload["state"]["account"]["balance"]) == expected_bal

        # Analytics cache invalidated & sees 1 trade; journal note hidden
        a_after = client.get(f"/api/v1/analytics/sessions/{sid}", headers=headers).json()
        assert a_after["summary"]["total_trades"] == 1
        assert a_after["summary"]["net_pnl"] == hist["totals"]["net_realized_pnl"]

        j_list = client.get(f"/api/v1/journal/sessions/{sid}", headers=headers).json()
        assert all(entry["position_id"] != "pos-000002" for entry in j_list["entries"])

        # End session -> deleting any remaining closed trade is blocked by 409 read-only
        assert client.post(f"/api/v1/sessions/{sid}/end", headers=headers).status_code == 200
        del_ended = client.delete(
            "/api/v1/trading/positions/pos-000001",
            params={"replay_id": rid},
            headers=headers,
        )
        assert del_ended.status_code == 409
