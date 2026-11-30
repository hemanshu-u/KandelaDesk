"""Repeatable US Non-Farm Payrolls (NFP) 2016-2020 timezone alignment verification script."""

from __future__ import annotations

import argparse
import json
import sys
from dataclasses import asdict
from datetime import date, datetime
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parents[1]
BACKEND_DIR = REPO_ROOT / "backend"
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.core.config import Settings  # noqa: E402
from app.core.timeframes import format_iso_utc  # noqa: E402
from app.ingestion.nfp_verifier import format_nfp_report_table, verify_nfp_releases  # noqa: E402
from app.market.duckdb_store import DuckDBMarketStore  # noqa: E402


def _json_default(obj: Any) -> Any:
    if isinstance(obj, datetime):
        return format_iso_utc(obj)
    if isinstance(obj, date):
        return obj.isoformat()
    raise TypeError(f"Not JSON serializable: {type(obj)!r}")


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Verify 1m data against US Non-Farm Payrolls timestamps."
    )
    parser.add_argument("--symbol", default="XAUUSD", help="Target instrument symbol.")
    parser.add_argument("--start-year", type=int, default=2016, help="First year to verify.")
    parser.add_argument("--end-year", type=int, default=2026, help="Last year to verify.")
    parser.add_argument(
        "--max-date",
        default="2026-11-13",
        help="Optional ISO YYYY-MM-DD upper bound (default: 2026-11-13).",
    )
    parser.add_argument(
        "--data-dir",
        type=Path,
        default=None,
        help="Optional TradingAstra data dir.",
    )
    parser.add_argument(
        "--strict",
        action="store_true",
        help="Return exit code 1 if any NFP release fails exact minute match.",
    )
    args = parser.parse_args()

    max_d = date.fromisoformat(args.max_date) if args.max_date else None
    settings = Settings(data_dir=args.data_dir) if args.data_dir else Settings()
    paths = settings.resolve_paths()
    paths.ensure_exists()

    store = DuckDBMarketStore(paths.market_dir)
    report = verify_nfp_releases(
        store,
        symbol=args.symbol,
        start_year=args.start_year,
        end_year=args.end_year,
        max_date=max_d,
    )
    print(format_nfp_report_table(report))

    out_path = paths.logs_dir / f"nfp_verification_{args.start_year}_{args.end_year}.json"
    out_path.write_text(
        json.dumps(asdict(report), indent=2, default=_json_default),
        encoding="utf-8",
    )
    print(f"\nSaved NFP report JSON to: {out_path}")
    if args.strict and report.failed_count > 0:
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
