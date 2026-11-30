"""Tests for REST API endpoints, auth enforcement, request IDs, and error formatting."""

from __future__ import annotations

from pathlib import Path

from fastapi.testclient import TestClient

from app.core.config import Settings


def test_health_requires_auth(client: TestClient) -> None:
    res = client.get("/api/v1/health")
    assert res.status_code == 401
    body = res.json()
    assert body["error"]["code"] == "UNAUTHORIZED"
    assert isinstance(body["error"]["message"], str)
    assert "request_id" in body["error"]["details"]
    assert res.headers.get("X-Request-ID") == body["error"]["details"]["request_id"]


def test_health_rejects_wrong_token(client: TestClient) -> None:
    res = client.get(
        "/api/v1/health",
        headers={"Authorization": "Bearer wrong-token"},
    )
    assert res.status_code == 401
    assert res.json()["error"]["code"] == "UNAUTHORIZED"


def test_health_success(
    client: TestClient,
    auth_headers: dict[str, str],
    test_settings: Settings,
) -> None:
    res = client.get(
        "/api/v1/health",
        headers={**auth_headers, "X-Request-ID": "req-health-001"},
    )
    assert res.status_code == 200
    assert res.headers["X-Request-ID"] == "req-health-001"
    data = res.json()
    assert data["status"] == "ok"
    assert data["app_version"] == test_settings.app_version
    assert data["backend_version"] == test_settings.backend_version
    assert data["uptime_seconds"] >= 0.0
    assert data["db_status"]["sqlite"] == "ok"
    assert data["db_status"]["duckdb"] == "ok"
    assert data["db_status"]["sqlite_schema_version"] >= 2
    assert Path(data["data_dir"]).exists()


def test_system_info_requires_auth_and_returns_paths(
    client: TestClient,
    auth_headers: dict[str, str],
) -> None:
    unauth = client.get("/api/v1/system/info")
    assert unauth.status_code == 401

    res = client.get("/api/v1/system/info", headers=auth_headers)
    assert res.status_code == 200
    data = res.json()
    assert data["os"]
    assert data["python_version"]
    assert Path(data["data_dir"]).is_dir()
    assert Path(data["db_dir"]).is_dir()
    assert Path(data["market_dir"]).is_dir()
    assert Path(data["logs_dir"]).is_dir()
    assert isinstance(data["pid"], int)


def test_not_found_uses_standard_error_format_and_logs_request_id(
    client: TestClient,
    auth_headers: dict[str, str],
    test_settings: Settings,
) -> None:
    res = client.get(
        "/api/v1/does-not-exist",
        headers={**auth_headers, "X-Request-ID": "req-404-check"},
    )
    assert res.status_code == 404
    body = res.json()
    assert body["error"]["code"] == "NOT_FOUND"
    assert body["error"]["details"]["request_id"] == "req-404-check"

    log_file = test_settings.resolve_paths().backend_log_path
    assert log_file.exists()
    log_text = log_file.read_text(encoding="utf-8")
    assert "req-404-check" in log_text
