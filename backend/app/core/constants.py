"""Application-wide constants and WebSocket channel identifiers."""

from __future__ import annotations

APP_NAME = "KandelaDesk"
APP_DISPLAY_NAME = "KandelaDesk"
APP_SUBTITLE = "KandelaDesk - Offline Bar Replay & Backtesting Workstation"
APP_VERSION = "0.1.0"
BACKEND_VERSION = "0.1.0"
IMPORTER_VERSION = "1.0.0"

DEFAULT_DISPLAY_TIMEZONE = "Asia/Kolkata"
DEFAULT_DAILY_CANDLE_ANCHOR_TZ = "America/New_York"
DEFAULT_DAILY_CANDLE_ANCHOR_TIME = "17:00"
DEFAULT_DAILY_CANDLE_ANCHOR = '{"tz":"America/New_York","time":"17:00"}'
SETTING_DISPLAY_TIMEZONE = "display_timezone"
SETTING_DAILY_CANDLE_ANCHOR = "daily_candle_anchor"
SETTING_UI_THEME = "ui_theme"
SETTING_TRADING_SETTINGS = "trading_settings"
SETTING_WORKSPACE_PREFS = "workspace_preferences"
DEFAULT_UI_THEME = "dark"

DEFAULT_TRADING_HOTKEYS: dict[str, str] = {
    "buy": "Shift+B",
    "sell": "Shift+S",
    "focus_lot": "Shift+L",
    "toggle_panel": "Shift+T",
    "toggle_dock": "Shift+D",
    "close_selected": "Shift+X",
    "close_all": "Ctrl+Shift+X",
}

RESERVED_REPLAY_HOTKEYS: frozenset[str] = frozenset(
    {
        "Space",
        "ArrowLeft",
        "ArrowRight",
        "Shift+ArrowRight",
        "ArrowUp",
        "ArrowDown",
        "Escape",
    }
)

API_V1_PREFIX = "/api/v1"
WS_PATH = "/ws"

ALLOWED_LOOPBACK_HOSTS = frozenset({"127.0.0.1", "localhost", "::1"})
DEFAULT_HOST = "127.0.0.1"

REQUEST_ID_HEADER = "X-Request-ID"
AUTH_TOKEN_HEADER = "X-Kandela-Token"
LEGACY_AUTH_TOKEN_HEADER = "X-Astra-Token"

DATA_SUBDIRS: tuple[str, ...] = (
    "db",
    "market",
    "logs",
    "backups",
    "exports",
    "cache",
    "sessions",
)

SQLITE_DB_FILENAME = "trading_astra.db"
BACKEND_LOG_FILENAME = "backend.log"
ELECTRON_LOG_FILENAME = "electron.log"

# Implemented WebSocket channels
WS_CHANNEL_HEARTBEAT = "system.heartbeat"
WS_CHANNEL_ECHO = "system.echo"
WS_CHANNEL_DATA_IMPORT = "data.import"
WS_CHANNEL_REPLAY_STATE = "replay.state"
WS_CHANNEL_REPLAY_TICK = "replay.tick"
WS_CHANNEL_REPLAY_EVENT = "replay.event"
WS_CHANNEL_TRADING_STATE = "trading.state"
WS_CHANNEL_TRADING_UPDATE = "trading.update"
WS_CHANNEL_TRADING_EVENT = "trading.event"
WS_CHANNEL_TRADING_REWOUND = "trading.rewound"
WS_CHANNEL_TRADING_PROGRESS = "trading.progress"
WS_CHANNEL_SESSION_STATE = "session.state"
WS_CHANNEL_SESSION_SAVED = "session.saved"
WS_CHANNEL_SESSION_END_OF_RANGE = "session.end_of_range"
WS_CHANNEL_SESSION_FINISHED = "session.finished"
WS_CHANNEL_ALERT_TRIGGERED = "alert.triggered"
WS_CHANNEL_ALERT_STATE = "alert.state"

# Reserved WebSocket channel namespaces for active and future phases
RESERVED_WS_CHANNEL_PREFIXES: tuple[str, ...] = (
    "replay.",       # Phase 3: bar replay clock & frame events
    "trading.",      # Phase 4C+: trading runtime state, updates, fills, rewind & progress
    "session.",      # Phase 5+: session lifecycle, autosave & end-of-range events
    "trade.",        # Reserved legacy/alias prefix
    "alert.",        # Phase 9: triggered alert notifications
    "market.live.",  # Phase 13: live broker quote/bar stream
)
