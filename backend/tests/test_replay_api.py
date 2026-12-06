"""REST API and WebSocket tests for `/api/v1/replay/*`, `replay.*` WS frames, and look-ahead."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from pathlib import Path

import pyarrow as pa
import pyarrow.parquet as pq
from fastapi.testclient import TestClient

from app.core.config import Settings
from app.core.timeframes import Timeframe, format_iso_utc
from app.db.repositories import DataCatalogRepository
from app.main import create_app
from app.market.duckdb_store import PARQUET_ARROW_SCHEMA, DuckDBMarketStore
from app.providers.models import Bar, QualityBreakdown


def _seed_replay_fixture(client: TestClient, *, symbol: str = "XAUUSD") -> None:
    store: DuckDBMarketStore = client.app.state.duckdb  # type: ignore[attr-defined]
    catalog: DataCatalogRepository = client.app.state.catalog_repo  # type: ignore[attr-defined]

    # Segment 1: 90 minutes of 1m starting at 2024-06-03T12:00:00Z,
    # followed by a 15-minute data gap (13:30..13:45), then 1m (13:45..13:59),
    # then a 5m native segment starting at 14:00:00Z.
    t0 = datetime(2024, 6, 3, 12, 0, tzinfo=UTC)
    seg1_bars = [
        Bar(
            time_utc=t0 + timedelta(minutes=i),
            open=2300.0 + i * 0.1,
            high=2300.6 + i * 0.1,
            low=2299.6 + i * 0.1,
            close=2300.2 + i * 0.1,
            volume=15.0,
            spread=18.0,
        )
        for i in range(90)
    ]
    t_after_gap = datetime(2024, 6, 3, 13, 45, tzinfo=UTC)
    seg1_bars.extend(
        Bar(
            time_utc=t_after_gap + timedelta(minutes=i),
            open=2310.0 + i * 0.1,
            high=2310.6 + i * 0.1,
            low=2309.6 + i * 0.1,
            close=2310.2 + i * 0.1,
            volume=20.0,
            spread=18.0,
        )
        for i in range(15)
    )
    t_5m = datetime(2024, 6, 3, 14, 0, tzinfo=UTC)
    seg2_bars = [
        Bar(
            time_utc=t_5m + timedelta(minutes=5 * i),
            open=2320.0 + i * 0.5,
            high=2321.0 + i * 0.5,
            low=2319.5 + i * 0.5,
            close=2320.4 + i * 0.5,
            volume=40.0,
            spread=22.0,
        )
        for i in range(6)
    ]

    for res, src_id, prio, bars in (
        (Timeframe.M1, "rpl-1m", 200, seg1_bars),
        (Timeframe.M5, "rpl-5m", 150, seg2_bars),
    ):
        part_dir = store.resolution_dir(symbol, res) / "year=2024" / "month=06"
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
            priority=prio,
            row_count=len(bars),
            status="completed",
        )
        catalog.insert_segment(
            segment_id=f"seg-{src_id}",
            symbol=symbol,
            native_resolution=res,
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


def test_replay_routes_require_auth_and_validate_inputs(tmp_path: Path) -> None:
    settings = Settings(data_dir=tmp_path / "app_data", dev_mode=False)
    app = create_app(settings)
    headers = {"X-Kandela-Token": settings.auth_token}

    with TestClient(app) as client:
        # Every route rejects missing token cleanly with 401
        assert client.get("/api/v1/replay/state").status_code == 401
        assert client.get("/api/v1/replay/last-position?symbol=XAUUSD").status_code == 401
        assert client.post("/api/v1/replay/start", json={"symbol": "XAUUSD"}).status_code == 401
        assert client.post("/api/v1/replay/play", json={"replay_id": "x"}).status_code == 401
        assert client.post("/api/v1/replay/pause", json={"replay_id": "x"}).status_code == 401
        assert client.post("/api/v1/replay/step", json={"replay_id": "x"}).status_code == 401
        assert (
            client.post(
                "/api/v1/replay/seek",
                json={"replay_id": "x", "target_utc": "2024-06-03T12:00:00Z"},
            ).status_code
            == 401
        )
        assert (
            client.post("/api/v1/replay/speed", json={"replay_id": "x", "speed": 1}).status_code
            == 401
        )
        assert (
            client.post(
                "/api/v1/replay/step-unit",
                json={"replay_id": "x", "step_unit": "native"},
            ).status_code
            == 401
        )
        assert client.post("/api/v1/replay/stop", json={"replay_id": "x"}).status_code == 401

        _seed_replay_fixture(client, symbol="XAUUSD")

        # Unknown replay_id -> 404
        assert (
            client.post("/api/v1/replay/pause", json={"replay_id": "missing"}, headers=headers)
            .status_code
            == 404
        )
        # Invalid naive timestamp or speed
        bad_start = client.post(
            "/api/v1/replay/start",
            json={"symbol": "XAUUSD", "start_utc": "2024-06-03T12:00:00"},
            headers=headers,
        )
        assert bad_start.status_code == 422
        started = client.post(
            "/api/v1/replay/start",
            json={"symbol": "XAUUSD", "viewed_timeframe": "1H"},
            headers=headers,
        ).json()
        rid = started["state"]["replay_id"]
        assert (
            client.post(
                "/api/v1/replay/speed",
                json={"replay_id": rid, "speed": 7.5},
                headers=headers,
            ).status_code
            == 400
        )


def test_replay_lifecycle_tail_candle_gap_resume_and_ws_streaming(tmp_path: Path) -> None:
    settings = Settings(data_dir=tmp_path / "app_data", dev_mode=False)
    app = create_app(settings)
    headers = {"X-Kandela-Token": settings.auth_token}

    with TestClient(app) as client:
        _seed_replay_fixture(client, symbol="XAUUSD")

        with client.websocket_connect(f"/ws?token={settings.auth_token}") as ws:
            # Start replay at 12:10Z while viewing 1H (tail candle forming!)
            res_start = client.post(
                "/api/v1/replay/start",
                json={
                    "symbol": "XAUUSD",
                    "start_utc": "2024-06-03T12:10:00Z",
                    "viewed_timeframe": "1H",
                    "speed": 30.0,
                },
                headers=headers,
            )
            assert res_start.status_code == 200
            start_body = res_start.json()
            rid = start_body["state"]["replay_id"]
            assert start_body["tail_candle"] is not None
            assert start_body["tail_candle"]["forming"] is True
            assert start_body["tail_candle"]["close"] == 2301.2

            # Direct chart fetch with replay_id strictly hides anything >= 12:11Z
            chart_res = client.get(
                "/api/v1/chart/candles",
                params={"symbol": "XAUUSD", "timeframe": "1H", "replay_id": rid},
                headers=headers,
            ).json()
            assert chart_res["count"] == 1
            assert chart_res["forming"] == [True]
            assert chart_res["close"][0] == 2301.2

            # Step backward then forward cleanly
            back_res = client.post(
                "/api/v1/replay/step",
                json={"replay_id": rid, "direction": "backward", "steps": 1},
                headers=headers,
            ).json()
            assert back_res["state"]["cursor_utc"] == "2024-06-03T12:09:00Z"

            fwd_res = client.post(
                "/api/v1/replay/step",
                json={"replay_id": rid, "direction": "forward", "steps": 1},
                headers=headers,
            ).json()
            assert fwd_res["state"]["cursor_utc"] == "2024-06-03T12:10:00Z"

            # Seek into the data gap (13:35Z) -> snaps to 13:45Z cleanly
            seek_res = client.post(
                "/api/v1/replay/seek",
                json={"replay_id": rid, "target_utc": "2024-06-03T13:35:00Z"},
                headers=headers,
            ).json()
            assert seek_res["state"]["cursor_utc"] == "2024-06-03T13:45:00Z"
            assert seek_res["state"]["snap_notice"] is not None

            # Switch step_unit -> timeframe and play over the 1m -> 5m boundary & end-of-data via WS
            unit_res = client.post(
                "/api/v1/replay/step-unit",
                json={"replay_id": rid, "step_unit": "native", "viewed_timeframe": "1m"},
                headers=headers,
            )
            assert unit_res.status_code == 200

            play_res = client.post("/api/v1/replay/play", json={"replay_id": rid}, headers=headers)
            assert play_res.status_code == 200

            # Drain WS frames until playback reaches ended (~20 bars @ 30 bars/s < 1.2s)
            seen_channels: list[str] = []
            seen_events: list[str] = []
            seqs: list[int] = []
            for _ in range(80):
                msg = ws.receive_json()
                channel = msg["channel"]
                seen_channels.append(channel)
                if channel == "replay.tick":
                    seqs.append(msg["payload"]["seq"])
                elif channel == "replay.event":
                    ev_type = msg["payload"]["event"]["event_type"]
                    seen_events.append(ev_type)
                    if ev_type == "ended":
                        break
                elif channel == "replay.state" and msg["payload"]["state"]["status"] == "ended":
                    break

            assert "replay.tick" in seen_channels
            assert "replay.state" in seen_channels
            assert "resolution_changed" in seen_events
            assert seqs == sorted(seqs)

            # Stop session and verify last-position & resume=True round-trip
            client.post("/api/v1/replay/stop", json={"replay_id": rid}, headers=headers)
            pos_res = client.get(
                "/api/v1/replay/last-position",
                params={"symbol": "XAUUSD"},
                headers=headers,
            ).json()
            assert pos_res["position"] is not None

            resumed = client.post(
                "/api/v1/replay/start",
                json={"symbol": "XAUUSD", "resume": True},
                headers=headers,
            ).json()
            assert resumed["state"]["cursor_utc"] == pos_res["position"]["cursor_utc"]
            client.post(
                "/api/v1/replay/stop",
                json={"replay_id": resumed["state"]["replay_id"]},
                headers=headers,
            )
