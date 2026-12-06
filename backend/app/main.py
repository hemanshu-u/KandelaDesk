"""FastAPI application factory, lifecycle hooks, middleware, and error handlers."""

from __future__ import annotations

import asyncio
import logging
import os
import signal
import time
import uuid
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager, suppress

from fastapi import FastAPI, Request, Response
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException

from app.alerts import AlertRepository, AlertRuntime
from app.analytics import AnalyticsService, AnalyticsSettingsRepository
from app.api.alerts import router as alerts_router
from app.api.analytics import router as analytics_router
from app.api.backups import router as backups_router
from app.api.chart import router as chart_router
from app.api.chart_templates import router as chart_templates_router
from app.api.data import router as data_router
from app.api.drawings import router as drawings_router
from app.api.health import router as health_router
from app.api.indicators import router as indicators_router
from app.api.instruments import router as instruments_router
from app.api.journal import router as journal_router
from app.api.replay import ReplayWsBroadcaster
from app.api.replay import router as replay_router
from app.api.sessions import SessionWsBroadcaster
from app.api.sessions import router as sessions_router
from app.api.sessions import templates_router as session_templates_router
from app.api.settings import router as settings_router
from app.api.system import router as system_router
from app.api.trading import TradingWsBroadcaster
from app.api.trading import router as trading_router
from app.backups import BackupManager
from app.candles import CandleCache, CandleService
from app.chart_templates import ChartTemplateRepository
from app.core.config import Settings
from app.core.constants import API_V1_PREFIX, APP_NAME, REQUEST_ID_HEADER
from app.core.crash_reports import (
    attach_asyncio_crash_handler,
    install_backend_crash_hooks,
    write_crash_report,
)
from app.core.errors import ErrorBody, ErrorCode, ErrorResponse, KandelaError
from app.core.logging import close_logging, configure_logging, reset_request_id, set_request_id
from app.core.watchdog import ParentProcessWatchdog
from app.db.connection import SQLiteConnectionManager
from app.db.migrations import has_pending_migrations, run_migrations
from app.db.repositories import DataCatalogRepository, SettingsRepository
from app.drawings.repository import DrawingRepository
from app.health import IntegrityService
from app.indicators import (
    DEFAULT_INDICATOR_REGISTRY,
    IndicatorRepository,
    IndicatorRuntime,
)
from app.ingestion.importer import ImportJobManager, clean_orphaned_staging_dirs
from app.instruments.registry import SqliteInstrumentRegistry
from app.journal import JournalRepository
from app.market.duckdb_store import DuckDBMarketStore
from app.providers.file_provider import FileProvider
from app.replay import ReplayManager, ReplayPositionRepository
from app.sessions import SessionManager, SessionRepository
from app.trading import TradingManager
from app.ws.hub import WebSocketHub
from app.ws.hub import router as ws_router

logger = logging.getLogger("kandeladesk.main")


def _error_json_response(
    *,
    status_code: int,
    code: str,
    message: str,
    request_id: str,
    details: dict[str, object] | None = None,
) -> JSONResponse:
    merged_details: dict[str, object] = {"request_id": request_id}
    if details:
        merged_details.update(details)
    body = ErrorResponse(
        error=ErrorBody(code=code, message=message, details=merged_details)
    )
    return JSONResponse(
        status_code=status_code,
        content=body.model_dump(),
        headers={REQUEST_ID_HEADER: request_id},
    )


def _default_shutdown_trigger() -> None:
    """Trigger process termination signal for graceful sidecar exit."""
    os.kill(os.getpid(), signal.SIGTERM)


def create_app(
    settings: Settings | None = None,
    *,
    console_logging: bool | None = None,
    shutdown_callback: Callable[[], None] | None = None,
) -> FastAPI:
    """Create and configure the FastAPI application instance."""
    resolved_settings = settings or Settings()
    paths = resolved_settings.resolve_paths()
    paths.ensure_exists()

    enable_console = (
        console_logging
        if console_logging is not None
        else resolved_settings.dev_mode
    )
    configure_logging(
        paths.backend_log_path,
        level=resolved_settings.log_level,
        console=enable_console,
    )
    install_backend_crash_hooks(paths)
    for legacy_name, primary_name in resolved_settings.deprecated_env_vars_used:
        logger.warning(
            "Environment variable %s is deprecated; use %s instead.",
            legacy_name,
            primary_name,
        )

    backup_manager = BackupManager(paths)
    sqlite_mgr = SQLiteConnectionManager(paths.sqlite_path)
    if has_pending_migrations(sqlite_mgr):
        try:
            pre_rec = backup_manager.maybe_create_pre_migration_backup()
            if pre_rec is not None:
                logger.info("Created pre-migration backup %s", pre_rec.backup_id)
        except Exception as exc:
            logger.warning("Pre-migration backup skipped due to error: %s", exc)
    schema_version = run_migrations(sqlite_mgr)
    removed_staging = clean_orphaned_staging_dirs(paths.staging_dir)
    if removed_staging:
        logger.warning(
            "Cleaned %d orphaned import staging director(ies) from previous run.",
            removed_staging,
        )

    duckdb_store = DuckDBMarketStore(paths.market_dir)
    ws_hub = WebSocketHub()
    settings_repo = SettingsRepository(sqlite_mgr)
    ws_prefs = settings_repo.get_workspace_preferences()
    auto_daily_raw = ws_prefs.get("backup_auto_daily", True)
    retention_raw = ws_prefs.get("backup_retention_count", 7)
    try:
        backup_retention = max(1, min(90, int(retention_raw)))
    except (TypeError, ValueError):
        backup_retention = 7
    if bool(auto_daily_raw):
        try:
            daily_rec = backup_manager.maybe_create_daily_backup(
                retention_count=backup_retention
            )
            if daily_rec is not None:
                logger.info("Created daily backup %s", daily_rec.backup_id)
        except Exception as exc:
            logger.warning("Automatic daily backup skipped due to error: %s", exc)
    catalog_repo = DataCatalogRepository(sqlite_mgr)
    registry = SqliteInstrumentRegistry(sqlite_mgr)
    registry.seed_presets()
    file_provider = FileProvider(duckdb_store, catalog=catalog_repo)
    candle_cache = CandleCache(paths.candle_cache_dir)
    candle_service = CandleService(
        provider=file_provider,
        catalog=catalog_repo,
        settings_repo=settings_repo,
        registry=registry,
        cache=candle_cache,
    )
    import_manager = ImportJobManager(
        paths=paths,
        store=duckdb_store,
        catalog=catalog_repo,
        registry=registry,
        ws_broadcast=ws_hub.broadcast,
    )
    replay_pos_repo = ReplayPositionRepository(sqlite_mgr)
    replay_broadcaster = ReplayWsBroadcaster(ws_hub, candle_service)
    replay_manager = ReplayManager(
        file_provider,
        replay_pos_repo,
        anchor_getter=settings_repo.get_daily_candle_anchor,
        instrument_getter=registry.get,
        data_version_getter=catalog_repo.get_symbol_data_version,
        on_state=replay_broadcaster.on_state,
        on_tick=replay_broadcaster.on_tick,
        on_event=replay_broadcaster.on_event,
    )
    replay_broadcaster.bind_manager(replay_manager)
    trading_manager = TradingManager(
        replay_manager=replay_manager,
        instrument_getter=registry.get,
    )
    trading_broadcaster = TradingWsBroadcaster(ws_hub, trading_manager)
    trading_manager.set_callbacks(
        on_state=trading_broadcaster.on_state,
        on_update=trading_broadcaster.on_update,
        on_event=trading_broadcaster.on_event,
        on_rewound=trading_broadcaster.on_rewound,
        on_progress=trading_broadcaster.on_progress,
    )
    replay_broadcaster.bind_trading_broadcaster(trading_broadcaster)

    drawing_repo = DrawingRepository(sqlite_mgr)
    indicator_registry = DEFAULT_INDICATOR_REGISTRY
    indicator_repo = IndicatorRepository(sqlite_mgr, indicator_registry)
    indicator_runtime = IndicatorRuntime(
        repo=indicator_repo,
        registry=indicator_registry,
        candle_service=candle_service,
    )
    replay_broadcaster.bind_indicator_runtime(indicator_runtime)
    alert_repo = AlertRepository(sqlite_mgr)
    alert_runtime = AlertRuntime(
        repo=alert_repo,
        ws_hub=ws_hub,
        indicator_runtime=indicator_runtime,
    )
    replay_broadcaster.bind_alert_runtime(alert_runtime)
    session_repo = SessionRepository(sqlite_mgr, paths.sessions_dir)
    journal_repo = JournalRepository(sqlite_mgr, paths.sessions_dir)
    analytics_settings_repo = AnalyticsSettingsRepository(sqlite_mgr)
    chart_template_repo = ChartTemplateRepository(sqlite_mgr, indicator_registry)
    session_broadcaster = SessionWsBroadcaster(ws_hub)
    session_manager = SessionManager(
        repo=session_repo,
        provider=file_provider,
        catalog=catalog_repo,
        settings_repo=settings_repo,
        registry=registry,
        candle_service=candle_service,
        replay_manager=replay_manager,
        trading_manager=trading_manager,
        drawing_repo=drawing_repo,
        indicator_repo=indicator_repo,
        alert_repo=alert_repo,
        journal_repo=journal_repo,
        chart_template_repo=chart_template_repo,
        on_session_state=session_broadcaster.on_session_state,
        on_end_of_range=session_broadcaster.on_end_of_range,
        on_session_finished=session_broadcaster.on_session_finished,
    )
    analytics_service = AnalyticsService(
        session_repo=session_repo,
        session_manager=session_manager,
        journal_repo=journal_repo,
        analytics_settings_repo=analytics_settings_repo,
        settings_repo=settings_repo,
    )
    integrity_service = IntegrityService(
        paths=paths,
        sqlite_mgr=sqlite_mgr,
        duckdb_store=duckdb_store,
        candle_cache=candle_cache,
        catalog_repo=catalog_repo,
    )
    session_manager.bind_analytics_service(analytics_service)
    trading_broadcaster.bind_session_manager(session_manager)
    alert_runtime.bind_session_manager(session_manager)
    replay_broadcaster.bind_session_manager(session_manager)

    logger.info(
        "Initialized %s backend (sqlite schema v%d, data_dir=%s)",
        APP_NAME,
        schema_version,
        paths.data_dir,
    )

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        watchdog: ParentProcessWatchdog | None = None
        if resolved_settings.parent_pid is not None:
            watchdog = ParentProcessWatchdog(resolved_settings.parent_pid)
            watchdog.start()
            logger.info(
                "Started parent-process watchdog for pid=%s",
                resolved_settings.parent_pid,
            )
        loop = asyncio.get_running_loop()
        attach_asyncio_crash_handler(loop, paths)
        integrity_task = loop.create_task(integrity_service.run_checks_async())
        try:
            yield
        finally:
            if not integrity_task.done():
                integrity_task.cancel()
                with suppress(asyncio.CancelledError, Exception):
                    await integrity_task
            await session_manager.shutdown()
            await trading_manager.shutdown()
            await replay_manager.shutdown()
            duckdb_store.close_all()
            if watchdog is not None:
                watchdog.stop()
            logger.info("KandelaDesk backend shutdown complete.")
            close_logging()

    app = FastAPI(
        title="KandelaDesk Backend API",
        version=resolved_settings.backend_version,
        lifespan=lifespan,
        docs_url="/docs" if resolved_settings.dev_mode else None,
        redoc_url=None,
        responses={
            401: {"model": ErrorResponse},
            404: {"model": ErrorResponse},
            422: {"model": ErrorResponse},
            500: {"model": ErrorResponse},
        },
    )

    app.state.settings = resolved_settings
    app.state.paths = paths
    app.state.backup_manager = backup_manager
    app.state.sqlite = sqlite_mgr
    app.state.duckdb = duckdb_store
    app.state.ws_hub = ws_hub
    app.state.settings_repo = settings_repo
    app.state.catalog_repo = catalog_repo
    app.state.registry = registry
    app.state.file_provider = file_provider
    app.state.candle_cache = candle_cache
    app.state.candle_service = candle_service
    app.state.import_manager = import_manager
    app.state.replay_pos_repo = replay_pos_repo
    app.state.replay_manager = replay_manager
    app.state.trading_manager = trading_manager
    app.state.drawing_repo = drawing_repo
    app.state.indicator_registry = indicator_registry
    app.state.indicator_repo = indicator_repo
    app.state.indicator_runtime = indicator_runtime
    app.state.alert_repo = alert_repo
    app.state.alert_runtime = alert_runtime
    app.state.session_repo = session_repo
    app.state.session_manager = session_manager
    app.state.journal_repo = journal_repo
    app.state.analytics_settings_repo = analytics_settings_repo
    app.state.chart_template_repo = chart_template_repo
    app.state.analytics_service = analytics_service
    app.state.integrity_service = integrity_service
    app.state.started_monotonic = time.monotonic()
    app.state.shutdown_callback = shutdown_callback or _default_shutdown_trigger

    app.add_middleware(
        CORSMiddleware,
        allow_origin_regex=r"^(https?://(localhost|127\.0\.0\.1)(:\d+)?|null|file://)$",
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
        expose_headers=[REQUEST_ID_HEADER],
    )

    @app.middleware("http")
    async def request_id_middleware(
        request: Request,
        call_next: Callable[[Request], Awaitable[Response]],
    ) -> Response:
        incoming_id = request.headers.get(REQUEST_ID_HEADER, "").strip()
        request_id = incoming_id if incoming_id else uuid.uuid4().hex
        request.state.request_id = request_id
        token = set_request_id(request_id)
        try:
            response = await call_next(request)
            response.headers[REQUEST_ID_HEADER] = request_id
            logger.info("%s %s -> %s", request.method, request.url.path, response.status_code)
            return response
        finally:
            reset_request_id(token)

    @app.exception_handler(KandelaError)
    async def handle_kandela_error(request: Request, exc: KandelaError) -> JSONResponse:
        request_id = getattr(request.state, "request_id", "-")
        err_code = exc.api_code or exc.code.value
        logger.warning("KandelaError [%s]: %s", err_code, exc.message)
        return _error_json_response(
            status_code=exc.status_code,
            code=err_code,
            message=exc.message,
            request_id=request_id,
            details=exc.details,
        )

    @app.exception_handler(RequestValidationError)
    async def handle_validation_error(
        request: Request,
        exc: RequestValidationError,
    ) -> JSONResponse:
        request_id = getattr(request.state, "request_id", "-")
        return _error_json_response(
            status_code=422,
            code=ErrorCode.VALIDATION_ERROR.value,
            message="Request validation failed.",
            request_id=request_id,
            details={"errors": jsonable_encoder(exc.errors(), custom_encoder={Exception: str})},
        )

    @app.exception_handler(StarletteHTTPException)
    async def handle_http_exception(
        request: Request,
        exc: StarletteHTTPException,
    ) -> JSONResponse:
        request_id = getattr(request.state, "request_id", "-")
        code = ErrorCode.NOT_FOUND.value if exc.status_code == 404 else ErrorCode.BAD_REQUEST.value
        return _error_json_response(
            status_code=exc.status_code,
            code=code,
            message=str(exc.detail),
            request_id=request_id,
            details={"status_code": exc.status_code},
        )

    @app.exception_handler(Exception)
    async def handle_unexpected_error(request: Request, exc: Exception) -> JSONResponse:
        request_id = getattr(request.state, "request_id", "-")
        logger.exception("Unhandled backend exception: %s", exc)
        write_crash_report(
            paths,
            source="sidecar-http",
            exc_type=type(exc),
            exc_value=exc,
            exc_tb=exc.__traceback__,
            context={"method": request.method, "path": request.url.path, "request_id": request_id},
        )
        return _error_json_response(
            status_code=500,
            code=ErrorCode.INTERNAL_ERROR.value,
            message="An unexpected internal server error occurred.",
            request_id=request_id,
        )

    app.include_router(health_router, prefix=API_V1_PREFIX)
    app.include_router(system_router, prefix=API_V1_PREFIX)
    app.include_router(settings_router, prefix=API_V1_PREFIX)
    app.include_router(backups_router, prefix=API_V1_PREFIX)
    app.include_router(instruments_router, prefix=API_V1_PREFIX)
    app.include_router(data_router, prefix=API_V1_PREFIX)
    app.include_router(chart_router, prefix=API_V1_PREFIX)
    app.include_router(chart_templates_router, prefix=API_V1_PREFIX)
    app.include_router(replay_router, prefix=API_V1_PREFIX)
    app.include_router(trading_router, prefix=API_V1_PREFIX)
    app.include_router(sessions_router, prefix=API_V1_PREFIX)
    app.include_router(session_templates_router, prefix=API_V1_PREFIX)
    app.include_router(drawings_router, prefix=API_V1_PREFIX)
    app.include_router(indicators_router, prefix=API_V1_PREFIX)
    app.include_router(alerts_router, prefix=API_V1_PREFIX)
    app.include_router(analytics_router, prefix=API_V1_PREFIX)
    app.include_router(journal_router, prefix=API_V1_PREFIX)
    app.include_router(ws_router)

    return app
