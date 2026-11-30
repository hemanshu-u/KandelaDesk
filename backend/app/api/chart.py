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
from app.replay.engine import ReplayManager

router = APIRouter(prefix="/chart", tags=["chart"], dependencies=[Depends(require_auth)])


def _resolve_as_of_utc(
    request: Request,
    *,
    symbol: str,
    replay_id: str | None,
    as_of_raw: str | None,
) -> datetime | None:
    explicit_as_of = _parse_optional_timestamp(as_of_raw, param_name="as_of")
    if replay_id is None:
        return explicit_as_of
    replay_manager = cast(ReplayManager | None, getattr(request.app.state, "replay_manager", None))
    if replay_manager is None:
        raise BadRequestError("Replay subsystem is not initialized.")
    engine = replay_manager.get_session(replay_id)
    snap = engine.snapshot()
    if snap.symbol != symbol.strip().upper():
        raise BadRequestError(
            "replay_id symbol does not match requested symbol.",
            details={"replay_id": replay_id, "replay_symbol": snap.symbol, "symbol": symbol},
        )
    replay_cutoff = snap.replay_time_utc
    if explicit_as_of is not None:
        return min(replay_cutoff, explicit_as_of)
    return replay_cutoff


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
    replay_id: Annotated[str | None, Query()] = None,
    as_of_raw: Annotated[str | None, Query(alias="as_of")] = None,
) -> ColumnarCandles:
    """Return anchored columnar candles with cursor pagination and zero-look-ahead bounds."""
    service = cast(CandleService, request.app.state.candle_service)
    from_utc = _parse_optional_timestamp(from_raw, param_name="from")
    to_utc = _parse_optional_timestamp(to_raw, param_name="to")
    before_utc = _parse_optional_timestamp(before_raw, param_name="before")
    as_of_utc = _resolve_as_of_utc(
        request, symbol=symbol, replay_id=replay_id, as_of_raw=as_of_raw
    )
    return await service.get_candles(
        symbol=symbol,
        timeframe=timeframe,
        from_utc=from_utc,
        to_utc=to_utc,
        before_utc=before_utc,
        limit=limit,
        as_of_utc=as_of_utc,
    )


@router.get("/coverage", response_model=ChartCoverageResponse)
async def get_chart_coverage(
    request: Request,
    symbol: Annotated[str, Query(min_length=1)],
    replay_id: Annotated[str | None, Query()] = None,
    as_of_raw: Annotated[str | None, Query(alias="as_of")] = None,
) -> ChartCoverageResponse:
    """Return per-timeframe availability summaries and explicit unavailable ranges."""
    service = cast(CandleService, request.app.state.candle_service)
    as_of_utc = _resolve_as_of_utc(
        request, symbol=symbol, replay_id=replay_id, as_of_raw=as_of_raw
    )
    rng = await service.get_range(symbol, as_of_utc=as_of_utc)
    tf_summaries = await service.get_coverage(rng.symbol, as_of_utc=as_of_utc)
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
    replay_id: Annotated[str | None, Query()] = None,
    as_of_raw: Annotated[str | None, Query(alias="as_of")] = None,
) -> SymbolRangeInfo:
    """Return earliest and latest available bar timestamps and native resolutions for `symbol`."""
    service = cast(CandleService, request.app.state.candle_service)
    as_of_utc = _resolve_as_of_utc(
        request, symbol=symbol, replay_id=replay_id, as_of_raw=as_of_raw
    )
    return await service.get_range(symbol, as_of_utc=as_of_utc)
