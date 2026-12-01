"""Pydantic models for financial instruments and trading specifications."""

from __future__ import annotations

from enum import StrEnum

from pydantic import BaseModel, Field, field_validator, model_validator


class AssetClass(StrEnum):
    """Canonical instrument asset class categories."""

    FOREX = "forex"
    METAL = "metal"
    INDEX = "index"
    CRYPTO = "crypto"
    STOCK = "stock"
    COMMODITY = "commodity"
    OTHER = "other"


class MarginMode(StrEnum):
    """Instrument margin calculation mode (Phase 4A uses standard; extensible later)."""

    STANDARD = "standard"


class TradingHoursHint(BaseModel):
    """Optional descriptive market schedule metadata (for display/session hints)."""

    timezone: str = Field(default="UTC", min_length=1)
    sessions: list[str] = Field(default_factory=list)
    notes: str | None = None


class Instrument(BaseModel):
    """Canonical instrument specification stored in the InstrumentRegistry."""

    symbol: str = Field(min_length=1, max_length=64)
    display_name: str = Field(min_length=1, max_length=128)
    asset_class: AssetClass
    digits: int = Field(ge=0, le=10)
    pip_size: float = Field(gt=0.0)
    tick_size: float = Field(gt=0.0)
    tick_value: float = Field(gt=0.0)
    contract_size: float = Field(gt=0.0)
    lot_min: float = Field(gt=0.0)
    lot_max: float = Field(gt=0.0)
    lot_step: float = Field(gt=0.0)
    base_currency: str = Field(min_length=1, max_length=16)
    quote_currency: str = Field(min_length=1, max_length=16)
    margin_currency: str = Field(min_length=1, max_length=16)
    margin_mode: MarginMode = Field(default_factory=lambda: MarginMode.STANDARD)
    trading_hours: TradingHoursHint | None = None
    broker_aliases: list[str] = Field(default_factory=list)

    @field_validator("symbol", "display_name", "base_currency", "quote_currency", "margin_currency")
    @classmethod
    def strip_required_text(cls, value: str) -> str:
        """Trim surrounding whitespace and reject blank strings."""
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Field must not be empty or whitespace.")
        return cleaned

    @field_validator("broker_aliases")
    @classmethod
    def clean_aliases(cls, aliases: list[str]) -> list[str]:
        """Trim aliases, drop blanks, and deduplicate while preserving order."""
        seen: set[str] = set()
        result: list[str] = []
        for raw in aliases:
            alias = raw.strip()
            key = alias.casefold()
            if alias and key not in seen:
                seen.add(key)
                result.append(alias)
        return result

    @model_validator(mode="after")
    def validate_lot_bounds(self) -> Instrument:
        """Ensure lot sizing constraints are self-consistent."""
        if self.lot_max < self.lot_min:
            raise ValueError("lot_max must be greater than or equal to lot_min.")
        if self.lot_step > self.lot_max:
            raise ValueError("lot_step must not exceed lot_max.")
        return self
