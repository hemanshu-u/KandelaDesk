"""System diagnostics and sidecar lifecycle router."""

from __future__ import annotations

import asyncio
import logging
import os
import platform
import sys
from typing import cast

from fastapi import APIRouter, Depends, Request

from app.api.deps import require_auth
from app.api.schemas import ShutdownResponse, SystemInfoResponse
from app.core.paths import AstraPaths

logger = logging.getLogger("trading_astra.api.system")

router = APIRouter(prefix="/system", tags=["system"], dependencies=[Depends(require_auth)])


@router.get("/info", response_model=SystemInfoResponse)
async def get_system_info(request: Request) -> SystemInfoResponse:
    """Return host OS, Python runtime, and resolved storage/log directory paths."""
    paths = cast(AstraPaths, request.app.state.paths)
    return SystemInfoResponse(
        os=platform.system(),
        os_version=platform.version(),
        architecture=platform.machine(),
        python_version=sys.version.split()[0],
        data_dir=str(paths.data_dir),
        db_dir=str(paths.db_dir),
        market_dir=str(paths.market_dir),
        logs_dir=str(paths.logs_dir),
        pid=os.getpid(),
    )


@router.post("/shutdown", response_model=ShutdownResponse)
async def shutdown_sidecar(request: Request) -> ShutdownResponse:
    """Initiate a clean sidecar shutdown when requested by the owning Electron host."""
    logger.info("Graceful shutdown requested via /api/v1/system/shutdown")
    stop_callback = getattr(request.app.state, "shutdown_callback", None)
    if callable(stop_callback):
        loop = asyncio.get_running_loop()
        loop.call_later(0.05, stop_callback)
    return ShutdownResponse(status="shutting_down")
