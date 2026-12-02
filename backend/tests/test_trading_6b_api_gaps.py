"""Focused tests covering Phase 6B small backend API & overlay settings additions."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from decimal import Decimal

import pyarrow as pa
import pyarrow.parquet as pq
from fastapi.testclient import TestClient

from app.core.timeframes import Timeframe, format_iso_utc
from app.db.repositories import DataCatalogRepository
from app.market.duckdb_store import PARQUET_ARROW_SCHEMA, DuckDBMarketStore
from app.providers.models import Bar, QualityBreakdown


def _seed_xau_replay(
    client: TestClient,
    auth_headers: dict[str, str],
    *,
    bars_count: int = 80,
) -> tuple[str, list[Bar]]:
    market_store: DuckDBMarketStore = client.app.state.duckdb  # type: ignore[attr-defined]
    catalog: DataCatalogRepository = client.app.state.catalog_repo  # type: ignore[attr-defined]

    start = datetime(2025, 2, 3, 8, 0, tzinfo=UTC)
    bars: list[Bar] = []
    for idx in range(bars_count):
        base = Decimal("2800.00") + Decimal(idx) * Decimal("0.30")
        o = base
        c = base + Decimal("0.20")
        bars.append(
            Bar(
                time_utc=start + timedelta(minutes=idx),
                open=float(o),
                high=float(max(o, c) + Decimal("0.60")),
                low=float(min(o, c) - Decimal("0.60")),
                close=float(c),
                volume=100.0,
                spread=30.0,
            )
        )

    src_id = "trd6b-xau"
    part_dir = market_store.resolution_dir("XAUUSD", Timeframe.M1) / "year=2025" / "month=02"
    part_dir.mkdir(parents=True, exist_ok=True)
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
        symbol="XAUUSD",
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
    start_res = client.post(
        "/api/v1/replay/start",
        headers=auth_headers,
        json={"symbol": "XAUUSD", "start_utc": (start + timedelta(minutes=10)).isoformat()},
    )
    assert start_res.status_code == 200
    replay_id = str(start_res.json()["state"]["replay_id"])

    attach_res = client.post(
        "/api/v1/trading/attach",
        headers=auth_headers,
        json={
            "replay_id": replay_id,
            "starting_balance": "10000.00",
            "currency": "USD",
            "leverage": 100,
            "spread": {"type": "data"},
        },
    )
    assert attach_res.status_code == 200
    return replay_id, bars


def test_chart_overlay_settings_roundtrip(
    client: TestClient,
    auth_headers: dict[str, str],
) -> None:
    """Persist and validate Phase 6B chart overlay display toggles in trading settings."""
    init = client.get("/api/v1/settings", headers=auth_headers)
    assert init.status_code == 200
    tr = init.json()["trading"]
    assert tr["chart_show_trade_lines"] is True
    assert tr["chart_trade_label_mode"] == "both"
    assert tr["chart_show_trade_markers"] is True
    assert tr["chart_show_pending_markers"] is False
    assert tr["chart_show_total_pnl_chip"] is False

    upd = client.put(
        "/api/v1/settings/trading",
        headers=auth_headers,
        json={
            "chart_show_trade_lines": False,
            "chart_trade_label_mode": "pips",
            "chart_show_trade_markers": False,
            "chart_show_pending_markers": True,
            "chart_show_total_pnl_chip": True,
        },
    )
    assert upd.status_code == 200
    tr2 = upd.json()["trading"]
    assert tr2["chart_show_trade_lines"] is False
    assert tr2["chart_trade_label_mode"] == "pips"
    assert tr2["chart_show_trade_markers"] is False
    assert tr2["chart_show_pending_markers"] is True
    assert tr2["chart_show_total_pnl_chip"] is True

    bad = client.put(
        "/api/v1/settings/trading",
        headers=auth_headers,
        json={"chart_trade_label_mode": "invalid"},
    )
    assert bad.status_code == 422


def test_pending_order_preview_position_tool_and_history_overlap(
    client: TestClient,
    auth_headers: dict[str, str],
) -> None:
    """Verify pending order edit preview, Long/Short position tool preview, and overlap query."""
    replay_id, bars = _seed_xau_replay(client, auth_headers)

    quote_res = client.get(f"/api/v1/trading/quote?replay_id={replay_id}", headers=auth_headers)
    assert quote_res.status_code == 200
    q = quote_res.json()
    ask = Decimal(q["ask"])

    # Place BUY LIMIT below ask
    limit_px = (ask - Decimal("5.00")).quantize(Decimal("0.01"))
    ord_res = client.post(
        "/api/v1/trading/orders",
        headers=auth_headers,
        json={
            "replay_id": replay_id,
            "symbol": "XAUUSD",
            "side": "buy",
            "order_type": "limit",
            "volume": "0.10",
            "price": str(limit_px),
            "sl": str(limit_px - Decimal("5.00")),
            "tp": str(limit_px + Decimal("10.00")),
        },
    )
    assert ord_res.status_code == 200
    order_id = ord_res.json()["order"]["id"]

    # Preview valid pending order price + SL drag
    new_px = limit_px + Decimal("1.00")
    pv_ok = client.post(
        "/api/v1/trading/preview",
        headers=auth_headers,
        json={
            "replay_id": replay_id,
            "order_id": order_id,
            "price": str(new_px),
            "sl": str(new_px - Decimal("4.00")),
            "tp": str(new_px + Decimal("8.00")),
        },
    )
    assert pv_ok.status_code == 200
    p_ok = pv_ok.json()
    assert p_ok["valid"] is True
    assert p_ok["action"] == "modify_order"
    assert Decimal(p_ok["pnl_at_sl"]) < Decimal("0")
    assert Decimal(p_ok["pnl_at_tp"]) > Decimal("0")
    assert p_ok["risk_reward_ratio"] == "2.00"

    # Wrong-side trigger price for BUY LIMIT (>= ask) -> invalid with rejection_reason
    pv_bad = client.post(
        "/api/v1/trading/preview",
        headers=auth_headers,
        json={
            "replay_id": replay_id,
            "order_id": order_id,
            "price": str(ask + Decimal("2.00")),
        },
    )
    assert pv_bad.status_code == 200
    p_bad = pv_bad.json()
    assert p_bad["valid"] is False
    assert p_bad["rejection_code"] == "INVALID_PRICE"
    assert p_bad["rejection_reason"]

    # Position planning tool default 2R calculation for LONG below market (limit)
    pt_default = client.post(
        "/api/v1/trading/position-tool-preview",
        headers=auth_headers,
        json={
            "replay_id": replay_id,
            "symbol": "XAUUSD",
            "side": "buy",
            "entry_price": str(ask - Decimal("4.00")),
            "risk_percent": "1",
        },
    )
    assert pt_default.status_code == 200
    ptd = pt_default.json()
    assert ptd["valid"] is True
    assert ptd["order_type"] == "limit"
    assert Decimal(ptd["suggested_volume"]) > Decimal("0")
    assert Decimal(ptd["entry_price"]) > Decimal(ptd["sl_price"])
    assert Decimal(ptd["tp_price"]) > Decimal(ptd["entry_price"])
    assert ptd["risk_reward_ratio"] == "2.00"

    # Position planning tool wrong-side SL reports invalid cleanly
    pt_wrong = client.post(
        "/api/v1/trading/position-tool-preview",
        headers=auth_headers,
        json={
            "replay_id": replay_id,
            "symbol": "XAUUSD",
            "side": "buy",
            "order_type": "limit",
            "entry_price": str(ask - Decimal("4.00")),
            "sl_price": str(ask - Decimal("1.00")),
            "tp_price": str(ask + Decimal("4.00")),
        },
    )
    assert pt_wrong.status_code == 200
    assert pt_wrong.json()["valid"] is False
    assert pt_wrong.json()["rejection_reason"]

    # Open market BUY, step 5 bars, close it, check window_overlap=true
    mkt = client.post(
        "/api/v1/trading/orders",
        headers=auth_headers,
        json={
            "replay_id": replay_id,
            "symbol": "XAUUSD",
            "side": "buy",
            "order_type": "market",
            "volume": "0.05",
        },
    )
    assert mkt.status_code == 200
    pos_id = mkt.json()["state"]["open_positions"][0]["id"]
    open_time_iso = mkt.json()["state"]["open_positions"][0]["open_time"]

    step_res = client.post(
        "/api/v1/replay/step",
        headers=auth_headers,
        json={"replay_id": replay_id, "steps": 5},
    )
    assert step_res.status_code == 200
    close_res = client.post(
        f"/api/v1/trading/positions/{pos_id}/close",
        headers=auth_headers,
        json={"replay_id": replay_id},
    )
    assert close_res.status_code == 200

    # Query narrow window ending 2 minutes after open_time (before close_time)
    open_dt = datetime.fromisoformat(open_time_iso.replace("Z", "+00:00"))
    win_start = format_iso_utc(bars[0].time_utc)
    win_end = format_iso_utc(open_dt + timedelta(minutes=2))

    hist_strict = client.get(
        f"/api/v1/trading/history?replay_id={replay_id}&start_utc={win_start}&end_utc={win_end}",
        headers=auth_headers,
    )
    assert hist_strict.status_code == 200
    assert hist_strict.json()["total_closed_positions"] == 0

    hist_overlap = client.get(
        f"/api/v1/trading/history?replay_id={replay_id}&start_utc={win_start}&end_utc={win_end}&window_overlap=true",
        headers=auth_headers,
    )
    assert hist_overlap.status_code == 200
    assert hist_overlap.json()["total_closed_positions"] == 1
