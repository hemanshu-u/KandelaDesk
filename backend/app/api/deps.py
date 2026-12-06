"""FastAPI dependencies and per-launch authentication verification."""

from __future__ import annotations

import hmac
from typing import cast

from fastapi import Request

from app.core.constants import AUTH_TOKEN_HEADER, LEGACY_AUTH_TOKEN_HEADER
from app.core.errors import UnauthorizedError


def verify_token_value(provided: str | None, expected: str) -> bool:
    """Constant-time check for the sidecar per-launch auth token."""
    if not provided:
        return False
    return hmac.compare_digest(provided.strip(), expected)


def extract_http_token(request: Request) -> str | None:
    """Extract auth token from `Authorization`, `X-Kandela-Token`, or legacy `X-Astra-Token`."""
    auth_header = request.headers.get("authorization")
    if auth_header:
        parts = auth_header.split(" ", 1)
        if len(parts) == 2 and parts[0].lower() == "bearer":
            return parts[1].strip()
    token_header = request.headers.get(AUTH_TOKEN_HEADER)
    if token_header:
        return token_header.strip()
    legacy_header = request.headers.get(LEGACY_AUTH_TOKEN_HEADER)
    if legacy_header:
        return legacy_header.strip()
    return None


async def require_auth(request: Request) -> None:
    """FastAPI dependency enforcing token auth on all `/api/v1/*` routes."""
    expected = cast(str, request.app.state.settings.auth_token)
    provided = extract_http_token(request)
    if not verify_token_value(provided, expected):
        raise UnauthorizedError("Missing or invalid sidecar authentication token.")
