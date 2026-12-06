"""Shared pytest fixtures for isolated backend unit and API tests."""

from __future__ import annotations

from collections.abc import Iterator
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.core.config import Settings
from app.main import create_app


def pytest_addoption(parser: pytest.Parser) -> None:
    """Register optional `--real-data` flag for opt-in verification against local APPDATA."""
    parser.addoption(
        "--real-data",
        action="store_true",
        default=False,
        help="Run opt-in verification checks against imported real data in APPDATA.",
    )


@pytest.fixture()
def test_settings(tmp_path: Path) -> Settings:
    """Return isolated Settings backed by a temporary data directory."""
    return Settings(
        data_dir=tmp_path / "kandela_data",
        auth_token="test-launch-token-12345",
        dev_mode=False,
        log_level="DEBUG",
        ws_heartbeat_interval_seconds=0.2,
    )


@pytest.fixture()
def app(test_settings: Settings) -> FastAPI:
    """Create an isolated FastAPI application instance."""
    return create_app(test_settings, console_logging=False)


@pytest.fixture()
def client(app: FastAPI) -> Iterator[TestClient]:
    """Provide a FastAPI TestClient with lifespan hooks executed."""
    with TestClient(app) as test_client:
        yield test_client


@pytest.fixture()
def auth_headers(test_settings: Settings) -> dict[str, str]:
    """Authorization header matching the test app's per-launch secret."""
    return {"Authorization": f"Bearer {test_settings.auth_token}"}
