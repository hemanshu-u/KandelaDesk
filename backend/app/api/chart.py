"""Chart OHLCV candles, resolution coverage, and symbol range endpoints (`/api/v1/chart`)."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Annotated, cast

from fastapi import APIRouter, Depends, Query, Request

from app.api.deps import require_auth
from app.api.schemas import ChartCoverageResponse
from app.candles import CandleService, ColumnarCandles, SymbolRangeInfo
from app.core.errors import BadRequestError
from app.core.timeframes import Timeframe, parse_iso_utc

router = APIRouter(prefix="/chart", tags=["chart"], dependencies=[Depends(require_auth)])


def _parse_optional_timestamp(raw: str | None, *, param_name: str) -> datetime | None:
    """Accept ISO-8601 UTC strings or Unix epoch seconds as query cursor bounds."""
    if raw is None:
        return None
    cleaned = raw.strip()
    if not cleaned:
        return None
    # Support integer or float Unix epoch seconds (matching columnar `time` array values)
    try:
        epoch_val = float(cleaned)
    except ValueError:
        try:
            return parse_iso_utc(cleaned)
        except Exception as exc:
            raise BadRequestError(
                f"Invalid timestamp for {param_name!r}: expected UTC ISO-8601 or epoch seconds.",
                details={param_name: raw},
            ) from exc
    if epoch_val < 0 or epoch_val > 10_000_000_000:
        raise BadRequestError(
            f"Epoch timestamp out of valid range for {param_name!r}.",
            details={param_name: raw},
        )
    return datetime.fromtimestamp(epoch_val, tz=UTC)


@router.get("/candles", response_model=ColumnarCandles)
async def get_chart_candles(
    request: Request,
    symbol: Annotated[str, Query(min_length=1)],
    timeframe: Annotated[Timeframe, Query()] = Timeframe.H1,
    from_raw: Annotated[str | None, Query(alias="from")] = None,
    to_raw: Annotated[str | None, Query(alias="to")] = None,
    before_raw: Annotated[str | None, Query(alias="before")] = None,
    limit: Annotated[int, Query(ge=1, le=10000)] = 2000,
) -> ColumnarCandles:
    """Return anchored columnar candles with cursor pagination and range-honesty flags."""
    service = cast(CandleService, request.app.state.candle_service)
    from_utc = _parse_optional_timestamp(from_raw, param_name="from")
    to_utc = _parse_optional_timestamp(to_raw, param_name="to")
    before_utc = _parse_optional_timestamp(before_raw, param_name="before")
    return await service.get_candles(
        symbol=symbol,
        timeframe=timeframe,
        from_utc=from_utc,
        to_utc=to_utc,
        before_utc=before_utc,
        limit=limit,
    )


@router.get("/coverage", response_model=ChartCoverageResponse)
async def get_chart_coverage(
    request: Request,
    symbol: Annotated[str, Query(min_length=1)],
) -> ChartCoverageResponse:
    """Return per-timeframe availability summaries and explicit unavailable ranges."""
    service = cast(CandleService, request.app.state.candle_service)
    rng = await service.get_range(symbol)
    tf_summaries = await service.get_coverage(rng.symbol)
    anchor = request.app.state.settings_repo.get_daily_candle_anchor()
    return ChartCoverageResponse(
        symbol=rng.symbol,
        data_version=rng.data_version,
        anchor=anchor,
        timeframes=tf_summaries,
    )


@router.get("/range", response_model=SymbolRangeInfo)
async def get_chart_range(
    request: Request,
    symbol: Annotated[str, Query(min_length=1)],
) -> SymbolRangeInfo:
    """Return earliest and latest available bar timestamps and native resolutions for `symbol`."""
    service = cast(CandleService, request.app.state.candle_service)
    return await service.get_range(symbol)
