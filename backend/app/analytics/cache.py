"""Bounded in-memory analytics cache keyed by `(scope, session_id, version, settings)`."""

from __future__ import annotations

from collections import OrderedDict
from threading import RLock
from typing import Generic, TypeVar

T = TypeVar("T")


class AnalyticsCache(Generic[T]):
    """Thread-safe bounded LRU cache with explicit session/global invalidation."""

    def __init__(self, max_entries: int = 128) -> None:
        self._max_entries = max(8, max_entries)
        self._lock = RLock()
        self._store: OrderedDict[tuple[str, str, int, str], T] = OrderedDict()

    def get(self, key: tuple[str, str, int, str]) -> T | None:
        """Fetch cached analytics value if matching key exists."""
        with self._lock:
            val = self._store.get(key)
            if val is not None:
                self._store.move_to_end(key)
            return val

    def put(self, key: tuple[str, str, int, str], value: T) -> None:
        """Store computed analytics result cleanly, evicting oldest entry if full."""
        with self._lock:
            self._store[key] = value
            self._store.move_to_end(key)
            while len(self._store) > self._max_entries:
                self._store.popitem(last=False)

    def invalidate_session(self, session_id: str) -> int:
        """Drop cached entries for `session_id` as well as strategy/all rollups."""
        removed = 0
        with self._lock:
            victims = [
                k
                for k in self._store
                if k[1] == session_id or k[0] in ("strategy", "all", "strategies_list")
            ]
            for k in victims:
                del self._store[k]
                removed += 1
        return removed

    def invalidate_all(self) -> None:
        """Drop every cached entry (e.g. when timezone or session windows change)."""
        with self._lock:
            self._store.clear()

    def __len__(self) -> int:
        with self._lock:
            return len(self._store)
