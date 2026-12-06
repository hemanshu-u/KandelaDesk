"""Canonical filesystem path resolution for KandelaDesk."""

from __future__ import annotations

import os
import sys
from dataclasses import dataclass
from pathlib import Path

from app.core.constants import (
    APP_NAME,
    BACKEND_LOG_FILENAME,
    DATA_SUBDIRS,
    SQLITE_DB_FILENAME,
)
from app.core.env import get_env_with_fallback


@dataclass(frozen=True, slots=True)
class KandelaPaths:
    """Resolved directories and core file paths for a KandelaDesk instance."""

    data_dir: Path
    db_dir: Path
    market_dir: Path
    logs_dir: Path
    backups_dir: Path
    exports_dir: Path
    cache_dir: Path
    candle_cache_dir: Path
    staging_dir: Path
    quarantine_dir: Path
    sessions_dir: Path
    sqlite_path: Path
    backend_log_path: Path

    def ensure_exists(self) -> None:
        """Create the root data directory and all required subdirectories."""
        self.data_dir.mkdir(parents=True, exist_ok=True)
        for subdir in (
            self.db_dir,
            self.market_dir,
            self.logs_dir,
            self.backups_dir,
            self.exports_dir,
            self.cache_dir,
            self.candle_cache_dir,
            self.staging_dir,
            self.quarantine_dir,
            self.sessions_dir,
        ):
            subdir.mkdir(parents=True, exist_ok=True)


def resolve_default_data_dir(app_name: str = APP_NAME) -> Path:
    """Resolve the platform-appropriate default user data directory."""
    if sys.platform == "win32":
        appdata = os.environ.get("APPDATA")
        if appdata:
            return Path(appdata) / app_name
        return Path.home() / "AppData" / "Roaming" / app_name

    if sys.platform == "darwin":
        return Path.home() / "Library" / "Application Support" / app_name

    xdg_data = os.environ.get("XDG_DATA_HOME")
    if xdg_data:
        return Path(xdg_data) / app_name
    return Path.home() / ".local" / "share" / app_name


def resolve_paths(
    data_dir_override: str | Path | None = None,
    logs_dir_override: str | Path | None = None,
) -> KandelaPaths:
    """Resolve all application storage and log paths using one authoritative rule set."""
    env_data_dir = get_env_with_fallback("KANDELA_DATA_DIR", "ASTRA_DATA_DIR")
    if data_dir_override is not None:
        data_dir = Path(data_dir_override).expanduser().resolve()
    elif env_data_dir:
        data_dir = Path(env_data_dir).expanduser().resolve()
    else:
        data_dir = resolve_default_data_dir().resolve()

    subdir_map = {name: data_dir / name for name in DATA_SUBDIRS}

    env_logs_dir = get_env_with_fallback("KANDELA_LOG_DIR", "ASTRA_LOG_DIR")
    if logs_dir_override is not None:
        logs_dir = Path(logs_dir_override).expanduser().resolve()
    elif env_logs_dir:
        logs_dir = Path(env_logs_dir).expanduser().resolve()
    else:
        logs_dir = subdir_map["logs"]

    return KandelaPaths(
        data_dir=data_dir,
        db_dir=subdir_map["db"],
        market_dir=subdir_map["market"],
        logs_dir=logs_dir,
        backups_dir=subdir_map["backups"],
        exports_dir=subdir_map["exports"],
        cache_dir=subdir_map["cache"],
        candle_cache_dir=subdir_map["cache"] / "candles",
        staging_dir=subdir_map["cache"] / "import_staging",
        quarantine_dir=data_dir / "quarantine",
        sessions_dir=subdir_map["sessions"],
        sqlite_path=subdir_map["db"] / SQLITE_DB_FILENAME,
        backend_log_path=logs_dir / BACKEND_LOG_FILENAME,
    )
