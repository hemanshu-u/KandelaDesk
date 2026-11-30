"""Application-wide constants and WebSocket channel identifiers."""

from __future__ import annotations

APP_NAME = "TradingAstra"
APP_VERSION = "0.1.0"
BACKEND_VERSION = "0.1.0"

API_V1_PREFIX = "/api/v1"
WS_PATH = "/ws"

ALLOWED_LOOPBACK_HOSTS = frozenset({"127.0.0.1", "localhost", "::1"})
DEFAULT_HOST = "127.0.0.1"

REQUEST_ID_HEADER = "X-Request-ID"
AUTH_TOKEN_HEADER = "X-Astra-Token"

DATA_SUBDIRS: tuple[str, ...] = (
    "db",
    "market",
    "logs",
    "backups",
    "exports",
    "cache",
)

SQLITE_DB_FILENAME = "trading_astra.db"
BACKEND_LOG_FILENAME = "backend.log"
ELECTRON_LOG_FILENAME = "electron.log"

# Implemented Phase 0 WebSocket channels
WS_CHANNEL_HEARTBEAT = "system.heartbeat"
WS_CHANNEL_ECHO = "system.echo"

# Reserved WebSocket channel namespaces for future phases (do not implement yet)
RESERVED_WS_CHANNEL_PREFIXES: tuple[str, ...] = (
    "replay.",       # Phase 3: bar replay clock & frame events
    "trade.",        # Phase 4/6: order, fill, position, account updates
    "alert.",        # Phase 9: triggered alert notifications
    "market.live.",  # Phase 13: live broker quote/bar stream
)
