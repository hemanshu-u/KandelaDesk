"""Structured logging with request ID correlation and rotating log files."""

from __future__ import annotations

import json
import logging
import sys
from contextvars import ContextVar
from datetime import UTC, datetime
from logging.handlers import RotatingFileHandler
from pathlib import Path
from typing import Any

_request_id_var: ContextVar[str] = ContextVar("request_id", default="-")

MAX_LOG_BYTES = 5 * 1024 * 1024
BACKUP_COUNT = 5


def get_request_id() -> str:
    """Return the active correlation request ID for the current async context."""
    return _request_id_var.get()


def set_request_id(request_id: str) -> Any:
    """Bind a request ID to the current async context and return the reset token."""
    return _request_id_var.set(request_id)


def reset_request_id(token: Any) -> None:
    """Restore the previous request ID context value."""
    _request_id_var.reset(token)


class RequestIdFilter(logging.Filter):
    """Inject the current context `request_id` onto every log record."""

    def filter(self, record: logging.LogRecord) -> bool:
        record.request_id = get_request_id()
        return True


class JsonLogFormatter(logging.Formatter):
    """Format log records as single-line JSON objects in UTC."""

    def format(self, record: logging.LogRecord) -> str:
        payload: dict[str, Any] = {
            "ts": datetime.now(UTC).isoformat(),
            "level": record.levelname,
            "logger": record.name,
            "request_id": getattr(record, "request_id", "-"),
            "message": record.getMessage(),
        }
        if record.exc_info:
            payload["exception"] = self.formatException(record.exc_info)
        return json.dumps(payload, ensure_ascii=True)


def configure_logging(
    log_path: Path,
    *,
    level: str = "INFO",
    console: bool = True,
) -> logging.Logger:
    """Configure rotating file + optional console logging for `trading_astra`."""
    log_path.parent.mkdir(parents=True, exist_ok=True)
    numeric_level = getattr(logging, level.upper(), logging.INFO)

    logger = logging.getLogger("trading_astra")
    logger.setLevel(numeric_level)
    logger.propagate = False

    # Close existing handlers so repeated app factory calls (e.g. pytest) stay clean.
    for handler in list(logger.handlers):
        logger.removeHandler(handler)
        handler.close()

    request_filter = RequestIdFilter()

    file_handler = RotatingFileHandler(
        log_path,
        maxBytes=MAX_LOG_BYTES,
        backupCount=BACKUP_COUNT,
        encoding="utf-8",
    )
    file_handler.setLevel(numeric_level)
    file_handler.setFormatter(JsonLogFormatter())
    file_handler.addFilter(request_filter)
    logger.addHandler(file_handler)

    if console:
        console_handler = logging.StreamHandler(sys.stdout)
        console_handler.setLevel(numeric_level)
        console_handler.setFormatter(
            logging.Formatter(
                "%(asctime)s [%(levelname)s] [req=%(request_id)s] %(name)s: %(message)s"
            )
        )
        console_handler.addFilter(request_filter)
        logger.addHandler(console_handler)

    return logger


def close_logging() -> None:
    """Flush and close all handlers attached to the `trading_astra` logger."""
    logger = logging.getLogger("trading_astra")
    for handler in list(logger.handlers):
        handler.flush()
        logger.removeHandler(handler)
        handler.close()
