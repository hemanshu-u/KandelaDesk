"""Data Manager REST router (`/api/v1/data`)."""

from __future__ import annotations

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
)
from app.candles import CandleCache
from app.core.errors import BadRequestError, NotFoundError
from app.core.paths import AstraPaths
from app.core.timeframes import format_iso_utc
from app.db.repositories import DataCatalogRepository
from app.ingestion.detector import inspect_data_file, scan_folder_for_data_files
from app.ingestion.importer import ImportJobManager
from app.ingestion.models import ImportJobRequest, ImportJobSummary, TimezoneVerificationReport
from app.ingestion.purge import purge_symbol_market_data
from app.ingestion.reconciler import compute_and_store_seams, reconcile_symbol_overlaps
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

    return SymbolLibrarySummary(
        symbol=symbol,
        instrument=registry.get(symbol),
        resolutions=[r.value for r in ordered_res],
        start_utc=format_iso_utc(min(s.start_utc for s in active)),
        end_utc=format_iso_utc(max(s.end_utc for s in active)),
        total_rows=total_rows,
        segment_count=len(segments),
        overall_quality_score=round(weighted_score, 2),
        has_spread=any(s.has_spread for s in active),
        spread_from_utc=format_iso_utc(min_spread_start) if min_spread_start else None,
        has_volume=any(s.has_volume for s in active),
        issue_counts=sev_counts,
        quarantined_count=quarantined_count,
        seam_count=len(seams),
        segments=segments,
    )


def _build_symbol_detail(
    symbol: str,
    *,
    catalog: DataCatalogRepository,
    registry: SqliteInstrumentRegistry,
) -> SymbolLibraryDetailResponse:
    summary = _build_symbol_summary(symbol, catalog=catalog, registry=registry)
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
async def scan_folder(payload: ScanFolderRequest) -> ScanFolderResponse:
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
async def inspect_files(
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
async def verify_timezone(payload: VerifyTimezoneRequest) -> TimezoneVerificationReport:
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
async def list_library(request: Request) -> DataLibraryListResponse:
    """Return summary cards and resolution coverage for all imported instruments."""
    catalog = cast(DataCatalogRepository, request.app.state.catalog_repo)
    registry = cast(SqliteInstrumentRegistry, request.app.state.registry)
    symbols = catalog.list_symbols_with_data()
    summaries = [
        _build_symbol_summary(sym, catalog=catalog, registry=registry)
        for sym in symbols
    ]
    return DataLibraryListResponse(symbols=summaries)


@router.get("/library/{symbol}", response_model=SymbolLibraryDetailResponse)
async def get_library_detail(symbol: str, request: Request) -> SymbolLibraryDetailResponse:
    """Return full segments, sources, seams, validation issues, and quarantined rows."""
    sym = _normalize_symbol(symbol)
    catalog = cast(DataCatalogRepository, request.app.state.catalog_repo)
    registry = cast(SqliteInstrumentRegistry, request.app.state.registry)
    return _build_symbol_detail(sym, catalog=catalog, registry=registry)


@router.post("/library/{symbol}/revalidate", response_model=RevalidateSymbolResponse)
async def revalidate_symbol(symbol: str, request: Request) -> RevalidateSymbolResponse:
    """Re-run all validation checks against stored active bars for a symbol."""
    sym = _normalize_symbol(symbol)
    manager = cast(ImportJobManager, request.app.state.import_manager)
    catalog = cast(DataCatalogRepository, request.app.state.catalog_repo)
    registry = cast(SqliteInstrumentRegistry, request.app.state.registry)

    results = manager.revalidate_symbol(sym)
    detail = _build_symbol_detail(sym, catalog=catalog, registry=registry)
    return RevalidateSymbolResponse(
        symbol=sym,
        revalidated_segments=results,
        detail=detail,
    )


@router.get("/library/{symbol}/export")
async def export_validation_report(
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
    paths = cast(AstraPaths, request.app.state.paths)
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
    paths = cast(AstraPaths, request.app.state.paths)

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
