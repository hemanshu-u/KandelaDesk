"""Tests for configuration, paths, host enforcement, errors, and timeframe helpers."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta, timezone
from pathlib import Path

import pytest
from pydantic import ValidationError

from app.core.anchors import DAILY_ANCHOR_PRESETS, parse_daily_candle_anchor
from app.core.config import Settings
from app.core.constants import DATA_SUBDIRS
from app.core.paths import resolve_paths
from app.core.timeframes import (
    Timeframe,
    ensure_utc,
    format_iso_utc,
    from_utc_ms,
    parse_iso_utc,
    to_utc_ms,
)


def test_host_must_be_loopback() -> None:
    with pytest.raises(ValidationError):
        Settings(host="0.0.0.0", auth_token="abc")

    ok = Settings(host="127.0.0.1", auth_token="abc")
    assert ok.host == "127.0.0.1"


def test_paths_resolution_and_subfolders(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("KANDELA_DATA_DIR", str(tmp_path / "env_data"))
    paths = resolve_paths()
    assert paths.data_dir == (tmp_path / "env_data").resolve()
    paths.ensure_exists()

    for sub in DATA_SUBDIRS:
        assert (paths.data_dir / sub).is_dir()
    assert paths.candle_cache_dir.is_dir()


def test_timeframes_and_utc_helpers() -> None:
    assert Timeframe.M1.duration_seconds == 60
    assert Timeframe.M5.fixed_duration == timedelta(minutes=5)
    assert Timeframe.H1.fixed_duration == timedelta(hours=1)
    assert Timeframe.H2.fixed_duration == timedelta(hours=2)
    assert Timeframe.D1.fixed_duration == timedelta(days=1)
    assert Timeframe.W1.fixed_duration == timedelta(weeks=1)
    assert Timeframe.MN1.fixed_duration is None
    assert not Timeframe.MN1.is_fixed_duration

    with pytest.raises(ValueError):
        ensure_utc(datetime(2026, 1, 1, 12, 0, 0))

    est = timezone(timedelta(hours=-5))
    local_dt = datetime(2026, 1, 1, 7, 0, 0, tzinfo=est)
    utc_dt = ensure_utc(local_dt)
    assert utc_dt == datetime(2026, 1, 1, 12, 0, 0, tzinfo=UTC)

    ms = to_utc_ms(utc_dt)
    assert from_utc_ms(ms) == utc_dt
    assert format_iso_utc(utc_dt) == "2026-01-01T12:00:00Z"
    assert parse_iso_utc("2026-01-01T12:00:00Z") == utc_dt


def test_daily_candle_anchor_parsing_and_presets() -> None:
    default_anchor = parse_daily_candle_anchor(None)
    assert default_anchor == DAILY_ANCHOR_PRESETS["NY 17:00"]
    assert default_anchor.display_label == "NY 17:00"

    legacy = parse_daily_candle_anchor("00:00")
    assert legacy.tz == "UTC"
    assert legacy.time == "00:00"
    assert legacy.display_label == "UTC 00:00"

    ist = parse_daily_candle_anchor("IST 00:00")
    assert ist.tz == "Asia/Kolkata"
    assert ist.time == "00:00"


def test_legacy_astra_env_vars_fallback_and_warn(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.delenv("KANDELA_DATA_DIR", raising=False)
    monkeypatch.delenv("KANDELA_AUTH_TOKEN", raising=False)
    legacy_dir = tmp_path / "legacy_env_data"
    monkeypatch.setenv("ASTRA_DATA_DIR", str(legacy_dir))
    monkeypatch.setenv("ASTRA_AUTH_TOKEN", "legacy-token-value")

    with pytest.warns(DeprecationWarning, match="KANDELA_DATA_DIR"):
        paths = resolve_paths()
    assert paths.data_dir == legacy_dir.resolve()

    with pytest.warns(DeprecationWarning, match="KANDELA_AUTH_TOKEN"):
        s = Settings()
    assert s.data_dir == legacy_dir
    assert s.auth_token == "legacy-token-value"
    assert ("ASTRA_DATA_DIR", "KANDELA_DATA_DIR") in s.deprecated_env_vars_used

    # New KANDELA_* always wins cleanly over legacy ASTRA_*
    preferred_dir = tmp_path / "kandela_preferred_data"
    monkeypatch.setenv("KANDELA_DATA_DIR", str(preferred_dir))
    monkeypatch.setenv("KANDELA_AUTH_TOKEN", "kandela-token-value")
    s_new = Settings()
    assert s_new.data_dir == preferred_dir
    assert s_new.auth_token == "kandela-token-value"
    assert s_new.deprecated_env_vars_used == []


def test_single_version_source_synchronized() -> None:
    import json
    import re

    from app.core.constants import APP_VERSION, BACKEND_VERSION

    repo_root = Path(__file__).resolve().parents[2]
    expected_version = (repo_root / "VERSION").read_text(encoding="utf-8").strip()
    assert expected_version == APP_VERSION
    assert expected_version == BACKEND_VERSION

    for rel in (
        "package.json",
        "apps/desktop/package.json",
        "apps/renderer/package.json",
        "packages/shared-types/package.json",
    ):
        pkg = json.loads((repo_root / rel).read_text(encoding="utf-8"))
        assert pkg["version"] == expected_version, f"Version mismatch in {rel}"

    pyproject = (repo_root / "backend/pyproject.toml").read_text(encoding="utf-8")
    m = re.search(r'^version\s*=\s*"([^"]+)"', pyproject, re.MULTILINE)
    assert m is not None and m.group(1) == expected_version

    branding = (repo_root / "packages/shared-types/src/branding.ts").read_text(encoding="utf-8")
    assert f"BRAND_VERSION = '{expected_version}'" in branding


