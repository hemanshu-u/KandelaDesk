"""Append-only deterministic event log and bounded equity curve recorder."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from decimal import Decimal
from typing import Any

from app.core.timeframes import ensure_utc
from app.engine.errors import EngineError, EngineErrorCode
from app.engine.models import EngineEvent, EquityPoint, EventType


class EventLog:
    """Append-only event log with strictly monotonic sequence numbers."""

    def __init__(self, events: list[EngineEvent] | None = None, next_seq: int = 1) -> None:
        self._events: list[EngineEvent] = list(events) if events else []
        self._next_seq: int = next_seq

    @property
    def events(self) -> list[EngineEvent]:
        """Return shallow copy of recorded events in sequence order."""
        return list(self._events)

    @property
    def count(self) -> int:
        """Return total number of recorded events."""
        return len(self._events)

    @property
    def last_seq(self) -> int:
        """Return the last emitted sequence number, or 0 if empty."""
        return self._next_seq - 1

    def append(
        self,
        *,
        time_utc: datetime,
        event_type: EventType,
        payload: dict[str, Any],
    ) -> EngineEvent:
        """Append a new event with the next monotonic sequence number."""
        event = EngineEvent(
            seq=self._next_seq,
            time_utc=ensure_utc(time_utc),
            type=event_type,
            payload=dict(payload),
        )
        self._events.append(event)
        self._next_seq += 1
        return event

    def since(self, seq: int = 0) -> list[EngineEvent]:
        """Return events with seq strictly greater than the given seq."""
        if seq <= 0:
            return list(self._events)
        if seq >= self._next_seq - 1:
            return []
        return [ev for ev in self._events if ev.seq > seq]

    def by_type(self, event_type: EventType) -> list[EngineEvent]:
        """Return events matching the given EventType."""
        return [ev for ev in self._events if ev.type == event_type]

    def to_dict(self) -> dict[str, Any]:
        """Serialize event log cleanly."""
        return {
            "next_seq": self._next_seq,
            "events": [ev.to_dict() for ev in self._events],
        }

    @classmethod
    def from_dict(cls, payload: dict[str, Any]) -> EventLog:
        """Restore EventLog from serialized dict."""
        raw_events = payload.get("events", [])
        events = [EngineEvent.from_dict(item) for item in raw_events]
        next_seq = int(payload.get("next_seq", len(events) + 1))
        for idx, ev in enumerate(events, start=1):
            if ev.seq != idx and ev.seq <= 0:
                raise EngineError(
                    EngineErrorCode.SERIALIZATION_ERROR,
                    f"Corrupted event sequence number {ev.seq}.",
                )
        return cls(events=events, next_seq=next_seq)


class EquityRecorder:
    """Compact deterministic equity curve recorder supporting interval sampling."""

    def __init__(
        self,
        *,
        sample_interval_seconds: int = 3600,
        points: list[EquityPoint] | None = None,
    ) -> None:
        self._sample_interval_seconds = sample_interval_seconds
        self._sample_td = timedelta(seconds=sample_interval_seconds)
        self._points: list[EquityPoint] = list(points) if points else []
        self._next_sample_time: datetime | None = (
            self._points[-1].time_utc + self._sample_td
            if self._points and sample_interval_seconds > 0
            else None
        )

    @property
    def points(self) -> list[EquityPoint]:
        """Return shallow copy of recorded equity points."""
        return list(self._points)

    @property
    def next_sample_time(self) -> datetime | None:
        """Earliest timestamp at which the next non-forced point will record."""
        return self._next_sample_time

    def maybe_record(
        self,
        *,
        time_utc: datetime,
        balance: Decimal,
        equity: Decimal,
        floating_pnl: Decimal,
        used_margin: Decimal,
        force: bool = False,
    ) -> bool:
        """Record a snapshot if forced, first point, or sample interval has elapsed."""
        norm_time = time_utc if time_utc.tzinfo is UTC else ensure_utc(time_utc)

        if (
            not force
            and self._next_sample_time is not None
            and norm_time < self._next_sample_time
        ):
            return False

        point = EquityPoint(
            time_utc=norm_time,
            balance=balance,
            equity=equity,
            floating_pnl=floating_pnl,
            used_margin=used_margin,
        )
        if not self._points:
            self._points.append(point)
            if self._sample_interval_seconds > 0:
                self._next_sample_time = norm_time + self._sample_td
            return True

        last = self._points[-1]
        if norm_time == last.time_utc:
            self._points[-1] = point
            return True

        self._points.append(point)
        if self._sample_interval_seconds > 0:
            self._next_sample_time = norm_time + self._sample_td
        return True

    def to_dict(self) -> dict[str, Any]:
        """Serialize equity series cleanly."""
        return {
            "sample_interval_seconds": self._sample_interval_seconds,
            "points": [pt.to_dict() for pt in self._points],
        }

    @classmethod
    def from_dict(cls, payload: dict[str, Any]) -> EquityRecorder:
        """Restore EquityRecorder from serialized dict."""
        interval = int(payload.get("sample_interval_seconds", 3600))
        points = [EquityPoint.from_dict(item) for item in payload.get("points", [])]
        return cls(sample_interval_seconds=interval, points=points)
