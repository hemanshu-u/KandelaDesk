"""Centralized configuration for the Trading Astra backend."""

from __future__ import annotations

import secrets
from pathlib import Path

from pydantic import Field, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

from app.core.constants import (
    ALLOWED_LOOPBACK_HOSTS,
    APP_VERSION,
    BACKEND_VERSION,
    DEFAULT_HOST,
)
from app.core.paths import AstraPaths, resolve_paths


class Settings(BaseSettings):
    """Runtime settings loaded from `ASTRA_*` environment variables or defaults."""

    model_config = SettingsConfigDict(
        env_prefix="ASTRA_",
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
            raise ValueError("ASTRA_AUTH_TOKEN must not be empty.")
        return cleaned

    def resolve_paths(self) -> AstraPaths:
        """Return resolved filesystem paths derived from these settings."""
        return resolve_paths(
            data_dir_override=self.data_dir,
            logs_dir_override=self.log_dir,
        )
