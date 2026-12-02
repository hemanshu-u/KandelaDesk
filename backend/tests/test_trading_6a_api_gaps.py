"""Focused tests covering Phase 6A small backend API, settings, and session ticket gaps."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from decimal import Decimal
from typing import Any

import pyarrow as pa
import pyarrow.parquet as pq
from fastapi.testclient import TestClient

from app.core.timeframes import Timeframe, format_iso_utc
from app.db.repositories import DataCatalogRepository
from app.market.duckdb_store import PARQUET_ARROW_SCHEMA, DuckDBMarketStore
from app.providers.models import Bar, QualityBreakdown


def _seed_market_and_replay(
    client: TestClient,
    auth_headers: dict[str, str],
    *,
    symbol: str = "XAUUSD",
    bars_count: int = 120,
    start_replay: bool = True,
) -> tuple[str, list[Bar]]:
    market_store: DuckDBMarketStore = client.app.state.duckdb  # type: ignore[attr-defined]
    catalog: DataCatalogRepository = client.app.state.catalog_repo  # type: ignore[attr-defined]

    start = datetime(2025, 1, 6, 8, 0, tzinfo=UTC)
    base_start = Decimal("2650.00") if symbol == "XAUUSD" else Decimal("1.10000")
    step_sz = Decimal("0.20") if symbol == "XAUUSD" else Decimal("0.00020")
    wig_sz = Decimal("0.50") if symbol == "XAUUSD" else Decimal("0.00040")
    bars: list[Bar] = []
    for idx in range(bars_count):
        base = base_start + Decimal(idx) * step_sz
        o = base
        c = base + (step_sz if idx % 2 == 0 else -step_sz / Decimal("2"))
        hi = max(o, c) + wig_sz
        lo = min(o, c) - wig_sz
        bars.append(
            Bar(
                time_utc=start + timedelta(minutes=idx),
                open=float(o),
                high=float(hi),
                low=float(lo),
                close=float(c),
                volume=100.0,
                spread=25.0 if symbol == "XAUUSD" else 10.0,
            )
        )

    part_dir = market_store.resolution_dir(symbol, Timeframe.M1) / "year=2025" / "month=01"
    part_dir.mkdir(parents=True, exist_ok=True)
    src_id = f"trd6a-{symbol.lower()}"
    pq.write_table(
        pa.table(
            {
                "time_utc": [b.time_utc for b in bars],
                "open": [b.open for b in bars],
                "high": [b.high for b in bars],
                "low": [b.low for b in bars],
                "close": [b.close for b in bars],
                "volume": [b.volume for b in bars],
                "spread": [b.spread for b in bars],
                "bid_open": [None] * len(bars),
                "bid_high": [None] * len(bars),
                "bid_low": [None] * len(bars),
                "bid_close": [None] * len(bars),
                "ask_open": [None] * len(bars),
                "ask_high": [None] * len(bars),
                "ask_low": [None] * len(bars),
                "ask_close": [None] * len(bars),
                "source_id": [src_id] * len(bars),
                "is_active": [True] * len(bars),
            },
            schema=PARQUET_ARROW_SCHEMA,
        ),
        part_dir / f"part-{src_id}.parquet",
    )
    catalog.insert_source(
        source_id=src_id,
        name=src_id,
        file_path=f"/test/{src_id}.csv",
        file_hash=f"hash-{src_id}",
        imported_at=format_iso_utc(datetime(2026, 1, 1, tzinfo=UTC)),
        importer_version="1.0.0",
        original_timezone="UTC",
        priority=200,
        row_count=len(bars),
        status="completed",
    )
    catalog.insert_segment(
        segment_id=f"seg-{src_id}",
        symbol=symbol,
        native_resolution=Timeframe.M1,
        start_utc=bars[0].time_utc,
        end_utc=bars[-1].time_utc,
        row_count=len(bars),
        source_id=src_id,
        quality_breakdown=QualityBreakdown(
            integrity_score=35.0,
            completeness_score=30.0,
            consistency_score=20.0,
            richness_score=15.0,
            total_score=100.0,
            deductions=[],
        ),
        has_spread=True,
        spread_from_utc=bars[0].time_utc,
        has_volume=True,
        is_active=True,
    )

    if not start_replay:
        return "", bars
    res_start = client.post(
        "/api/v1/replay/start",
        headers=auth_headers,
        json={"symbol": symbol, "start_utc": (start + timedelta(minutes=20)).isoformat()},
    )
    assert res_start.status_code == 200
    return str(res_start.json()["state"]["replay_id"]), bars


def test_trading_6a_api_extensions_end_to_end(
    client: TestClient,
    auth_headers: dict[str, str],
) -> None:
    """Exercise current_price/pips, rules, sl-tp-convert, OCO link, bulk actions, and history."""
    replay_id, _ = _seed_market_and_replay(client, auth_headers, symbol="XAUUSD", bars_count=120)

    attach = client.post(
        "/api/v1/trading/attach",
        headers=auth_headers,
        json={
            "replay_id": replay_id,
            "starting_balance": "10000.00",
            "currency": "USD",
            "leverage": 100,
            "spread": {"type": "fixed", "amount": "0.25", "unit": "price"},
            "commission": {"type": "fixed_per_lot", "amount": "4.00"},
            "margin_call": {"enabled": True, "level": "1.20"},
            "stop_out": {"enabled": True, "level": "0.50"},
            "risk": {"max_daily_loss": "500.00", "max_open_positions": 5},
            "challenge": {"enabled": True, "profit_target": "1000.00", "min_trading_days": 2},
        },
    )
    assert attach.status_code == 200
    st = attach.json()
    assert st["rules"]["margin_call_enabled"] is True
    assert st["rules"]["margin_call_level"] == "1.20"
    assert st["rules"]["stop_out_level"] == "0.50"
    assert st["rules"]["risk"]["max_daily_loss"] == "500.00"
    assert st["rules"]["challenge"]["profit_target"] == "1000.00"

    # Two-way SL/TP conversion + R:R helper
    sl_money = client.post(
        "/api/v1/trading/sl-tp-convert",
        headers=auth_headers,
        json={
            "replay_id": replay_id,
            "symbol": "XAUUSD",
            "side": "buy",
            "order_type": "market",
            "volume": "0.10",
            "target": "sl",
            "input_unit": "money",
            "input_value": "100.00",
        },
    )
    assert sl_money.status_code == 200
    sl_data = sl_money.json()
    assert Decimal(sl_data["money"]) == Decimal("-100.00")
    assert Decimal(sl_data["percent_balance"]) == Decimal("1.00")
    assert Decimal(sl_data["price"]) < Decimal(sl_data["entry_price"])

    tp_rr = client.post(
        "/api/v1/trading/sl-tp-convert",
        headers=auth_headers,
        json={
            "replay_id": replay_id,
            "symbol": "XAUUSD",
            "side": "buy",
            "order_type": "market",
            "volume": "0.10",
            "target": "tp",
            "input_unit": "rr",
            "input_value": "2",
            "sl_price": sl_data["price"],
        },
    )
    assert tp_rr.status_code == 200
    tp_data = tp_rr.json()
    assert Decimal(tp_data["money"]) == Decimal("200.00")
    assert Decimal(tp_data["rr_multiple"]) == Decimal("2.00")

    # Place 2 market positions: winner (BUY as market rises) and loser (SELL as market rises)
    r_buy = client.post(
        "/api/v1/trading/orders",
        headers=auth_headers,
        json={
            "replay_id": replay_id,
            "side": "buy",
            "order_type": "market",
            "volume": "0.10",
            "sl": sl_data["price"],
            "tp": tp_data["price"],
        },
    )
    assert r_buy.status_code == 200
    r_sell = client.post(
        "/api/v1/trading/orders",
        headers=auth_headers,
        json={"replay_id": replay_id, "side": "sell", "order_type": "market", "volume": "0.10"},
    )
    assert r_sell.status_code == 200

    # Place two pending orders linked atomically as OCO on the second order
    q = client.get(
        "/api/v1/trading/quote", headers=auth_headers, params={"replay_id": replay_id}
    ).json()
    o1 = client.post(
        "/api/v1/trading/orders",
        headers=auth_headers,
        json={
            "replay_id": replay_id,
            "side": "buy",
            "order_type": "limit",
            "volume": "0.10",
            "price": str(Decimal(q["ask"]) - Decimal("20.00")),
        },
    )
    assert o1.status_code == 200
    o1_id = o1.json()["order"]["id"]

    # Preview OCO against market order should report OCO_CONFLICT cleanly
    bad_prev = client.post(
        "/api/v1/trading/preview",
        headers=auth_headers,
        json={
            "replay_id": replay_id,
            "side": "sell",
            "order_type": "market",
            "volume": "0.10",
            "oco_link_order_id": o1_id,
        },
    )
    assert bad_prev.status_code == 200
    assert bad_prev.json()["valid"] is False
    assert bad_prev.json()["rejection_code"] == "OCO_CONFLICT"

    o2 = client.post(
        "/api/v1/trading/orders",
        headers=auth_headers,
        json={
            "replay_id": replay_id,
            "side": "sell",
            "order_type": "limit",
            "volume": "0.10",
            "price": str(Decimal(q["bid"]) + Decimal("30.00")),
            "oco_link_order_id": o1_id,
        },
    )
    assert o2.status_code == 200
    assert o2.json()["order"]["oco_group_id"] is not None

    # Step forward 15 bars so BUY rises cleanly into profit & SELL drops into loss
    step_res = client.post(
        "/api/v1/replay/step",
        headers=auth_headers,
        json={"replay_id": replay_id, "direction": "forward", "steps": 15},
    )
    assert step_res.status_code == 200
    live = client.get(
        "/api/v1/trading/state", headers=auth_headers, params={"replay_id": replay_id}
    ).json()
    assert len(live["open_positions"]) == 2
    assert all(pos["current_price"] is not None for pos in live["open_positions"])
    assert all(pos["floating_pips"] is not None for pos in live["open_positions"])

    # Close losers only -> BUY stays open, SELL closes
    close_losers = client.post(
        "/api/v1/trading/positions/close-all",
        headers=auth_headers,
        json={"replay_id": replay_id, "filter": "losers"},
    )
    assert close_losers.status_code == 200
    assert len(close_losers.json()["position_ids"]) == 1
    assert len(close_losers.json()["state"]["open_positions"]) == 1

    # Close remaining winners
    close_win = client.post(
        "/api/v1/trading/positions/close-all",
        headers=auth_headers,
        json={"replay_id": replay_id, "filter": "winners"},
    )
    assert close_win.status_code == 200
    assert len(close_win.json()["state"]["open_positions"]) == 0

    # Cancel all resting pending orders
    cancel_all = client.post(
        "/api/v1/trading/orders/cancel-all",
        headers=auth_headers,
        json={"replay_id": replay_id},
    )
    assert cancel_all.status_code == 200
    assert len(cancel_all.json()["order_ids"]) == 2
    assert len(cancel_all.json()["state"]["pending_orders"]) == 0

    # Paged + sorted History with exact Decimal totals across full match set
    hist_page = client.get(
        "/api/v1/trading/history",
        headers=auth_headers,
        params={
            "replay_id": replay_id,
            "limit": 1,
            "offset": 0,
            "sort_by": "net_realized_pnl",
            "sort_desc": "true",
            "include_orders": "false",
        },
    )
    assert hist_page.status_code == 200
    h_json = hist_page.json()
    assert len(h_json["closed_positions"]) == 1
    assert h_json["total_closed_positions"] == 2
    assert h_json["orders"] == []
    assert h_json["total_orders"] == 4
    assert Decimal(h_json["totals"]["count"]) == Decimal("2")
    assert Decimal(h_json["closed_positions"][0]["net_realized_pnl"]) > Decimal("0")


def test_trading_settings_and_session_ticket_prefs_persistence(
    client: TestClient,
    auth_headers: dict[str, str],
) -> None:
    """Verify Trading settings validation & per-session ticket_prefs persistence across reopen."""
    initial = client.get("/api/v1/settings", headers=auth_headers)
    assert initial.status_code == 200
    tr = initial.json()["trading"]
    assert tr["one_click_trading"] is False
    assert tr["default_lot"] == "0.01"
    assert tr["sound_on_fill"] is False

    # Conflict with reserved replay key rejected
    bad_hk = client.put(
        "/api/v1/settings/trading",
        headers=auth_headers,
        json={"hotkeys": {"buy": "Space"}},
    )
    assert bad_hk.status_code == 400

    # Valid update persists across requests
    upd = client.put(
        "/api/v1/settings/trading",
        headers=auth_headers,
        json={
            "one_click_trading": True,
            "default_lot": "0.05",
            "sound_on_fill": True,
            "sound_volume": 0.45,
            "hotkeys": {"buy": "Alt+B", "sell": "Alt+S"},
        },
    )
    assert upd.status_code == 200
    assert upd.json()["trading"]["one_click_trading"] is True
    assert upd.json()["trading"]["default_lot"] == "0.05"
    assert upd.json()["trading"]["sound_on_fill"] is True
    assert upd.json()["trading"]["hotkeys"]["buy"] == "Alt+B"

    # Seed data & create/open session -> persist ticket_prefs -> close -> reopen -> verify restore
    _seed_market_and_replay(
        client, auth_headers, symbol="EURUSD", bars_count=120, start_replay=False
    )
    created = client.post(
        "/api/v1/sessions",
        headers=auth_headers,
        json={
            "name": "Prefs Test Session",
            "strategy_name": "Mean Reversion",
            "symbol": "EURUSD",
            "timeframe": "15m",
            "date_range_start_utc": "2025-01-06T08:00:00Z",
            "date_range_end_utc": "2025-01-06T09:50:00Z",
            "replay_start_utc": "2025-01-06T08:20:00Z",
            "starting_balance": "10000.00",
        },
    )
    assert created.status_code in (200, 201)
    sid = created.json()["session"]["id"]

    opened = client.post(f"/api/v1/sessions/{sid}/open", headers=auth_headers)
    assert opened.status_code == 200

    saved_prefs: dict[str, Any] = {
        "last_lot": "0.25",
        "sl_unit": "pips",
        "tp_unit": "rr",
        "risk_percent": "1.5",
    }
    put_cs = client.put(
        f"/api/v1/sessions/{sid}/chart-state",
        headers=auth_headers,
        json={"ticket_prefs": saved_prefs},
    )
    assert put_cs.status_code == 200
    assert put_cs.json()["chart_state"]["ticket_prefs"]["last_lot"] == "0.25"

    assert (
        client.post("/api/v1/sessions/close-active", headers=auth_headers).status_code == 200
    )
    reopened = client.post(f"/api/v1/sessions/{sid}/open", headers=auth_headers)
    assert reopened.status_code == 200
    assert reopened.json()["chart_state"]["ticket_prefs"] == saved_prefs
