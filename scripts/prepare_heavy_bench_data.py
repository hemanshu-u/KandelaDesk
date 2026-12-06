"""Prepare an isolated temp KANDELA_DATA_DIR with real APPDATA market data and a heavy benchmark session.

NEVER modifies %APPDATA%\\TradingAstra or %APPDATA%\\KandelaDesk! Clones SQLite catalog (clearing user personal sessions)
and copies market/*.parquet into `--target-dir`, then seeds the Phase 11 heavy chart fixture:
  - Symbol: XAUUSD (3.8M 1m bars preserved cleanly)
  - Range: 2025-01-01T00:00:00Z .. 2026-11-13T21:58:00Z (replay_start 2025-06-02T00:00:00Z)
  - Indicators: Volume, EMA (20), EMA (50), RSI (14)
  - Drawings: 300 persisted objects (150 trendlines, 150 rectangles)
  - Alerts: 200 persisted price alert rules
  - Trading state: 2,000 closed trades + 5 open positions + 5 pending orders
"""

from __future__ import annotations

import argparse
import os
import shutil
import sqlite3
import sys
import time
from datetime import UTC, datetime, timedelta
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
BACKEND_DIR = REPO_ROOT / "backend"
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from fastapi.testclient import TestClient

from app.core.config import Settings
from app.core.paths import resolve_paths
from app.main import create_app
from app.trading.models import CommandJournalEntry, TradingCommandType


def _copy_market_and_catalog(source_dir: Path, target_dir: Path) -> None:
    src_paths = resolve_paths(data_dir_override=source_dir)
    dst_paths = resolve_paths(data_dir_override=target_dir)
    if not src_paths.sqlite_path.exists():
        raise FileNotFoundError(f"Source SQLite not found: {src_paths.sqlite_path}")
    if not src_paths.market_dir.exists():
        raise FileNotFoundError(f"Source market dir not found: {src_paths.market_dir}")

    if target_dir.exists():
        shutil.rmtree(target_dir)
    dst_paths.ensure_exists()

    # Copy parquet partitions cleanly without touching source directory
    shutil.rmtree(dst_paths.market_dir)
    shutil.copytree(src_paths.market_dir, dst_paths.market_dir)

    # Consistent online backup of SQLite catalog via sqlite3.backup (handles WAL cleanly)
    src_conn = sqlite3.connect(f"{src_paths.sqlite_path.as_uri()}?mode=ro", uri=True)
    dst_conn = sqlite3.connect(dst_paths.sqlite_path)
    try:
        src_conn.backup(dst_conn)
    finally:
        src_conn.close()
        dst_conn.close()

    # Strip personal user sessions/annotations from isolated clone so only catalog + settings remain
    clean_conn = sqlite3.connect(dst_paths.sqlite_path)
    try:
        clean_conn.execute("PRAGMA foreign_keys = ON;")
        clean_conn.execute("DELETE FROM sessions;")
        clean_conn.execute("DELETE FROM chart_drawings WHERE scope_type = 'session';")
        clean_conn.execute("DELETE FROM chart_indicators WHERE scope_type = 'session';")
        clean_conn.execute("DELETE FROM alert_events WHERE scope_type = 'session';")
        clean_conn.execute("DELETE FROM alert_rules WHERE scope_type = 'session';")
        clean_conn.commit()
    finally:
        clean_conn.close()


def seed_heavy_fixture(target_dir: Path) -> dict[str, object]:
    t_start = time.perf_counter()
    print("[prep] creating TestClient...", flush=True)
    token = "phase11-bench-token"
    headers = {"Authorization": f"Bearer {token}"}
    settings = Settings(
        data_dir=target_dir,
        auth_token=token,
        dev_mode=False,
        log_level="WARNING",
    )
    app = create_app(settings, console_logging=False)

    with TestClient(app) as client:
        # 1. Create formal XAUUSD 1m session spanning 2025-01-01 .. 2026-11-13
        create_res = client.post(
            "/api/v1/sessions",
            headers=headers,
            json={
                "name": "Phase 11 Heavy Benchmark",
                "strategy_name": "BenchHeavy",
                "notes": "3.8M XAUUSD soak fixture",
                "tags": ["phase11", "benchmark"],
                "symbol": "XAUUSD",
                "date_range_start_utc": "2025-01-01T00:00:00Z",
                "date_range_end_utc": "2026-11-13T21:58:00Z",
                "replay_start_utc": "2025-06-02T00:00:00Z",
                "timeframe": "1m",
                "starting_balance": "1000000.00",
                "currency": "USD",
                "leverage": 100,
                "mode": "hedging",
                "intrabar_policy": "pessimistic",
                "margin_price_basis": "open_price",
            },
        )
        create_res.raise_for_status()
        session_id = create_res.json()["session"]["id"]

        open_res = client.post(f"/api/v1/sessions/{session_id}/open", headers=headers)
        open_res.raise_for_status()
        open_payload = open_res.json()
        replay_id = open_payload["replay_state"]["state"]["replay_id"]
        cur_bar = open_payload["replay_state"].get("tail_candle")
        if cur_bar is None:
            step_res = client.post(
                "/api/v1/replay/step",
                headers=headers,
                json={"replay_id": replay_id, "steps": 1},
            )
            step_res.raise_for_status()
            cur_bar = step_res.json().get("tail_candle")
        if cur_bar is None:
            q_res = client.get(f"/api/v1/trading/quote?replay_id={replay_id}", headers=headers)
            q_res.raise_for_status()
            current_price = float(q_res.json()["mark_price"])
        else:
            current_price = float(cur_bar["close"])

        print("[prep] session opened, creating indicators...", flush=True)
        ind_list = client.get(
            f"/api/v1/indicators?scope_type=session&session_id={session_id}&symbol=XAUUSD&seed_defaults=true",
            headers=headers,
        )
        ind_list.raise_for_status()
        for idx, (ind_type, name, period, color) in enumerate(
            [
                ("ema", "EMA 20", 20, "#38bdf8"),
                ("ema", "EMA 50", 50, "#f59e0b"),
                ("rsi", "RSI 14", 14, "#a855f7"),
            ],
            start=1,
        ):
            r = client.post(
                "/api/v1/indicators",
                headers=headers,
                json={
                    "scope_type": "session",
                    "session_id": session_id,
                    "symbol": "XAUUSD",
                    "indicator_type": ind_type,
                    "name": name,
                    "params": {"period": period, "source": "close"},
                    "styles": {"main": {"color": color, "width": 2}},
                    "visible": True,
                    "z_order": idx,
                },
            )
            r.raise_for_status()

        print("[prep] indicators created, batching 300 drawings...", flush=True)
        base_dt = datetime(2025, 6, 1, 18, 0, tzinfo=UTC)
        drawing_ops: list[dict[str, object]] = []
        for i in range(300):
            t1 = base_dt + timedelta(minutes=(i % 120) - 90)
            t2 = t1 + timedelta(minutes=8 + (i % 15))
            p1 = round(current_price - 15.0 + (i % 60) * 0.5, 2)
            p2 = round(p1 + (1.8 if i % 2 == 0 else -1.8), 2)
            tool_type = "trendline" if i % 2 == 0 else "rectangle"
            drawing_ops.append(
                {
                    "op": "upsert",
                    "create": {
                        "id": f"bench-draw-{i:04d}",
                        "scope_type": "session",
                        "session_id": session_id,
                        "symbol": "XAUUSD",
                        "tool_type": tool_type,
                        "name": f"Draw #{i}",
                        "anchors": [
                            {"time_utc": t1.strftime("%Y-%m-%dT%H:%M:%SZ"), "price": f"{p1:.2f}"},
                            {"time_utc": t2.strftime("%Y-%m-%dT%H:%M:%SZ"), "price": f"{p2:.2f}"},
                        ],
                        "props": {
                            "color": "#38bdf8" if i % 2 == 0 else "#ef4444",
                            "fillColor": "#ef4444",
                            "fillOpacity": 0.14,
                            "width": 1,
                            "dash": "solid",
                        },
                        "z_order": i,
                    },
                }
            )
        batch_res = client.post(
            "/api/v1/drawings/batch",
            headers=headers,
            json={
                "scope_type": "session",
                "session_id": session_id,
                "symbol": "XAUUSD",
                "ops": drawing_ops,
            },
        )
        batch_res.raise_for_status()

        print("[prep] 300 drawings seeded, creating 200 alerts...", flush=True)
        for i in range(200):
            above = i % 2 == 0
            offset = 40.0 + i * 0.5 if i >= 2 else (8.0 if above else -8.0)
            thresh = round(current_price + (offset if above else -offset), 2)
            ar = client.post(
                "/api/v1/alerts",
                headers=headers,
                json={
                    "scope_type": "session",
                    "session_id": session_id,
                    "symbol": "XAUUSD",
                    "name": f"Bench Alert {i:03d}",
                    "source_kind": "price",
                    "source_field": "close",
                    "condition": "cross_above" if above else "cross_below",
                    "target_kind": "value",
                    "threshold": f"{thresh:.2f}",
                    "timeframe": "current",
                    "trigger_mode": "once_only",
                    "enabled": True,
                    "sound_enabled": False,
                    "desktop_notification": False,
                    "popup_toast": False,
                    "seed_price": f"{current_price:.2f}",
                },
            )
            ar.raise_for_status()

        print("[prep] 200 alerts created, executing 2,000 closed trades via engine...", flush=True)
        rt = app.state.session_manager._trading_manager.get_runtime(replay_id)
        eng_snap = rt._replay_engine.snapshot()
        batches = 40
        per_batch = 50
        for b in range(batches):
            side = "buy" if (b % 2 == 0) else "sell"
            place_params = {
                "symbol": "XAUUSD",
                "side": side,
                "order_type": "market",
                "volume": "0.01",
            }
            for _ in range(per_batch):
                prev_open = {p.id for p in rt._engine._open_positions}
                rt._apply_engine_command(TradingCommandType.PLACE_ORDER, place_params)
                rt._journal.append(
                    CommandJournalEntry(
                        journal_seq=rt._next_journal_seq,
                        cursor_utc=eng_snap.cursor_utc,
                        bar_close_utc=eng_snap.replay_time_utc,
                        symbol="XAUUSD",
                        command_type=TradingCommandType.PLACE_ORDER,
                        params=dict(place_params),
                    )
                )
                rt._next_journal_seq += 1
                rt._sync_excursions_after_command(prev_open_ids=prev_open)
            close_params = {"filter": "all"}
            prev_open = {p.id for p in rt._engine._open_positions}
            rt._apply_engine_command(TradingCommandType.CLOSE_ALL, close_params)
            rt._journal.append(
                CommandJournalEntry(
                    journal_seq=rt._next_journal_seq,
                    cursor_utc=eng_snap.cursor_utc,
                    bar_close_utc=eng_snap.replay_time_utc,
                    symbol="XAUUSD",
                    command_type=TradingCommandType.CLOSE_ALL,
                    params=dict(close_params),
                )
            )
            rt._next_journal_seq += 1
            rt._sync_excursions_after_command(prev_open_ids=prev_open)
        rt._bump_runtime_seq()
        rt._capture_checkpoint(
            cursor_utc=eng_snap.cursor_utc,
            bar_close_utc=eng_snap.replay_time_utc,
        )
        print("[prep] seeded 2,000 closed trades, stepping 5 bars...", flush=True)
        client.post(
            "/api/v1/replay/step",
            headers=headers,
            json={"replay_id": replay_id, "steps": 5},
        ).raise_for_status()

        # Read updated close after stepping bars
        st_res = client.get(f"/api/v1/replay/state?replay_id={replay_id}", headers=headers)
        st_res.raise_for_status()
        tail_bar = st_res.json().get("tail_candle")
        if tail_bar is not None:
            latest_price = float(tail_bar["close"])
        else:
            q_res = client.get(f"/api/v1/trading/quote?replay_id={replay_id}", headers=headers)
            q_res.raise_for_status()
            latest_price = float(q_res.json()["mark_price"])

        # 6. Leave 5 open positions and 5 pending orders cleanly active
        for k in range(5):
            client.post(
                "/api/v1/trading/orders",
                headers=headers,
                json={
                    "replay_id": replay_id,
                    "symbol": "XAUUSD",
                    "side": "buy" if k % 2 == 0 else "sell",
                    "order_type": "market",
                    "volume": "0.02",
                    "sl": f"{latest_price - (80.0 if k % 2 == 0 else -80.0):.2f}",
                    "tp": f"{latest_price + (120.0 if k % 2 == 0 else -120.0):.2f}",
                },
            ).raise_for_status()

        for k in range(5):
            is_buy = k % 2 == 0
            limit_p = round(latest_price + (-45.0 - k * 2.0 if is_buy else 45.0 + k * 2.0), 2)
            client.post(
                "/api/v1/trading/orders",
                headers=headers,
                json={
                    "replay_id": replay_id,
                    "symbol": "XAUUSD",
                    "side": "buy" if is_buy else "sell",
                    "order_type": "limit",
                    "volume": "0.01",
                    "price": f"{limit_p:.2f}",
                    "sl": f"{limit_p + (-10.0 if is_buy else 10.0):.2f}",
                    "tp": f"{limit_p + (20.0 if is_buy else -20.0):.2f}",
                },
            ).raise_for_status()

        t_state = client.get(f"/api/v1/trading/state?replay_id={replay_id}", headers=headers).json()
        hist = client.get(
            f"/api/v1/trading/history?replay_id={replay_id}&limit=1", headers=headers
        ).json()

        client.post(f"/api/v1/sessions/{session_id}/pause", headers=headers).raise_for_status()
        client.post(f"/api/v1/sessions/{session_id}/save", headers=headers).raise_for_status()
        client.put(
            "/api/v1/settings/workspace",
            headers=headers,
            json={"tour_completed": True, "watchlist_open": False},
        ).raise_for_status()

    elapsed_s = round(time.perf_counter() - t_start, 2)
    return {
        "session_id": session_id,
        "drawings": 300,
        "alerts": 200,
        "indicators": 4,
        "open_positions": len(t_state["open_positions"]),
        "pending_orders": len(t_state["pending_orders"]),
        "closed_trades": hist.get("total_count", hist.get("total", hist.get("totals", {}).get("count", 0))),
        "seed_seconds": elapsed_s,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Prepare isolated Phase 11 benchmark fixture.")
    parser.add_argument(
        "--source-dir",
        type=Path,
        default=(
            Path(os.environ.get("APPDATA", "")) / "KandelaDesk"
            if (Path(os.environ.get("APPDATA", "")) / "KandelaDesk").exists()
            else Path(os.environ.get("APPDATA", "")) / "TradingAstra"
        ),
        help="Read-only source directory containing real imported Parquet & DB.",
    )
    parser.add_argument(
        "--target-dir",
        type=Path,
        required=True,
        help="Clean temporary output KANDELA_DATA_DIR.",
    )
    args = parser.parse_args()
    _copy_market_and_catalog(args.source_dir, args.target_dir)
    summary = seed_heavy_fixture(args.target_dir)
    print("PREPARED_FIXTURE:", summary)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
