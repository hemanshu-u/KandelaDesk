"""Structured error definitions and consistent JSON error response models."""

from __future__ import annotations

from enum import StrEnum
from typing import Any

from pydantic import BaseModel, Field


class ErrorCode(StrEnum):
    """Canonical machine-readable error codes returned by REST and WebSocket endpoints."""

    BAD_REQUEST = "BAD_REQUEST"
    UNAUTHORIZED = "UNAUTHORIZED"
    FORBIDDEN = "FORBIDDEN"
    NOT_FOUND = "NOT_FOUND"
    CONFLICT = "CONFLICT"
    VALIDATION_ERROR = "VALIDATION_ERROR"
    UNSUPPORTED_OPERATION = "UNSUPPORTED_OPERATION"
    STORAGE_ERROR = "STORAGE_ERROR"
    INTERNAL_ERROR = "INTERNAL_ERROR"


class ErrorBody(BaseModel):
    """Inner error payload matching the standard REST error contract."""

    code: str
    message: str
    details: dict[str, Any] = Field(default_factory=dict)


class ErrorResponse(BaseModel):
    """Top-level REST error envelope: `{ "error": { "code", "message", "details" } }`."""

    error: ErrorBody


class KandelaError(Exception):
    """Base domain/application exception mapped cleanly to HTTP error responses."""

    def __init__(
        self,
        message: str,
        *,
        code: ErrorCode = ErrorCode.INTERNAL_ERROR,
        api_code: str | None = None,
        status_code: int = 500,
        details: dict[str, Any] | None = None,
    ) -> None:
        super().__init__(message)
        self.message = message
        self.code = code
        self.api_code = api_code
        self.status_code = status_code
        self.details = details or {}


class BadRequestError(KandelaError):
    """Raised when caller inputs violate semantic preconditions."""

    def __init__(self, message: str, details: dict[str, Any] | None = None) -> None:
        super().__init__(
            message,
            code=ErrorCode.BAD_REQUEST,
            status_code=400,
            details=details,
        )


class UnauthorizedError(KandelaError):
    """Raised when an auth token is missing or invalid."""

    def __init__(
        self,
        message: str = "Missing or invalid authentication token.",
        details: dict[str, Any] | None = None,
    ) -> None:
        super().__init__(
            message,
            code=ErrorCode.UNAUTHORIZED,
            status_code=401,
            details=details,
        )


class NotFoundError(KandelaError):
    """Raised when a requested resource does not exist."""

    def __init__(self, message: str, details: dict[str, Any] | None = None) -> None:
        super().__init__(
            message,
            code=ErrorCode.NOT_FOUND,
            status_code=404,
            details=details,
        )


class ConflictError(KandelaError):
    """Raised on uniqueness or state conflicts."""

    def __init__(
        self,
        message: str,
        details: dict[str, Any] | None = None,
        *,
        api_code: str | None = None,
    ) -> None:
        super().__init__(
            message,
            code=ErrorCode.CONFLICT,
            api_code=api_code,
            status_code=409,
            details=details,
        )


class UnsupportedOperationError(KandelaError):
    """Raised when a capability (e.g. live streaming on FileProvider) is unsupported."""

    def __init__(self, message: str, details: dict[str, Any] | None = None) -> None:
        super().__init__(
            message,
            code=ErrorCode.UNSUPPORTED_OPERATION,
            status_code=501,
            details=details,
        )


class StorageError(KandelaError):
    """Raised on SQLite or DuckDB/Parquet read/write failures."""

    def __init__(self, message: str, details: dict[str, Any] | None = None) -> None:
        super().__init__(
            message,
            code=ErrorCode.STORAGE_ERROR,
            status_code=500,
            details=details,
        )


class EngineDomainError(KandelaError):
    """Wraps a deterministic trading-engine error preserving its stable EngineErrorCode."""

    def __init__(
        self,
        *,
        engine_code: str,
        message: str,
        status_code: int = 400,
        details: dict[str, Any] | None = None,
    ) -> None:
        base_code = ErrorCode.BAD_REQUEST
        if status_code == 404:
            base_code = ErrorCode.NOT_FOUND
        elif status_code == 409:
            base_code = ErrorCode.CONFLICT
        elif status_code == 501:
            base_code = ErrorCode.UNSUPPORTED_OPERATION
        merged = dict(details or {})
        merged.setdefault("engine_error_code", engine_error_code_str := engine_code)
        super().__init__(
            message,
            code=base_code,
            api_code=engine_error_code_str,
            status_code=status_code,
            details=merged,
        )


class FieldValidationError(KandelaError):
    """Raised when session or form inputs fail domain validation with field-level details."""

    def __init__(
        self,
        message: str,
        *,
        field_errors: dict[str, dict[str, str]] | None = None,
        api_code: str = "VALIDATION_ERROR",
        details: dict[str, Any] | None = None,
    ) -> None:
        merged = dict(details or {})
        if field_errors:
            merged["field_errors"] = field_errors
        super().__init__(
            message,
            code=ErrorCode.VALIDATION_ERROR,
            api_code=api_code,
            status_code=422,
            details=merged,
        )


class SessionReadOnlyError(KandelaError):
    """Raised when a state-mutating call targets an ended read-only backtest session."""

    def __init__(
        self,
        message: str = "Session is ended and open read-only; no changes are allowed.",
        *,
        session_id: str | None = None,
        details: dict[str, Any] | None = None,
    ) -> None:
        merged = dict(details or {})
        if session_id is not None:
            merged["session_id"] = session_id
        super().__init__(
            message,
            code=ErrorCode.CONFLICT,
            api_code="session_read_only",
            status_code=409,
            details=merged,
        )
