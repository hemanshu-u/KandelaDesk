"""Unified DataProvider interface implemented by file and future live providers."""

from __future__ import annotations

from abc import ABC, abstractmethod
from collections.abc import Awaitable, Callable
from datetime import datetime

from app.core.timeframes import Timeframe
from app.providers.models import Bar, ProviderCapabilities

BarCallback = Callable[[Bar], Awaitable[None] | None]


class DataProvider(ABC):
    """Abstract contract for all historical and live market data providers.

    All market data in Trading Astra flows through this interface so file-based
    Parquet storage (Phase 0/1) and future live adapters such as MT5 (Phase 13)
    plug in identically without touching chart, replay, or trading code.
    """

    @abstractmethod
    def capabilities(self) -> ProviderCapabilities:
        """Return capability flags and supported timeframes for this provider."""
        ...

    @abstractmethod
    async def get_symbols(self) -> list[str]:
        """Return sorted canonical symbols currently available from this provider."""
        ...

    @abstractmethod
    async def get_history(
        self,
        symbol: str,
        start_utc: datetime,
        end_utc: datetime,
        timeframe: Timeframe = Timeframe.M1,
    ) -> list[Bar]:
        """Fetch historical bars in `[start_utc, end_utc]` ordered chronologically in UTC."""
        ...

    @abstractmethod
    async def get_range(self, symbol: str) -> tuple[datetime, datetime] | None:
        """Return `(first_utc, last_utc)` available for `symbol`, or `None` if empty."""
        ...

    @abstractmethod
    async def subscribe_live(self, symbol: str, callback: BarCallback) -> None:
        """Subscribe to live bar updates if `capabilities().supports_live` is True."""
        ...

    @abstractmethod
    async def unsubscribe_live(self, symbol: str) -> None:
        """Unsubscribe from live bar updates for `symbol`."""
        ...
