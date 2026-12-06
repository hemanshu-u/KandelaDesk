"""Environment variable resolution with backward-compatible `ASTRA_*` fallbacks."""

from __future__ import annotations

import logging
import os
import warnings

ENV_PREFIX = "KANDELA_"
LEGACY_ENV_PREFIX = "ASTRA_"

_DEPRECATION_LOGGER = logging.getLogger("kandeladesk.env")


def emit_env_deprecation(legacy_name: str, primary_name: str) -> None:
    """Emit a deprecation notice when a legacy `ASTRA_*` env var is used."""
    msg = (
        f"Environment variable {legacy_name!r} is deprecated and will be removed "
        f"in a future release; use {primary_name!r} instead."
    )
    warnings.warn(msg, DeprecationWarning, stacklevel=3)
    _DEPRECATION_LOGGER.warning("%s", msg)


def get_env_with_fallback(
    primary_name: str,
    legacy_name: str,
    *,
    deprecated_used: list[tuple[str, str]] | None = None,
) -> str | None:
    """Return `primary_name` from `os.environ` or fall back to `legacy_name` with notice."""
    primary_val = os.environ.get(primary_name)
    if primary_val is not None and primary_val != "":
        return primary_val

    legacy_val = os.environ.get(legacy_name)
    if legacy_val is not None and legacy_val != "":
        if deprecated_used is not None:
            pair = (legacy_name, primary_name)
            if pair not in deprecated_used:
                deprecated_used.append(pair)
        emit_env_deprecation(legacy_name, primary_name)
        return legacy_val

    return None
