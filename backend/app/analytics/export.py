"""Streamed CSV and JSON report generators for Phase 10 exports."""

from __future__ import annotations

import csv
import io
import json
from collections.abc import Iterator
from datetime import datetime
from decimal import Decimal
from typing import Any
from zoneinfo import ZoneInfo

from app.analytics.metrics import HUNDRED, ZERO, q2s
from app.analytics.models import (
    FastEquityPoint,
    FastTrade,
    SessionAnalyticsResponse,
)
from app.core.timeframes import format_iso_utc
from app.journal.models import JournalListResponse


def _fmt_display(dt: datetime, tz: ZoneInfo) -> str:
    return dt.astimezone(tz).strftime("%Y-%m-%d %H:%M:%S %Z")


def iter_trades_csv_chunks(
    *,
    session_id: str,
    trades: list[FastTrade],
    journal: JournalListResponse,
    display_timezone: str,
    chunk_rows: int = 250,
) -> Iterator[bytes]:
    """Stream ALL closed trades with exact Decimal strings and joined journal notes."""
    tz = ZoneInfo(display_timezone)
    entry_map = {e.position_id: e for e in journal.entries}
    sorted_trades = sorted(trades, key=lambda t: (t.close_time_utc, t.position_id))

    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(
        [
            "session_id",
            "position_id",
            "symbol",
            "side",
            "volume",
            "open_time_utc",
            "open_time_display",
            "close_time_utc",
            "close_time_display",
            "open_price",
            "close_price",
            "gross_pnl",
            "commission",
            "swap",
            "spread_cost",
            "slippage_cost",
            "net_pnl",
            "close_reason",
            "r_multiple",
            "mae_money",
            "mfe_money",
            "ambiguous",
            "journal_setup",
            "journal_emotion",
            "journal_confidence",
            "journal_tags",
            "journal_mistakes",
            "journal_note",
        ]
    )
    yield buf.getvalue().encode("utf-8")
    buf.seek(0)
    buf.truncate(0)

    count_in_buf = 0
    for t in sorted_trades:
        j = entry_map.get(t.position_id)
        writer.writerow(
            [
                session_id,
                t.position_id,
                t.symbol,
                t.side,
                str(t.volume),
                format_iso_utc(t.open_time_utc),
                _fmt_display(t.open_time_utc, tz),
                format_iso_utc(t.close_time_utc),
                _fmt_display(t.close_time_utc, tz),
                str(t.open_price),
                str(t.close_price),
                str(t.gross_pnl),
                str(t.commission),
                str(t.swap),
                str(t.spread_cost),
                str(t.slippage_cost),
                str(t.net_pnl),
                t.close_reason,
                str(t.r_multiple) if t.r_multiple is not None else "",
                str(t.mae_money) if t.mae_money is not None else "",
                str(t.mfe_money) if t.mfe_money is not None else "",
                "true" if t.ambiguous else "false",
                j.setup_label if j else "",
                j.emotion if j else "",
                str(j.confidence_rating) if (j and j.confidence_rating is not None) else "",
                ";".join(j.tags) if j else "",
                ";".join(j.mistakes) if j else "",
                j.note if j else "",
            ]
        )
        count_in_buf += 1
        if count_in_buf >= chunk_rows:
            yield buf.getvalue().encode("utf-8")
            buf.seek(0)
            buf.truncate(0)
            count_in_buf = 0

    if count_in_buf > 0:
        yield buf.getvalue().encode("utf-8")


def iter_equity_csv_chunks(
    *,
    session_id: str,
    equity_points: list[FastEquityPoint],
    starting_balance: Decimal,
    display_timezone: str,
    chunk_rows: int = 500,
) -> Iterator[bytes]:
    """Stream exact equity, balance, drawdown, and return percent series as CSV."""
    tz = ZoneInfo(display_timezone)
    sorted_eq = sorted(equity_points, key=lambda p: p.time_utc)

    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(
        [
            "session_id",
            "point_index",
            "time_utc",
            "time_display",
            "balance",
            "equity",
            "drawdown_money",
            "drawdown_percent",
            "return_percent",
        ]
    )
    yield buf.getvalue().encode("utf-8")
    buf.seek(0)
    buf.truncate(0)

    peak = starting_balance
    count_in_buf = 0
    for idx, pt in enumerate(sorted_eq):
        if pt.equity > peak:
            peak = pt.equity
        dd_m = peak - pt.equity if peak > pt.equity else ZERO
        dd_p = (dd_m * HUNDRED) / peak if peak > ZERO else ZERO
        ret_p = (
            ((pt.equity - starting_balance) * HUNDRED) / starting_balance
            if starting_balance > ZERO
            else ZERO
        )
        writer.writerow(
            [
                session_id,
                idx,
                format_iso_utc(pt.time_utc),
                _fmt_display(pt.time_utc, tz),
                str(pt.balance),
                str(pt.equity),
                q2s(dd_m),
                q2s(dd_p),
                q2s(ret_p),
            ]
        )
        count_in_buf += 1
        if count_in_buf >= chunk_rows:
            yield buf.getvalue().encode("utf-8")
            buf.seek(0)
            buf.truncate(0)
            count_in_buf = 0

    if count_in_buf > 0:
        yield buf.getvalue().encode("utf-8")


def build_full_results_json_dict(
    *,
    analytics: SessionAnalyticsResponse,
    trades: list[FastTrade],
    journal: JournalListResponse,
) -> dict[str, Any]:
    """Assemble complete JSON report containing analytics, ALL closed trades & journals."""
    return {
        "schema_version": 1,
        "analytics": analytics.model_dump(mode="json"),
        "trades": [
            {
                "position_id": t.position_id,
                "symbol": t.symbol,
                "side": t.side,
                "volume": str(t.volume),
                "open_time_utc": format_iso_utc(t.open_time_utc),
                "close_time_utc": format_iso_utc(t.close_time_utc),
                "open_price": str(t.open_price),
                "close_price": str(t.close_price),
                "gross_pnl": str(t.gross_pnl),
                "commission": str(t.commission),
                "swap": str(t.swap),
                "spread_cost": str(t.spread_cost),
                "slippage_cost": str(t.slippage_cost),
                "net_pnl": str(t.net_pnl),
                "close_reason": t.close_reason,
                "r_multiple": str(t.r_multiple) if t.r_multiple is not None else None,
                "mae_money": str(t.mae_money) if t.mae_money is not None else None,
                "mfe_money": str(t.mfe_money) if t.mfe_money is not None else None,
                "ambiguous": t.ambiguous,
            }
            for t in sorted(trades, key=lambda x: (x.close_time_utc, x.position_id))
        ],
        "journal": journal.model_dump(mode="json"),
    }


def serialize_full_results_json(
    *,
    analytics: SessionAnalyticsResponse,
    trades: list[FastTrade],
    journal: JournalListResponse,
) -> bytes:
    """Serialize full export JSON bundle cleanly."""
    payload = build_full_results_json_dict(
        analytics=analytics, trades=trades, journal=journal
    )
    return json.dumps(payload, indent=2).encode("utf-8")
