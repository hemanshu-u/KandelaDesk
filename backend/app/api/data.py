"""Data Manager REST router (`/api/v1/data`)."""

from __future__ import annotations

import json
from collections import Counter
from pathlib import Path
from typing import Any, Literal, cast

from fastapi import APIRouter, Depends, Query, Request, Response, status

from app.api.deps import require_auth
from app.api.schemas import (
    CancelImportResponse,
    DataLibraryListResponse,
    DataSourceSummary,
    DeleteSymbolDataResponse,
    ImportJobListResponse,
    InspectFilesRequest,
    InspectFilesResponse,
    QuarantinedRowItem,
    RevalidateSymbolResponse,
    SampleDatasetDeleteResponse,
    SampleDatasetLoadResponse,
    SampleDatasetStatusResponse,
    ScanFolderFileItem,
    ScanFolderRequest,
    ScanFolderResponse,
    SourceSeamSummary,
    StartImportResponse,
    SymbolLibraryDetailResponse,
    SymbolLibrarySummary,
    UpdateSourcePriorityRequest,
    UpdateSourcePriorityResponse,
    ValidationIssueItem,
    VerifyTimezoneRequest,
    WatchlistFavoritesUpdateRequest,
    WatchlistItemSchema,
    WatchlistResponse,
)
from app.candles import CandleCache
from app.core.errors import BadRequestError, NotFoundError
from app.core.paths import KandelaPaths
from app.core.timeframes import format_iso_utc
from app.db.repositories import DataCatalogRepository, SettingsRepository
from app.ingestion.detector import inspect_data_file, scan_folder_for_data_files
from app.ingestion.importer import ImportJobManager
from app.ingestion.models import ImportJobRequest, ImportJobSummary, TimezoneVerificationReport
from app.ingestion.purge import purge_symbol_market_data
from app.ingestion.reconciler import compute_and_store_seams, reconcile_symbol_overlaps
from app.ingestion.sample_data import (
    SAMPLE_IMPORTER_VERSION,
    SAMPLE_NOTICE,
    SAMPLE_SYMBOL,
    get_sample_dataset_status,
    load_synthetic_sample_dataset,
    remove_synthetic_sample_dataset,
)
from app.ingestion.tz_verifier import verify_source_timezone
from app.instruments.registry import SqliteInstrumentRegistry
from app.market.duckdb_store import DuckDBMarketStore
from app.providers.models import ResolutionCoverageSegment
from app.validation.engine import (
    export_validation_report_csv,
    export_validation_report_json,
)

router = APIRouter(prefix="/data", tags=["data"], dependencies=[Depends(require_auth)])


def _normalize_symbol(symbol: str) -> str:
    cleaned = symbol.strip().upper()
    if not cleaned:
        raise BadRequestError("Symbol must not be empty.")
    return cleaned


def _build_symbol_summary(
    symbol: str,
    *,
    catalog: DataCatalogRepository,
    registry: SqliteInstrumentRegistry,
    duckdb: DuckDBMarketStore | None = None,
) -> SymbolLibrarySummary:
    segments = catalog.get_segments_for_symbol(symbol)
    if not segments:
        raise NotFoundError(
            f"No imported market data found for symbol {symbol!r}.",
            details={"symbol": symbol},
        )
    active = [s for s in segments if s.is_active] or segments
    ordered_res = sorted(
        {s.native_resolution for s in active},
        key=lambda r: r.duration_seconds or 10_000_000,
    )
    total_rows = sum(s.row_count for s in active)
    weight_sum = sum(max(1, s.row_count) for s in active)
    weighted_score = (
        sum(s.quality_score * max(1, s.row_count) for s in active) / weight_sum
        if weight_sum > 0
        else 0.0
    )

    spread_starts = [s.spread_from_utc for s in active if s.has_spread and s.spread_from_utc]
    min_spread_start = min(spread_starts) if spread_starts else None

    issues = catalog.list_issues(symbol=symbol)
    sev_counts = dict(Counter(str(i["severity"]) for i in issues))
    quarantined_count = catalog.count_quarantined_rows(symbol=symbol)
    seams = catalog.list_seams_for_symbol(symbol)
    sources = catalog.list_sources_for_symbol(symbol)
    is_synthetic = any(
        str(src.get("importer_version", "")) == SAMPLE_IMPORTER_VERSION for src in sources
    )
    last_price: float | None = None
    last_price_utc: str | None = None
    if duckdb is not None and active:
        latest_seg = max(active, key=lambda s: s.end_utc)
        data_ver = catalog.get_symbol_data_version(symbol)
        latest = duckdb.get_latest_close(
            symbol,
            latest_seg.native_resolution,
            data_version=data_ver,
        )
        if latest is not None:
            last_price, latest_dt = latest
            last_price_utc = format_iso_utc(latest_dt)

    return SymbolLibrarySummary(
        symbol=symbol,
        instrument=registry.get(symbol),
        resolutions=[r.value for r in ordered_res],
        native_resolution=ordered_res[0].value if ordered_res else None,
        start_utc=format_iso_utc(min(s.start_utc for s in active)),
        end_utc=format_iso_utc(max(s.end_utc for s in active)),
        total_rows=total_rows,
        segment_count=len(segments),
        overall_quality_score=round(weighted_score, 2),
        last_stored_price=last_price,
        last_stored_price_utc=last_price_utc,
        has_spread=any(s.has_spread for s in active),
        spread_from_utc=format_iso_utc(min_spread_start) if min_spread_start else None,
        has_volume=any(s.has_volume for s in active),
        issue_counts=sev_counts,
        quarantined_count=quarantined_count,
        seam_count=len(seams),
        is_synthetic=is_synthetic,
        synthetic_notice=SAMPLE_NOTICE if is_synthetic else None,
        segments=segments,
    )


def _read_watchlist_favorites(settings_repo: SettingsRepository | None) -> list[str]:
    if settings_repo is None:
        return []
    raw = settings_repo.get("watchlist.favorites")
    if not raw:
        return []
    try:
        parsed = json.loads(raw)
    except ValueError:
        return []
    if not isinstance(parsed, list):
        return []
    out: list[str] = []
    seen: set[str] = set()
    for item in parsed:
        if isinstance(item, str):
            norm = item.strip().upper()
            if norm and norm not in seen:
                seen.add(norm)
                out.append(norm)
    return out


def _build_symbol_detail(
    symbol: str,
    *,
    catalog: DataCatalogRepository,
    registry: SqliteInstrumentRegistry,
    duckdb: DuckDBMarketStore | None = None,
) -> SymbolLibraryDetailResponse:
    summary = _build_symbol_summary(symbol, catalog=catalog, registry=registry, duckdb=duckdb)
    sources = [DataSourceSummary.model_validate(s) for s in catalog.list_sources_for_symbol(symbol)]
    seams = [SourceSeamSummary.model_validate(s) for s in catalog.list_seams_for_symbol(symbol)]
    issues = [ValidationIssueItem.model_validate(i) for i in catalog.list_issues(symbol=symbol)]
    quarantined = [
        QuarantinedRowItem.model_validate(q)
        for q in catalog.list_quarantined_rows(symbol=symbol, limit=250)
    ]
    return SymbolLibraryDetailResponse(
        summary=summary,
        sources=sources,
        segments=summary.segments,
        seams=seams,
        issues=issues,
        quarantined_rows=quarantined,
        quarantined_total=summary.quarantined_count,
    )


@router.post("/scan-folder", response_model=ScanFolderResponse)
def scan_folder(payload: ScanFolderRequest) -> ScanFolderResponse:
    """Discover importable market data files in a folder without modifying any source file."""
    folder = Path(payload.folder_path)
    files = scan_folder_for_data_files(folder)
    items = [
        ScanFolderFileItem(
            file_path=str(f),
            file_name=f.name,
            file_size_bytes=f.stat().st_size,
        )
        for f in files
    ]
    return ScanFolderResponse(
        folder_path=str(folder.expanduser().resolve()),
        files=items,
        count=len(items),
    )


@router.post("/inspect-files", response_model=InspectFilesResponse)
def inspect_files(
    payload: InspectFilesRequest,
    request: Request,
) -> InspectFilesResponse:
    """Auto-detect file structure, columns, resolutions, and preview rows."""
    registry = cast(SqliteInstrumentRegistry, request.app.state.registry)
    catalog = cast(DataCatalogRepository, request.app.state.catalog_repo)
    inspections = [
        inspect_data_file(Path(fp), registry=registry, catalog=catalog)
        for fp in payload.file_paths
    ]
    return InspectFilesResponse(inspections=inspections)


@router.post("/verify-timezone", response_model=TimezoneVerificationReport)
def verify_timezone(payload: VerifyTimezoneRequest) -> TimezoneVerificationReport:
    """Run month-by-month alignment between a target file and a UTC reference file."""
    return verify_source_timezone(
        Path(payload.target_file),
        Path(payload.reference_file),
    )


@router.post(
    "/imports",
    response_model=StartImportResponse,
    status_code=status.HTTP_202_ACCEPTED,
)
async def start_import_job(
    payload: ImportJobRequest,
    request: Request,
) -> StartImportResponse:
    """Launch an atomic, streaming, cancel-safe background import job."""
    manager = cast(ImportJobManager, request.app.state.import_manager)
    job_id = await manager.start_job(payload)
    return StartImportResponse(job_id=job_id, status="pending")


@router.get("/imports", response_model=ImportJobListResponse)
async def list_import_jobs(
    request: Request,
    limit: int = Query(default=50, ge=1, le=200),
) -> ImportJobListResponse:
    """Return recent import and revalidation job snapshots."""
    catalog = cast(DataCatalogRepository, request.app.state.catalog_repo)
    jobs = [ImportJobSummary.model_validate(j) for j in catalog.list_import_jobs(limit=limit)]
    return ImportJobListResponse(jobs=jobs)


@router.get("/imports/{job_id}", response_model=ImportJobSummary)
async def get_import_job(job_id: str, request: Request) -> ImportJobSummary:
    """Return current progress and completion report for an import job."""
    catalog = cast(DataCatalogRepository, request.app.state.catalog_repo)
    job = catalog.get_import_job(job_id)
    if job is None:
        raise NotFoundError(f"Import job {job_id!r} not found.", details={"job_id": job_id})
    return ImportJobSummary.model_validate(job)


@router.post("/imports/{job_id}/cancel", response_model=CancelImportResponse)
async def cancel_import_job(job_id: str, request: Request) -> CancelImportResponse:
    """Cancel an active background import job cleanly without committing staged data."""
    catalog = cast(DataCatalogRepository, request.app.state.catalog_repo)
    manager = cast(ImportJobManager, request.app.state.import_manager)
    job = catalog.get_import_job(job_id)
    if job is None:
        raise NotFoundError(f"Import job {job_id!r} not found.", details={"job_id": job_id})
    cancelled = manager.cancel_job(job_id)
    return CancelImportResponse(job_id=job_id, cancelled=cancelled)


@router.get("/library", response_model=DataLibraryListResponse)
def list_library(request: Request) -> DataLibraryListResponse:
    """Return summary cards and resolution coverage for all imported instruments."""
    catalog = cast(DataCatalogRepository, request.app.state.catalog_repo)
    registry = cast(SqliteInstrumentRegistry, request.app.state.registry)
    duckdb = cast(DuckDBMarketStore, request.app.state.duckdb)
    symbols = catalog.list_symbols_with_data()
    summaries = [
        _build_symbol_summary(sym, catalog=catalog, registry=registry, duckdb=duckdb)
        for sym in symbols
    ]
    return DataLibraryListResponse(symbols=summaries)


@router.get("/watchlist", response_model=WatchlistResponse)
def get_explorer_watchlist(request: Request) -> WatchlistResponse:
    """Return Explorer watchlist items for imported symbols with stored prices & favorites."""
    catalog = cast(DataCatalogRepository, request.app.state.catalog_repo)
    registry = cast(SqliteInstrumentRegistry, request.app.state.registry)
    duckdb = cast(DuckDBMarketStore, request.app.state.duckdb)
    settings_repo = cast(
        SettingsRepository | None, getattr(request.app.state, "settings_repo", None)
    )
    favorites = _read_watchlist_favorites(settings_repo)
    fav_set = set(favorites)
    symbols = catalog.list_symbols_with_data()
    items: list[WatchlistItemSchema] = []
    for sym in symbols:
        summary = _build_symbol_summary(sym, catalog=catalog, registry=registry, duckdb=duckdb)
        inst = summary.instrument
        items.append(
            WatchlistItemSchema(
                symbol=summary.symbol,
                display_name=inst.display_name if inst is not None else summary.symbol,
                native_resolution=summary.native_resolution,
                resolutions=summary.resolutions,
                start_utc=summary.start_utc,
                end_utc=summary.end_utc,
                total_rows=summary.total_rows,
                overall_quality_score=summary.overall_quality_score,
                last_stored_price=summary.last_stored_price,
                last_stored_price_utc=summary.last_stored_price_utc,
                price_source="stored_history",
                is_favorite=summary.symbol in fav_set,
                is_synthetic=summary.is_synthetic,
                synthetic_notice=summary.synthetic_notice,
                digits=inst.digits if inst is not None else 2,
                asset_class=inst.asset_class if inst is not None else "other",
            )
        )
    items.sort(key=lambda it: (0 if it.is_favorite else 1, it.symbol))
    return WatchlistResponse(
        items=items,
        favorites=favorites,
        price_source="stored_history",
        live_feed_extension_point="phase_13_live_quote_provider",
    )


@router.put("/watchlist/favorites", response_model=WatchlistResponse)
def update_watchlist_favorites(
    payload: WatchlistFavoritesUpdateRequest,
    request: Request,
) -> WatchlistResponse:
    """Persist favorite watchlist symbols in SQLite settings and return sorted watchlist."""
    settings_repo = cast(SettingsRepository, request.app.state.settings_repo)
    cleaned: list[str] = []
    seen: set[str] = set()
    for sym in payload.favorites:
        norm = sym.strip().upper()
        if norm and norm not in seen:
            seen.add(norm)
            cleaned.append(norm)
    settings_repo.set("watchlist.favorites", json.dumps(cleaned))
    return get_explorer_watchlist(request)


@router.get("/library/{symbol}", response_model=SymbolLibraryDetailResponse)
def get_library_detail(symbol: str, request: Request) -> SymbolLibraryDetailResponse:
    """Return full segments, sources, seams, validation issues, and quarantined rows."""
    sym = _normalize_symbol(symbol)
    catalog = cast(DataCatalogRepository, request.app.state.catalog_repo)
    registry = cast(SqliteInstrumentRegistry, request.app.state.registry)
    duckdb = cast(DuckDBMarketStore, request.app.state.duckdb)
    return _build_symbol_detail(sym, catalog=catalog, registry=registry, duckdb=duckdb)


@router.post("/library/{symbol}/revalidate", response_model=RevalidateSymbolResponse)
def revalidate_symbol(symbol: str, request: Request) -> RevalidateSymbolResponse:
    """Re-run all validation checks against stored active bars for a symbol."""
    sym = _normalize_symbol(symbol)
    manager = cast(ImportJobManager, request.app.state.import_manager)
    catalog = cast(DataCatalogRepository, request.app.state.catalog_repo)
    registry = cast(SqliteInstrumentRegistry, request.app.state.registry)
    duckdb = cast(DuckDBMarketStore, request.app.state.duckdb)

    results = manager.revalidate_symbol(sym)
    detail = _build_symbol_detail(sym, catalog=catalog, registry=registry, duckdb=duckdb)
    return RevalidateSymbolResponse(
        symbol=sym,
        revalidated_segments=results,
        detail=detail,
    )


@router.get("/library/{symbol}/export")
def export_validation_report(
    symbol: str,
    request: Request,
    export_format: Literal["json", "csv"] = Query(default="json", alias="format"),
) -> Response:
    """Export a symbol's validation report as downloadable JSON or CSV."""
    sym = _normalize_symbol(symbol)
    catalog = cast(DataCatalogRepository, request.app.state.catalog_repo)
    segments: list[ResolutionCoverageSegment] = catalog.get_segments_for_symbol(sym)
    if not segments:
        raise NotFoundError(
            f"No imported market data found for symbol {sym!r}.",
            details={"symbol": sym},
        )
    seg_dicts: list[dict[str, Any]] = [s.model_dump(mode="json") for s in segments]
    issues = catalog.list_issues(symbol=sym)
    seams = catalog.list_seams_for_symbol(sym)
    quarantined_count = catalog.count_quarantined_rows(symbol=sym)

    if export_format == "csv":
        body = export_validation_report_csv(issues)
        return Response(
            content=body,
            media_type="text/csv; charset=utf-8",
            headers={
                "Content-Disposition": f'attachment; filename="{sym}_validation_report.csv"'
            },
        )

    body = export_validation_report_json(
        symbol=sym,
        segments=seg_dicts,
        issues=issues,
        seams=seams,
        quarantined_count=quarantined_count,
    )
    return Response(
        content=body,
        media_type="application/json; charset=utf-8",
        headers={
            "Content-Disposition": f'attachment; filename="{sym}_validation_report.json"'
        },
    )


@router.delete("/library/{symbol}", response_model=DeleteSymbolDataResponse)
async def delete_symbol_data(symbol: str, request: Request) -> DeleteSymbolDataResponse:
    """Atomically purge all stored market files, caches, and metadata for one symbol."""
    sym = _normalize_symbol(symbol)
    catalog = cast(DataCatalogRepository, request.app.state.catalog_repo)
    store = cast(DuckDBMarketStore, request.app.state.duckdb)
    paths = cast(KandelaPaths, request.app.state.paths)
    cache = cast(CandleCache, request.app.state.candle_cache)

    replay_manager = getattr(request.app.state, "replay_manager", None)
    if replay_manager is not None:
        active_engine = replay_manager.get_active_for_symbol(sym)
        if active_engine is not None:
            await replay_manager.stop_session(active_engine.replay_id)

    result = purge_symbol_market_data(
        sym,
        paths=paths,
        catalog=catalog,
        store=store,
        cache=cache,
    )
    if not result.had_any_data:
        raise NotFoundError(
            f"No imported market data found for symbol {sym!r}.",
            details={"symbol": sym},
        )

    return DeleteSymbolDataResponse(
        symbol=result.symbol,
        deleted_parquet_files=result.deleted_parquet_files,
        deleted_cache_files=result.deleted_cache_files,
        deleted_quarantine_files=result.deleted_quarantine_files,
        removed_segments=result.removed_segments,
        removed_sources=result.removed_sources,
        removed_issues=result.removed_issues,
        removed_quarantined_rows=result.removed_quarantined_rows,
        removed_seams=result.removed_seams,
        cleared_replay_position=result.cleared_replay_position,
        cleared_chart_prefs=result.cleared_chart_prefs,
        data_version=result.data_version,
    )


@router.put("/sources/{source_id}/priority", response_model=UpdateSourcePriorityResponse)
async def update_source_priority(
    source_id: str,
    payload: UpdateSourcePriorityRequest,
    request: Request,
) -> UpdateSourcePriorityResponse:
    """Change a source's overlap priority and re-reconcile active Parquet rows."""
    catalog = cast(DataCatalogRepository, request.app.state.catalog_repo)
    store = cast(DuckDBMarketStore, request.app.state.duckdb)
    paths = cast(KandelaPaths, request.app.state.paths)

    impacted_symbols = catalog.update_source_priority(source_id, payload.priority)
    seams_by_symbol: dict[str, list[SourceSeamSummary]] = {}
    for sym in impacted_symbols:
        reconcile_symbol_overlaps(
            sym,
            store=store,
            catalog=catalog,
            staging_root=paths.staging_dir,
        )
        compute_and_store_seams(sym, store=store, catalog=catalog)
        catalog.bump_symbol_data_version(sym)
        replay_manager = getattr(request.app.state, "replay_manager", None)
        if replay_manager is not None:
            await replay_manager.notify_data_version_changed(sym)
        stored_seams = catalog.list_seams_for_symbol(sym)
        seams_by_symbol[sym] = [SourceSeamSummary.model_validate(s) for s in stored_seams]

    return UpdateSourcePriorityResponse(
        source_id=source_id,
        priority=payload.priority,
        impacted_symbols=impacted_symbols,
        seams_by_symbol=seams_by_symbol,
    )


@router.get("/sample", response_model=SampleDatasetStatusResponse)
def get_sample_status(request: Request) -> SampleDatasetStatusResponse:
    """Return load status for the built-in synthetic `SAMPLE_XAUUSD` dataset."""
    catalog = cast(DataCatalogRepository, request.app.state.catalog_repo)
    return SampleDatasetStatusResponse.model_validate(get_sample_dataset_status(catalog))


@router.post("/sample", response_model=SampleDatasetLoadResponse)
def load_sample_data(request: Request) -> SampleDatasetLoadResponse:
    """Generate and import deterministic synthetic `SAMPLE_XAUUSD` 1m bars."""
    paths = cast(KandelaPaths, request.app.state.paths)
    store = cast(DuckDBMarketStore, request.app.state.duckdb)
    catalog = cast(DataCatalogRepository, request.app.state.catalog_repo)
    registry = cast(SqliteInstrumentRegistry, request.app.state.registry)
    cache = cast(CandleCache, request.app.state.candle_cache)

    status_dict = load_synthetic_sample_dataset(
        paths=paths,
        store=store,
        catalog=catalog,
        registry=registry,
        cache=cache,
    )
    summary = _build_symbol_summary(
        SAMPLE_SYMBOL,
        catalog=catalog,
        registry=registry,
        duckdb=store,
    )
    return SampleDatasetLoadResponse(
        status=SampleDatasetStatusResponse.model_validate(status_dict),
        summary=summary,
    )


@router.delete("/sample", response_model=SampleDatasetDeleteResponse)
async def remove_sample_data(request: Request) -> SampleDatasetDeleteResponse:
    """Remove synthetic `SAMPLE_XAUUSD` market data and unused sample instrument."""
    paths = cast(KandelaPaths, request.app.state.paths)
    store = cast(DuckDBMarketStore, request.app.state.duckdb)
    catalog = cast(DataCatalogRepository, request.app.state.catalog_repo)
    registry = cast(SqliteInstrumentRegistry, request.app.state.registry)
    cache = cast(CandleCache, request.app.state.candle_cache)

    session_manager = getattr(request.app.state, "session_manager", None)
    if session_manager is not None and session_manager.active_symbol == SAMPLE_SYMBOL:
        await session_manager.close_active_session()

    replay_manager = getattr(request.app.state, "replay_manager", None)
    if replay_manager is not None:
        active_engine = replay_manager.get_active_for_symbol(SAMPLE_SYMBOL)
        if active_engine is not None:
            await replay_manager.stop_session(active_engine.replay_id)

    res = remove_synthetic_sample_dataset(
        paths=paths,
        store=store,
        catalog=catalog,
        registry=registry,
        cache=cache,
    )
    purge_res = res["purge_result"]
    delete_model = (
        DeleteSymbolDataResponse(
            symbol=purge_res.symbol,
            deleted_parquet_files=purge_res.deleted_parquet_files,
            deleted_cache_files=purge_res.deleted_cache_files,
            deleted_quarantine_files=purge_res.deleted_quarantine_files,
            removed_segments=purge_res.removed_segments,
            removed_sources=purge_res.removed_sources,
            removed_issues=purge_res.removed_issues,
            removed_quarantined_rows=purge_res.removed_quarantined_rows,
            removed_seams=purge_res.removed_seams,
            cleared_replay_position=purge_res.cleared_replay_position,
            cleared_chart_prefs=purge_res.cleared_chart_prefs,
            data_version=purge_res.data_version,
        )
        if purge_res is not None
        else None
    )
    return SampleDatasetDeleteResponse(
        removed=bool(res["removed"]),
        symbol=SAMPLE_SYMBOL,
        delete_result=delete_model,
    )
