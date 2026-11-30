"""Automated US Non-Farm Payrolls (NFP) 1m timestamp alignment proof (2016-2026)."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from zoneinfo import ZoneInfo

from app.core.timeframes import Timeframe, ensure_utc
from app.market.duckdb_store import DuckDBMarketStore

NEW_YORK_TZ = ZoneInfo("America/New_York")

# Months in 2016-2026 where the BLS Employment Situation released on a date
# other than the first Friday of the month (holidays, shutdown shifts, or reference-week rules).
# `None` denotes months where no NFP report was released (October 2025 federal shutdown).
NFP_RELEASE_DATE_OVERRIDES: dict[tuple[int, int], date | None] = {
    (2016, 1): date(2016, 1, 8),
    (2016, 7): date(2016, 7, 8),
    (2017, 3): date(2017, 3, 10),
    (2017, 12): date(2017, 12, 8),
    (2018, 3): date(2018, 3, 9),
    (2019, 3): date(2019, 3, 8),
    (2020, 1): date(2020, 1, 10),
    (2020, 5): date(2020, 5, 8),
    (2020, 7): date(2020, 7, 2),
    (2021, 1): date(2021, 1, 8),
    (2021, 10): date(2021, 10, 8),
    (2022, 7): date(2022, 7, 8),
    (2023, 3): date(2023, 3, 10),
    (2023, 12): date(2023, 12, 8),
    (2024, 3): date(2024, 3, 8),
    (2025, 1): date(2025, 1, 10),
    (2025, 7): date(2025, 7, 3),
    (2025, 10): None,  # Federal appropriations lapse; Sep report delayed to Nov 20
    (2025, 11): date(2025, 11, 20),
    (2026, 1): date(2026, 1, 9),
    (2026, 2): date(2026, 2, 11),
    (2026, 5): date(2026, 5, 8),
    (2026, 7): date(2026, 7, 2),
}


@dataclass(frozen=True, slots=True)
class NfpCheckResult:
    """Verification outcome for one monthly NFP release."""

    year: int
    month: int
    release_date: date
    season: str
    expected_utc: datetime
    peak_utc: datetime | None
    peak_range: float | None
    extended_peak_utc: datetime | None
    extended_peak_range: float | None
    detected_offset_minutes: int | None
    passed: bool
    note: str


@dataclass(frozen=True, slots=True)
class NfpVerificationReport:
    """Aggregated NFP verification metrics across requested years."""

    symbol: str
    start_year: int
    end_year: int
    total_releases: int
    passed_count: int
    failed_count: int
    pass_rate: float
    results: list[NfpCheckResult]
    yearly_summary: dict[int, dict[str, float | int]]


def get_nfp_release_date(year: int, month: int) -> date | None:
    """Return the US BLS NFP release date for `(year, month)` or None when skipped."""
    if (year, month) in NFP_RELEASE_DATE_OVERRIDES:
        return NFP_RELEASE_DATE_OVERRIDES[(year, month)]
    cur = date(year, month, 1)
    while cur.weekday() != 4:  # Friday = 4
        cur += timedelta(days=1)
    return cur


def list_nfp_release_dates(
    start_year: int = 2016,
    end_year: int = 2020,
    *,
    max_date: date | None = None,
) -> list[date]:
    """Return all monthly BLS NFP release dates in `[start_year, end_year]` up to `max_date`."""
    dates: list[date] = []
    for yr in range(start_year, end_year + 1):
        for mo in range(1, 13):
            rel_d = get_nfp_release_date(yr, mo)
            if rel_d is None:
                continue
            if max_date is not None and rel_d > max_date:
                continue
            dates.append(rel_d)
    return dates


def verify_nfp_releases(
    store: DuckDBMarketStore,
    *,
    symbol: str = "XAUUSD",
    start_year: int = 2016,
    end_year: int = 2020,
    max_date: date | None = None,
) -> NfpVerificationReport:
    """Check whether max-range 1m bar in 12:00-14:00 UTC hits 13:30 (EST) / 12:30 (EDT)."""
    files = store.resolve_glob_files(store.symbol_resolution_glob(symbol, Timeframe.M1))
    dates = list_nfp_release_dates(start_year, end_year, max_date=max_date)
    results: list[NfpCheckResult] = []

    if not files:
        for d in dates:
            local_rel = datetime(d.year, d.month, d.day, 8, 30, tzinfo=NEW_YORK_TZ)
            exp_utc = local_rel.astimezone(UTC)
            is_edt = (local_rel.utcoffset() or timedelta(0)) == timedelta(hours=-4)
            season = "EDT" if is_edt else "EST"
            results.append(
                NfpCheckResult(
                    year=d.year,
                    month=d.month,
                    release_date=d,
                    season=season,
                    expected_utc=exp_utc,
                    peak_utc=None,
                    peak_range=None,
                    extended_peak_utc=None,
                    extended_peak_range=None,
                    detected_offset_minutes=None,
                    passed=False,
                    note="No 1m Parquet files present.",
                )
            )
    else:
        with store.connect() as conn:
            for d in dates:
                local_rel = datetime(d.year, d.month, d.day, 8, 30, tzinfo=NEW_YORK_TZ)
                exp_utc = local_rel.astimezone(UTC)
                is_edt = (local_rel.utcoffset() or timedelta(0)) == timedelta(hours=-4)
                season = "EDT" if is_edt else "EST"

                win_start = datetime(d.year, d.month, d.day, 12, 0, tzinfo=UTC)
                win_end = datetime(d.year, d.month, d.day, 14, 0, tzinfo=UTC)
                row = conn.execute(
                    """
                    SELECT time_utc, (high - low) AS rng
                    FROM read_parquet(?, union_by_name = true)
                    WHERE is_active = TRUE
                      AND time_utc >= ?
                      AND time_utc < ?
                    ORDER BY rng DESC, time_utc ASC
                    LIMIT 1;
                    """,
                    [files, win_start, win_end],
                ).fetchone()

                # Also inspect 11:00-14:30 UTC to detect +/-60m timezone shift spikes clearly
                ext_start = datetime(d.year, d.month, d.day, 11, 0, tzinfo=UTC)
                ext_end = datetime(d.year, d.month, d.day, 14, 30, tzinfo=UTC)
                ext_row = conn.execute(
                    """
                    SELECT time_utc, (high - low) AS rng
                    FROM read_parquet(?, union_by_name = true)
                    WHERE is_active = TRUE
                      AND time_utc >= ?
                      AND time_utc < ?
                    ORDER BY rng DESC, time_utc ASC
                    LIMIT 1;
                    """,
                    [files, ext_start, ext_end],
                ).fetchone()

                peak_utc = ensure_utc(row[0], assume_utc_if_naive=True) if row else None
                peak_rng = round(float(row[1]), 4) if row else None
                ext_utc = ensure_utc(ext_row[0], assume_utc_if_naive=True) if ext_row else None
                ext_rng = round(float(ext_row[1]), 4) if ext_row else None

                passed = peak_utc == exp_utc
                if passed:
                    offset_min: int | None = 0
                elif ext_utc is not None:
                    offset_min = int((ext_utc - exp_utc).total_seconds() // 60)
                elif peak_utc is not None:
                    offset_min = int((peak_utc - exp_utc).total_seconds() // 60)
                else:
                    offset_min = None

                if passed:
                    note = "Exact NFP minute match"
                elif peak_utc is None:
                    note = "Missing bars in 12:00-14:00 UTC window"
                elif ext_utc is not None and abs(offset_min or 0) >= 45:
                    note = (
                        f"Peak in 12-14 UTC at {peak_utc.strftime('%H:%M')} UTC; "
                        f"strongest 11-14:30 spike at {ext_utc.strftime('%H:%M')} UTC "
                        f"({offset_min:+d}m)"
                    )
                else:
                    diff_m = int((peak_utc - exp_utc).total_seconds() // 60)
                    note = f"Peak at {peak_utc.strftime('%H:%M')} UTC ({diff_m:+d}m vs expected)"

                results.append(
                    NfpCheckResult(
                        year=d.year,
                        month=d.month,
                        release_date=d,
                        season=season,
                        expected_utc=exp_utc,
                        peak_utc=peak_utc,
                        peak_range=peak_rng,
                        extended_peak_utc=ext_utc,
                        extended_peak_range=ext_rng,
                        detected_offset_minutes=offset_min,
                        passed=passed,
                        note=note,
                    )
                )

    total = len(results)
    passed_cnt = sum(1 for r in results if r.passed)
    failed_cnt = total - passed_cnt
    yearly: dict[int, dict[str, float | int]] = {}
    for yr in range(start_year, end_year + 1):
        yr_items = [r for r in results if r.year == yr]
        yr_pass = sum(1 for r in yr_items if r.passed)
        yr_tot = len(yr_items)
        yearly[yr] = {
            "passed": yr_pass,
            "total": yr_tot,
            "failed": yr_tot - yr_pass,
            "pass_rate": round((yr_pass / yr_tot) * 100.0, 2) if yr_tot else 0.0,
        }

    return NfpVerificationReport(
        symbol=symbol,
        start_year=start_year,
        end_year=end_year,
        total_releases=total,
        passed_count=passed_cnt,
        failed_count=failed_cnt,
        pass_rate=round((passed_cnt / total) * 100.0, 2) if total else 0.0,
        results=results,
        yearly_summary=yearly,
    )


def format_nfp_report_table(report: NfpVerificationReport) -> str:
    """Format a human-readable table of monthly NFP release outcomes and pass rate."""
    lines = [
        f"NFP Timezone Proof ({report.symbol}, {report.start_year}-{report.end_year}): "
        f"{report.passed_count}/{report.total_releases} ({report.pass_rate:.2f}%)",
        "Date       | TZ  | Exp UTC | Peak (12-14) | Range  | Offset | Result | Note",
        "-" * 96,
    ]
    for r in report.results:
        exp_s = r.expected_utc.strftime("%H:%M")
        peak_s = r.peak_utc.strftime("%H:%M") if r.peak_utc else "NONE "
        rng_s = f"{r.peak_range:6.2f}" if r.peak_range is not None else "   N/A"
        off_s = (
            f"{r.detected_offset_minutes:+4d}m"
            if r.detected_offset_minutes is not None
            else "  N/A"
        )
        status = "PASS" if r.passed else "FAIL"
        lines.append(
            f"{r.release_date.isoformat()} | {r.season} |  {exp_s}  |    {peak_s}     | {rng_s} | "
            f"{off_s:>6} | {status:<6} | {r.note}"
        )
    lines.append("-" * 96)
    for yr, stats in sorted(report.yearly_summary.items()):
        lines.append(
            f"Year {yr}: {stats['passed']}/{stats['total']} passed "
            f"({stats['pass_rate']}%)"
        )
    return "\n".join(lines)
