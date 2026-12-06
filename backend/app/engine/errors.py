"""Structured error codes and exception types for the headless trading engine."""

from __future__ import annotations

from enum import StrEnum


class EngineErrorCode(StrEnum):
    """Machine-readable rejection and validation error codes."""

    UNKNOWN_SYMBOL = "UNKNOWN_SYMBOL"
    INVALID_CONFIG = "INVALID_CONFIG"
    INVALID_VOLUME = "INVALID_VOLUME"
    INVALID_PRICE = "INVALID_PRICE"
    INVALID_STOP_LOSS = "INVALID_STOP_LOSS"
    INVALID_TAKE_PROFIT = "INVALID_TAKE_PROFIT"
    INVALID_ORDER = "INVALID_ORDER"
    ORDER_NOT_FOUND = "ORDER_NOT_FOUND"
    ORDER_NOT_PENDING = "ORDER_NOT_PENDING"
    POSITION_NOT_FOUND = "POSITION_NOT_FOUND"
    POSITION_NOT_OPEN = "POSITION_NOT_OPEN"
    POSITION_NOT_CLOSED = "POSITION_NOT_CLOSED"
    MISSING_CONVERSION_RATE = "MISSING_CONVERSION_RATE"
    MISSING_MARKET_PRICE = "MISSING_MARKET_PRICE"
    INSUFFICIENT_MARGIN = "INSUFFICIENT_MARGIN"
    ACCOUNT_LOCKED = "ACCOUNT_LOCKED"
    RISK_RULE_REJECTED = "RISK_RULE_REJECTED"
    OCO_CONFLICT = "OCO_CONFLICT"
    NON_MONOTONIC_BAR = "NON_MONOTONIC_BAR"
    UNSUPPORTED_MARGIN_MODE = "UNSUPPORTED_MARGIN_MODE"
    UNSUPPORTED_OPERATION = "UNSUPPORTED_OPERATION"
    SERIALIZATION_ERROR = "SERIALIZATION_ERROR"


class EngineError(Exception):
    """Base error raised for engine configuration, invariant, or runtime violations."""

    def __init__(
        self,
        code: EngineErrorCode,
        message: str,
        details: dict[str, str] | None = None,
    ) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.details: dict[str, str] = details or {}


class EngineConfigError(EngineError):
    """Raised when AccountConfig or instrument setup contains invalid parameters."""


class NonMonotonicBarError(EngineError):
    """Raised when a bar timestamp for a symbol is not strictly later than the previous bar."""
