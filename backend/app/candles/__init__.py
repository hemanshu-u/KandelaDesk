"""Headless DuckDB/Parquet candle resampling, alignment, and caching engine."""

from app.candles.alignment import ANCHOR_ALIGNED_TIMEFRAMES, can_resample, get_bucket_bounds
from app.candles.cache import CandleCache
from app.candles.models import (
    Candle,
    ColumnarCandles,
    CoverageSpan,
    SymbolRangeInfo,
    TimeframeCoverageSummary,
    UnavailableRange,
)
from app.candles.planner import plan_resolution_coverage, summarize_timeframe_coverage
from app.candles.resampler import aggregate_bars_python
from app.candles.service import ALL_CHART_TIMEFRAMES, CandleService

__all__ = [
    "ALL_CHART_TIMEFRAMES",
    "ANCHOR_ALIGNED_TIMEFRAMES",
    "Candle",
    "CandleCache",
    "CandleService",
    "ColumnarCandles",
    "CoverageSpan",
    "SymbolRangeInfo",
    "TimeframeCoverageSummary",
    "UnavailableRange",
    "aggregate_bars_python",
    "can_resample",
    "get_bucket_bounds",
    "plan_resolution_coverage",
    "summarize_timeframe_coverage",
]
