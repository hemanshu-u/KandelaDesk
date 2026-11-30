"""Daily candle anchor models, presets, and backward-compatible parsing."""

from __future__ import annotations

import hashlib
import json
import re
from typing import Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from pydantic import BaseModel, Field, field_validator

from app.core.errors import BadRequestError

_TIME_HHMM_RE = re.compile(r"^(?:[01]\d|2[0-3]):[0-5]\d$")
_OFFSET_LIKE_RE = re.compile(r"^(?:[+-]\d{2}:?\d{2}|UTC[+-].+|GMT[+-].+)$", re.IGNORECASE)


def validate_iana_timezone(tz: str) -> str:
    """Validate and return an IANA timezone name, rejecting bare numeric offsets."""
    cleaned = tz.strip()
    if not cleaned or _OFFSET_LIKE_RE.match(cleaned):
        raise BadRequestError(
            f"Daily candle anchor requires a valid IANA timezone, got {tz!r}.",
            details={"tz": tz},
        )
    try:
        ZoneInfo(cleaned)
    except (ZoneInfoNotFoundError, ValueError) as exc:
        raise BadRequestError(
            f"Invalid IANA timezone for daily candle anchor: {tz!r}.",
            details={"tz": tz},
        ) from exc
    return cleaned


def validate_hhmm(value: str) -> str:
    """Validate a 24-hour `HH:MM` clock string."""
    cleaned = value.strip()
    if not _TIME_HHMM_RE.match(cleaned):
        raise BadRequestError(
            f"Anchor time must be HH:MM (00:00..23:59), got {value!r}.",
            details={"time": value},
        )
    return cleaned


class DailyCandleAnchor(BaseModel):
    """Structured daily/weekly/monthly anchor boundary in an IANA timezone."""

    tz: str = Field(default="America/New_York", min_length=1)
    time: str = Field(default="17:00", min_length=5, max_length=5)

    @field_validator("tz")
    @classmethod
    def _check_tz(cls, value: str) -> str:
        return validate_iana_timezone(value)

    @field_validator("time")
    @classmethod
    def _check_time(cls, value: str) -> str:
        return validate_hhmm(value)

    @property
    def hour(self) -> int:
        return int(self.time.split(":")[0])

    @property
    def minute(self) -> int:
        return int(self.time.split(":")[1])

    @property
    def preset_name(self) -> str | None:
        """Return matching named preset label if this anchor equals a built-in preset."""
        for label, preset in DAILY_ANCHOR_PRESETS.items():
            if self.tz == preset.tz and self.time == preset.time:
                return label
        return None

    @property
    def display_label(self) -> str:
        preset = self.preset_name
        if preset is not None:
            return preset
        return f"{self.tz} {self.time}"

    @property
    def cache_key(self) -> str:
        """Deterministic filesystem-safe key unique to `(tz, time)`."""
        canonical = f"{self.tz}|{self.time}"
        digest = hashlib.sha256(canonical.encode("utf-8")).hexdigest()[:12]
        safe_tz = re.sub(r"[^A-Za-z0-9._-]+", "_", self.tz)
        safe_time = self.time.replace(":", "")
        return f"{safe_tz}_{safe_time}_{digest}"

    def to_storage_json(self) -> str:
        """Serialize concisely for SQLite `settings.value`."""
        return json.dumps({"tz": self.tz, "time": self.time}, separators=(",", ":"))


DAILY_ANCHOR_PRESETS: dict[str, DailyCandleAnchor] = {
    "NY 17:00": DailyCandleAnchor(tz="America/New_York", time="17:00"),
    "UTC 00:00": DailyCandleAnchor(tz="UTC", time="00:00"),
    "IST 00:00": DailyCandleAnchor(tz="Asia/Kolkata", time="00:00"),
}


def default_daily_candle_anchor() -> DailyCandleAnchor:
    """Return the default Phase 2 daily candle anchor (`NY 17:00`)."""
    return DAILY_ANCHOR_PRESETS["NY 17:00"].model_copy()


def parse_daily_candle_anchor(
    raw: str | dict[str, Any] | DailyCandleAnchor | None,
) -> DailyCandleAnchor:
    """Parse structured JSON, dict, preset name, or legacy Phase 1 plain `HH:MM` string."""
    if raw is None:
        return default_daily_candle_anchor()
    if isinstance(raw, DailyCandleAnchor):
        return raw.model_copy()
    if isinstance(raw, dict):
        return DailyCandleAnchor(
            tz=str(raw.get("tz", "America/New_York")),
            time=str(raw.get("time", "17:00")),
        )
    text = raw.strip()
    if not text:
        return default_daily_candle_anchor()
    if text in DAILY_ANCHOR_PRESETS:
        return DAILY_ANCHOR_PRESETS[text].model_copy()
    if text.startswith("{"):
        try:
            loaded = json.loads(text)
        except json.JSONDecodeError as exc:
            raise BadRequestError(
                f"Malformed daily_candle_anchor JSON: {exc}",
                details={"value": raw},
            ) from exc
        if not isinstance(loaded, dict):
            raise BadRequestError("daily_candle_anchor JSON must be an object.")
        return DailyCandleAnchor(
            tz=str(loaded.get("tz", "America/New_York")),
            time=str(loaded.get("time", "17:00")),
        )
    # Backward compatibility with Phase 1 plain HH:MM strings (interpreted in UTC)
    return DailyCandleAnchor(tz="UTC", time=validate_hhmm(text))
