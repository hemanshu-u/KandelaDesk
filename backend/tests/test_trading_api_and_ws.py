"""REST API, WebSocket `trading.*`, error envelope, and concurrency tests (Phase 4C)."""

from __future__ import annotations

import asyncio
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from pathlib import Path

import httpx
import pyarrow as pa
import pyarrow.parquet as pq
from fastapi.testclient import TestClient

from app.core.config import Settings
from app.core.timeframes import Timeframe, format_iso_utc
from app.db.repositories import DataCatalogRepository
from app.main import create_app
from app.market.duckdb_store import PARQUET_ARROW_SCHEMA, DuckDBMarketStore
from app.providers.models import Bar, QualityBreakdown


def _seed_trading_fixture(client: TestClient, *, symbol: str = "XAUUSD") -> None:
    store: DuckDBMarketStore = client.app.state.duckdb  # type: ignore[attr-defined]
    catalog: DataCatalogRepository = client.app.state.catalog_repo  # type: ignore[attr-defined]

    t0 = datetime(2024, 6, 3, 12, 0, tzinfo=UTC)
    bars: list[Bar] = []
    for i in range(180):
        wave = (i % 20) * 0.25 if (i % 40) < 20 else (40 - (i % 40)) * 0.25
        base = 2300.0 + wave
        bars.append(
            Bar(
                time_utc=t0 + timedelta(minutes=i),
                open=round(base, 2),
                high=round(base + 0.80, 2),
                low=round(base - 0.80, 2),
                close=round(base + 0.20, 2),
                volume=25.0,
                spread=20.0,
            )
        )

    part_dir = store.resolution_dir(symbol, Timeframe.M1) / "year=2024" / "month=06"
    part_dir.mkdir(parents=True, exist_ok=True)
    src_id = "trd-1m"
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


def test_trading_routes_require_auth_and_preserve_error_codes(tmp_path: Path) -> None:
    """Every `/api/v1/trading` route requires auth and exposes EngineErrorCode."""
    settings = Settings(data_dir=tmp_path / "app_data", dev_mode=False)
    app = create_app(settings)
    headers = {"X-Kandela-Token": settings.auth_token}

    with TestClient(app) as client:
        assert client.get("/api/v1/trading/state").status_code == 401
        assert client.get("/api/v1/trading/quote").status_code == 401
        assert client.get("/api/v1/trading/events").status_code == 401
        assert client.get("/api/v1/trading/equity").status_code == 401
        assert client.get("/api/v1/trading/history").status_code == 401
        assert client.post("/api/v1/trading/attach", json={"replay_id": "x"}).status_code == 401
        assert client.post("/api/v1/trading/reset", json={}).status_code == 401
        assert client.post("/api/v1/trading/detach", json={}).status_code == 401
        assert client.post("/api/v1/trading/finish", json={}).status_code == 401
        assert (
            client.post(
                "/api/v1/trading/orders",
                json={"side": "buy", "order_type": "market", "volume": "0.10"},
            ).status_code
            == 401
        )
        assert client.patch("/api/v1/trading/orders/ord-1", json={}).status_code == 401
        assert client.delete("/api/v1/trading/orders/ord-1").status_code == 401
        assert (
            client.post("/api/v1/trading/orders/link", json={"order_ids": ["a", "b"]}).status_code
            == 401
        )
        assert client.post("/api/v1/trading/positions/pos-1/close", json={}).status_code == 401
        assert client.post("/api/v1/trading/positions/close-all", json={}).status_code == 401
        assert client.post("/api/v1/trading/positions/pos-1/reverse", json={}).status_code == 401
        assert client.patch("/api/v1/trading/positions/pos-1", json={}).status_code == 401
        assert client.delete("/api/v1/trading/positions/pos-1").status_code == 401
        assert client.post("/api/v1/trading/positions/pos-1/break-even", json={}).status_code == 401
        assert client.post("/api/v1/trading/preview", json={}).status_code == 401
        assert client.post("/api/v1/trading/risk-calc", json={}).status_code == 401

        _seed_trading_fixture(client)
        r_res = client.post(
            "/api/v1/replay/start",
            json={"symbol": "XAUUSD", "start_utc": "2024-06-03T12:10:00Z"},
            headers=headers,
        )
        rid = r_res.json()["state"]["replay_id"]

        attach_res = client.post(
            "/api/v1/trading/attach",
            json={
                "replay_id": rid,
                "starting_balance": "1000.00",
                "leverage": 100,
            },
            headers=headers,
        )
        assert attach_res.status_code == 200
        # Oversized order -> INSUFFICIENT_MARGIN passthrough in standard error envelope
        bad_margin = client.post(
            "/api/v1/trading/orders",
            json={"replay_id": rid, "side": "buy", "order_type": "market", "volume": "50.00"},
            headers=headers,
        )
        assert bad_margin.status_code == 409
        assert bad_margin.json()["error"]["code"] == "INSUFFICIENT_MARGIN"
        assert "request_id" in bad_margin.json()["error"]["details"]

        # Invalid SL side -> INVALID_STOP_LOSS (400)
        bad_sl = client.post(
            "/api/v1/trading/orders",
            json={
                "replay_id": rid,
                "side": "buy",
                "order_type": "market",
                "volume": "0.10",
                "sl": "9999.00",
            },
            headers=headers,
        )
        assert bad_sl.status_code == 400
        assert bad_sl.json()["error"]["code"] == "INVALID_STOP_LOSS"

        # Unknown position -> POSITION_NOT_FOUND (404)
        missing_pos = client.post(
            "/api/v1/trading/positions/pos-999999/close",
            json={"replay_id": rid},
            headers=headers,
        )
        assert missing_pos.status_code == 404
        assert missing_pos.json()["error"]["code"] == "POSITION_NOT_FOUND"


def test_trading_full_lifecycle_ws_seq_alignment_and_option_a_rewind(tmp_path: Path) -> None:
    """Tests full REST flow, preview/risk-calc/quote, OCO, playback seq sync, & Option A rewind."""
    settings = Settings(data_dir=tmp_path / "app_data", dev_mode=False)
    app = create_app(settings)
    headers = {"X-Kandela-Token": settings.auth_token}

    with TestClient(app) as client:
        _seed_trading_fixture(client)
        with client.websocket_connect(f"/ws?token={settings.auth_token}") as ws:
            start_body = client.post(
                "/api/v1/replay/start",
                json={
                    "symbol": "XAUUSD",
                    "start_utc": "2024-06-03T12:15:00Z",
                    "speed": 30.0,
                },
                headers=headers,
            ).json()
            rid = start_body["state"]["replay_id"]

            att = client.post(
                "/api/v1/trading/attach",
                json={
                    "replay_id": rid,
                    "starting_balance": "20000.00",
                    "leverage": 100,
                    "spread": {"type": "fixed", "amount": "0.30", "unit": "price"},
                    "commission": {"type": "fixed_per_lot", "amount": "5.00"},
                },
                headers=headers,
            ).json()
            assert att["status"] == "active"

            q = client.get(
                "/api/v1/trading/quote", params={"replay_id": rid}, headers=headers
            ).json()
            assert q["spread_price"] == "0.30"
            assert Decimal(q["ask"]) - Decimal(q["bid"]) == Decimal("0.30")

            rc = client.post(
                "/api/v1/trading/risk-calc",
                json={
                    "replay_id": rid,
                    "risk_percent": "1",
                    "sl_distance": "2.00",
                    "sl_unit": "price",
                },
                headers=headers,
            ).json()
            assert rc["suggested_volume"] == "1.00"

            prev = client.post(
                "/api/v1/trading/preview",
                json={
                    "replay_id": rid,
                    "side": "buy",
                    "order_type": "market",
                    "volume": "1.00",
                    "sl": str(Decimal(q["bid"]) - Decimal("2.00")),
                    "tp": str(Decimal(q["ask"]) + Decimal("4.00")),
                },
                headers=headers,
            ).json()
            assert prev["valid"] is True
            assert prev["estimated_open_commission"] == "5.00"

            # Open market position -> modify SL -> move break-even -> partial close -> reverse
            placed = client.post(
                "/api/v1/trading/orders",
                json={
                    "replay_id": rid,
                    "side": "buy",
                    "order_type": "market",
                    "volume": "0.60",
                    "sl": str(Decimal(q["bid"]) - Decimal("5.00")),
                    "tp": str(Decimal(q["ask"]) + Decimal("8.00")),
                },
                headers=headers,
            ).json()
            pid = placed["order"]["position_id"]

            # Place 2 pending orders, link OCO, modify one, cancel sibling
            lim = client.post(
                "/api/v1/trading/orders",
                json={
                    "replay_id": rid,
                    "side": "buy",
                    "order_type": "limit",
                    "volume": "0.10",
                    "price": str(Decimal(q["ask"]) - Decimal("3.00")),
                },
                headers=headers,
            ).json()["order"]
            stp = client.post(
                "/api/v1/trading/orders",
                json={
                    "replay_id": rid,
                    "side": "buy",
                    "order_type": "stop",
                    "volume": "0.10",
                    "price": str(Decimal(q["ask"]) + Decimal("3.00")),
                },
                headers=headers,
            ).json()["order"]
            assert (
                client.post(
                    "/api/v1/trading/orders/link",
                    json={"replay_id": rid, "order_ids": [lim["id"], stp["id"]]},
                    headers=headers,
                ).status_code
                == 200
            )
            assert (
                client.patch(
                    f"/api/v1/trading/orders/{lim['id']}",
                    json={"replay_id": rid, "price": str(Decimal(q["ask"]) - Decimal("4.00"))},
                    headers=headers,
                ).status_code
                == 200
            )
            assert (
                client.delete(
                    f"/api/v1/trading/orders/{stp['id']}",
                    params={"replay_id": rid},
                    headers=headers,
                ).status_code
                == 200
            )

            # Partial close then step forward 3 bars -> verify open_price margin & reverse
            part_res = client.post(
                f"/api/v1/trading/positions/{pid}/close",
                json={"replay_id": rid, "volume": "0.20"},
                headers=headers,
            )
            assert part_res.status_code == 200
            margin_after_part = part_res.json()["state"]["account"]["used_margin"]
            client.post(
                "/api/v1/replay/step",
                json={"replay_id": rid, "direction": "forward", "steps": 3},
                headers=headers,
            )
            st_after_steps = client.get(
                "/api/v1/trading/state", params={"replay_id": rid}, headers=headers
            ).json()
            assert st_after_steps["account"]["used_margin"] == margin_after_part
            assert (
                client.patch(
                    f"/api/v1/trading/positions/{pid}",
                    json={"replay_id": rid, "clear_tp": True},
                    headers=headers,
                ).status_code
                == 200
            )
            assert (
                client.post(
                    f"/api/v1/trading/positions/{pid}/reverse",
                    json={"replay_id": rid},
                    headers=headers,
                ).status_code
                == 200
            )
            st_before_play = client.get(
                "/api/v1/trading/state", params={"replay_id": rid}, headers=headers
            ).json()
            assert len(st_before_play["open_positions"]) == 1

            # Start continuous playback briefly & verify replay.tick seq == trading.update seq!
            client.post("/api/v1/replay/play", json={"replay_id": rid}, headers=headers)
            replay_seqs: list[int] = []
            trading_seqs: list[int] = []
            for _ in range(80):
                msg = ws.receive_json()
                ch = msg["channel"]
                if ch == "replay.tick":
                    replay_seqs.append(msg["payload"]["seq"])
                elif ch == "trading.update":
                    trading_seqs.append(msg["payload"]["seq"])
                if len(trading_seqs) >= 3:
                    break
            client.post("/api/v1/replay/pause", json={"replay_id": rid}, headers=headers)
            assert len(trading_seqs) >= 3
            for s in trading_seqs:
                assert s in replay_seqs

            # Option A rewind backward MUST succeed with open positions & emit trading.rewound
            rew = client.post(
                "/api/v1/replay/seek",
                json={"replay_id": rid, "target_utc": "2024-06-03T12:15:00Z"},
                headers=headers,
            )
            assert rew.status_code == 200

            # Drain WS until trading.rewound observed
            saw_rewound = False
            for _ in range(60):
                msg = ws.receive_json()
                if msg["channel"] == "trading.rewound":
                    saw_rewound = True
                    break
            assert saw_rewound is True

            # Verify events, equity, history, finish, reset, and detach
            evs = client.get(
                "/api/v1/trading/events", params={"replay_id": rid}, headers=headers
            ).json()
            assert evs["events"] and "bar_close_utc" in evs["events"][0]
            eq = client.get(
                "/api/v1/trading/equity", params={"replay_id": rid}, headers=headers
            ).json()
            assert eq["points"]
            fin = client.post(
                "/api/v1/trading/finish", json={"replay_id": rid}, headers=headers
            ).json()
            assert fin["status"] == "finished"
            rst = client.post(
                "/api/v1/trading/reset", json={"replay_id": rid}, headers=headers
            ).json()
            assert rst["status"] == "active"
            det = client.post(
                "/api/v1/trading/detach", json={"replay_id": rid}, headers=headers
            )
            assert det.status_code == 200


def test_concurrent_commands_during_playback_maintain_atomic_invariants(tmp_path: Path) -> None:
    """Concurrent HTTP trading commands during active playback maintain strict accounting."""
    settings = Settings(data_dir=tmp_path / "app_data", dev_mode=False)
    app = create_app(settings)
    headers = {"X-Kandela-Token": settings.auth_token}

    async def scenario() -> None:
        with TestClient(app) as sync_client:
            _seed_trading_fixture(sync_client)

        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as client:
            start_res = await client.post(
                "/api/v1/replay/start",
                json={"symbol": "XAUUSD", "speed": 60.0},
                headers=headers,
            )
            rid = start_res.json()["state"]["replay_id"]
            await client.post(
                "/api/v1/trading/attach",
                json={"replay_id": rid, "starting_balance": "50000.00"},
                headers=headers,
            )
            await client.post("/api/v1/replay/play", json={"replay_id": rid}, headers=headers)

            async def submit_orders() -> None:
                for idx in range(12):
                    await client.post(
                        "/api/v1/trading/orders",
                        json={
                            "replay_id": rid,
                            "side": "buy" if idx % 2 == 0 else "sell",
                            "order_type": "market",
                            "volume": "0.05",
                        },
                        headers=headers,
                    )
                    await asyncio.sleep(0.01)

            async def query_previews_and_states() -> None:
                for _ in range(15):
                    st = (
                        await client.get(
                            "/api/v1/trading/state", params={"replay_id": rid}, headers=headers
                        )
                    ).json()
                    acct = st["account"]
                    bal = Decimal(acct["balance"])
                    flt = Decimal(acct["floating_pnl"])
                    eq = Decimal(acct["equity"])
                    assert eq == bal + flt
                    await client.post(
                        "/api/v1/trading/preview",
                        json={
                            "replay_id": rid,
                            "side": "buy",
                            "order_type": "market",
                            "volume": "0.10",
                        },
                        headers=headers,
                    )
                    await asyncio.sleep(0.01)

            await asyncio.gather(submit_orders(), query_previews_and_states())
            await client.post("/api/v1/replay/pause", json={"replay_id": rid}, headers=headers)
            final_st = (
                await client.get(
                    "/api/v1/trading/state", params={"replay_id": rid}, headers=headers
                )
            ).json()
            assert Decimal(final_st["account"]["equity"]) == Decimal(
                final_st["account"]["balance"]
            ) + Decimal(final_st["account"]["floating_pnl"])
            await client.post("/api/v1/trading/detach", json={"replay_id": rid}, headers=headers)

    asyncio.run(scenario())
