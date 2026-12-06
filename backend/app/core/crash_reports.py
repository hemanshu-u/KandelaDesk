"""Local crash report writer and global backend exception hooks (no network/telemetry)."""

from __future__ import annotations

import asyncio
import json
import logging
import os
import platform
import sys
import threading
import traceback
import uuid
from collections import deque
from pathlib import Path
from types import TracebackType
from typing import Any

from app.core.constants import APP_VERSION
from app.core.paths import KandelaPaths
from app.core.timeframes import format_iso_utc, utc_now

logger = logging.getLogger("kandeladesk.crash")

MAX_CRASH_REPORTS = 30
MAX_LOG_LINES = 60


def _read_tail_lines(path: Path, max_lines: int = MAX_LOG_LINES) -> list[str]:
    if not path.is_file():
        return []
    try:
        with path.open("r", encoding="utf-8", errors="replace") as fh:
            return [line.rstrip("\r\n") for line in deque(fh, maxlen=max_lines)]
    except OSError:
        return []


def _prune_old_reports(crash_dir: Path, keep: int = MAX_CRASH_REPORTS) -> None:
    try:
        files = sorted(
            (p for p in crash_dir.glob("crash-*.json") if p.is_file()),
            key=lambda p: p.stat().st_mtime,
            reverse=True,
        )
        for stale in files[keep:]:
            stale.unlink(missing_ok=True)
    except OSError:
        pass


def write_crash_report(
    paths: KandelaPaths,
    *,
    source: str,
    exc_type: type[BaseException] | None = None,
    exc_value: BaseException | None = None,
    exc_tb: TracebackType | None = None,
    message: str | None = None,
    stack_text: str | None = None,
    context: dict[str, Any] | None = None,
) -> Path | None:
    """Persist a structured local crash report JSON file under `logs/crashes/`."""
    try:
        crash_dir = paths.logs_dir / "crashes"
        crash_dir.mkdir(parents=True, exist_ok=True)

        now = utc_now()
        stamp = now.strftime("%Y%m%dT%H%M%SZ")
        short_id = uuid.uuid4().hex[:6]
        target = crash_dir / f"crash-{stamp}-{source}-{short_id}.json"

        resolved_stack = stack_text
        if resolved_stack is None and exc_value is not None:
            resolved_stack = "".join(
                traceback.format_exception(
                    exc_type or type(exc_value),
                    exc_value,
                    exc_tb if exc_tb is not None else exc_value.__traceback__,
                )
            )

        payload: dict[str, Any] = {
            "ts_utc": format_iso_utc(now),
            "process": f"kandeladesk-{source}",
            "pid": os.getpid(),
            "app_version": APP_VERSION,
            "python_version": platform.python_version(),
            "platform": platform.platform(),
            "exception_type": (
                exc_type.__name__
                if exc_type is not None
                else (type(exc_value).__name__ if exc_value is not None else "Error")
            ),
            "message": message or (str(exc_value) if exc_value is not None else "Unexpected error"),
            "stack": resolved_stack or "",
            "context": context or {},
            "recent_backend_logs": _read_tail_lines(paths.backend_log_path),
            "recent_electron_logs": _read_tail_lines(paths.logs_dir / "electron.log"),
        }

        tmp = crash_dir / f".{target.name}.{os.getpid()}.tmp"
        tmp.write_text(json.dumps(payload, indent=2, ensure_ascii=True), encoding="utf-8")
        os.replace(tmp, target)
        _prune_old_reports(crash_dir)
        return target
    except Exception as report_exc:
        logger.warning("Failed to write local crash report: %s", report_exc)
        return None


def install_backend_crash_hooks(paths: KandelaPaths) -> None:
    """Attach global `sys.excepthook` and `threading.excepthook` writers cleanly."""
    prev_sys_hook = sys.excepthook
    prev_thread_hook = threading.excepthook

    def _sys_hook(
        exc_type: type[BaseException],
        exc_value: BaseException,
        exc_tb: TracebackType | None,
    ) -> Any:
        if not issubclass(exc_type, KeyboardInterrupt):
            report_path = write_crash_report(
                paths,
                source="sidecar-main",
                exc_type=exc_type,
                exc_value=exc_value,
                exc_tb=exc_tb,
            )
            logger.critical(
                "Unhandled sidecar exception (%s); local crash report saved at %s",
                exc_type.__name__,
                report_path,
            )
        return prev_sys_hook(exc_type, exc_value, exc_tb)

    def _thread_hook(args: threading.ExceptHookArgs) -> Any:
        if args.exc_value is not None and not issubclass(args.exc_type, SystemExit):
            report_path = write_crash_report(
                paths,
                source="sidecar-thread",
                exc_type=args.exc_type,
                exc_value=args.exc_value,
                exc_tb=args.exc_traceback,
                context={"thread_name": args.thread.name if args.thread else "unknown"},
            )
            logger.error(
                "Unhandled thread exception in %s; crash report at %s",
                args.thread.name if args.thread else "unknown",
                report_path,
            )
        return prev_thread_hook(args)

    sys.excepthook = _sys_hook
    threading.excepthook = _thread_hook


def attach_asyncio_crash_handler(
    loop: asyncio.AbstractEventLoop,
    paths: KandelaPaths,
) -> None:
    """Attach an asyncio loop exception handler that writes local crash reports."""
    prev_handler = loop.get_exception_handler()

    def _loop_handler(
        active_loop: asyncio.AbstractEventLoop,
        context: dict[str, Any],
    ) -> None:
        exc = context.get("exception")
        msg = str(context.get("message") or "Unhandled asyncio exception")
        write_crash_report(
            paths,
            source="sidecar-asyncio",
            exc_type=type(exc) if isinstance(exc, BaseException) else None,
            exc_value=exc if isinstance(exc, BaseException) else None,
            message=msg,
            context={"task": repr(context.get("future") or context.get("task") or "")},
        )
        if prev_handler is not None:
            prev_handler(active_loop, context)
        else:
            active_loop.default_exception_handler(context)

    loop.set_exception_handler(_loop_handler)
