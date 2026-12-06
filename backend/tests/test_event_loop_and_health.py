"""Isolated tests proving blocking I/O and sync handlers do not starve `/api/v1/health`."""

from __future__ import annotations

import asyncio
import threading

import httpx
from fastapi import FastAPI
from pytest import MonkeyPatch


def _run_concurrent_health_probe(
    *,
    app: FastAPI,
    auth_headers: dict[str, str],
    blocked_url: str,
    entered: threading.Event,
    release: threading.Event,
) -> tuple[int, int]:
    """Run one blocked worker request and confirm `/api/v1/health` responds before it releases."""

    async def _scenario() -> tuple[int, int]:
        async with (
            app.router.lifespan_context(app),
            httpx.AsyncClient(
                transport=httpx.ASGITransport(app=app),
                base_url="http://testserver",
            ) as client,
        ):
            slow_task = asyncio.create_task(client.get(blocked_url, headers=auth_headers))
            got_inside = await asyncio.to_thread(entered.wait, 2.0)
            assert got_inside, f"Slow request never reached worker gate for {blocked_url}"
            try:
                health_res = await asyncio.wait_for(
                    client.get("/api/v1/health", headers=auth_headers),
                    timeout=1.5,
                )
            finally:
                release.set()
            slow_res = await slow_task
            return health_res.status_code, slow_res.status_code

    return asyncio.run(_scenario())


def test_health_responds_while_provider_range_is_blocked_in_thread(
    app: FastAPI,
    auth_headers: dict[str, str],
    monkeypatch: MonkeyPatch,
) -> None:
    """`/api/v1/health` returns 200 before a blocked `FileProvider._get_range_sync` finishes."""
    entered = threading.Event()
    release = threading.Event()
    event_loop_thread_id = threading.get_ident()
    range_thread_ids: list[int] = []
    orig_get_range = app.state.file_provider._get_range_sync  # noqa: SLF001

    def gated_get_range(symbol: str):  # type: ignore[no-untyped-def]
        range_thread_ids.append(threading.get_ident())
        entered.set()
        release.wait(timeout=3.0)
        return orig_get_range(symbol)

    monkeypatch.setattr(app.state.file_provider, "_get_range_sync", gated_get_range)

    health_status, slow_status = _run_concurrent_health_probe(
        app=app,
        auth_headers=auth_headers,
        blocked_url="/api/v1/chart/range?symbol=XAUUSD",
        entered=entered,
        release=release,
    )
    assert health_status == 200
    assert slow_status == 200
    assert range_thread_ids
    assert range_thread_ids[0] != event_loop_thread_id


def test_health_responds_while_session_list_and_analytics_run_in_threads(
    app: FastAPI,
    auth_headers: dict[str, str],
    monkeypatch: MonkeyPatch,
) -> None:
    """Sync `/sessions` and `/analytics/all` routes run in threads without stalling `/health`."""
    event_loop_thread_id = threading.get_ident()

    for attr_owner, attr_name, url in (
        (app.state.session_manager, "list_sessions", "/api/v1/sessions"),
        (
            app.state.analytics_service,
            "get_all_sessions_analytics",
            "/api/v1/analytics/all",
        ),
    ):
        entered = threading.Event()
        release = threading.Event()
        observed_threads: list[int] = []
        orig_fn = getattr(attr_owner, attr_name)

        def _make_gated(orig=orig_fn, ent=entered, rel=release, tids=observed_threads):  # type: ignore[no-untyped-def]
            def _wrapped(*args, **kwargs):  # type: ignore[no-untyped-def]
                tids.append(threading.get_ident())
                ent.set()
                rel.wait(timeout=3.0)
                return orig(*args, **kwargs)

            return _wrapped

        monkeypatch.setattr(attr_owner, attr_name, _make_gated())
        health_status, slow_status = _run_concurrent_health_probe(
            app=app,
            auth_headers=auth_headers,
            blocked_url=url,
            entered=entered,
            release=release,
        )
        assert health_status == 200
        assert slow_status == 200
        assert observed_threads
        assert observed_threads[0] != event_loop_thread_id
