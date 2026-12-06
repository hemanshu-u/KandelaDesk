"""Centralized configuration for the KandelaDesk backend."""

from __future__ import annotations

import secrets
from pathlib import Path
from typing import Any

from pydantic import Field, PrivateAttr, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

from app.core.constants import (
    ALLOWED_LOOPBACK_HOSTS,
    APP_VERSION,
    BACKEND_VERSION,
    DEFAULT_HOST,
)
from app.core.env import ENV_PREFIX, LEGACY_ENV_PREFIX, get_env_with_fallback
from app.core.paths import KandelaPaths, resolve_paths

_SETTINGS_FIELDS: tuple[str, ...] = (
    "app_version",
    "backend_version",
    "host",
    "port",
    "auth_token",
    "data_dir",
    "log_dir",
    "log_level",
    "dev_mode",
    "parent_pid",
    "ws_heartbeat_interval_seconds",
)


class Settings(BaseSettings):
    """Runtime settings loaded from `KANDELA_*` (or deprecated `ASTRA_*`) env vars."""

    model_config = SettingsConfigDict(
        env_prefix=ENV_PREFIX,
        extra="ignore",
    )

    app_version: str = Field(default=APP_VERSION)
    backend_version: str = Field(default=BACKEND_VERSION)
    host: str = Field(default=DEFAULT_HOST)
    port: int = Field(default=0, ge=0, le=65535)
    auth_token: str = Field(default_factory=lambda: secrets.token_urlsafe(32))
    data_dir: Path | None = Field(default=None)
    log_dir: Path | None = Field(default=None)
    log_level: str = Field(default="INFO")
    dev_mode: bool = Field(default=False)
    parent_pid: int | None = Field(default=None, ge=1)
    ws_heartbeat_interval_seconds: float = Field(default=5.0, gt=0.1, le=60.0)

    _deprecated_env_used: list[tuple[str, str]] = PrivateAttr(default_factory=list)

    @model_validator(mode="before")
    @classmethod
    def _apply_legacy_astra_env_fallback(cls, data: Any) -> Any:
        if not isinstance(data, dict):
            return data
        out = dict(data)
        deprecated: list[tuple[str, str]] = []
        for field_name in _SETTINGS_FIELDS:
            if field_name in out:
                continue
            primary = f"{ENV_PREFIX}{field_name.upper()}"
            legacy = f"{LEGACY_ENV_PREFIX}{field_name.upper()}"
            val = get_env_with_fallback(primary, legacy, deprecated_used=deprecated)
            if val is not None:
                out[field_name] = val
        if deprecated:
            out["_pending_deprecated_env"] = deprecated
        return out

    def model_post_init(self, __context: Any) -> None:
        # Capture deprecated env notices emitted before Settings validation finishes.
        deprecated: list[tuple[str, str]] = []
        for field_name in _SETTINGS_FIELDS:
            primary = f"{ENV_PREFIX}{field_name.upper()}"
            legacy = f"{LEGACY_ENV_PREFIX}{field_name.upper()}"
            import os

            if not os.environ.get(primary) and os.environ.get(legacy):
                deprecated.append((legacy, primary))
        self._deprecated_env_used = deprecated

    @property
    def deprecated_env_vars_used(self) -> list[tuple[str, str]]:
        """List `(legacy_name, primary_name)` pairs resolved via legacy `ASTRA_*` fallback."""
        return list(self._deprecated_env_used)

    @field_validator("host")
    @classmethod
    def validate_loopback_host(cls, value: str) -> str:
        """Enforce loopback-only binding so the sidecar is never exposed externally."""
        normalized = value.strip()
        if normalized not in ALLOWED_LOOPBACK_HOSTS:
            raise ValueError(
                f"Backend host must be loopback-only ({sorted(ALLOWED_LOOPBACK_HOSTS)}), "
                f"got {value!r}."
            )
        return normalized

    @field_validator("auth_token")
    @classmethod
    def validate_auth_token(cls, value: str) -> str:
        """Ensure empty token env vars fall back or fail cleanly."""
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("KANDELA_AUTH_TOKEN must not be empty.")
        return cleaned

    def resolve_paths(self) -> KandelaPaths:
        """Return resolved filesystem paths derived from these settings."""
        return resolve_paths(
            data_dir_override=self.data_dir,
            logs_dir_override=self.log_dir,
        )
