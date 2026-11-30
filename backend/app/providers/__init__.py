"""Market data provider contracts and FileProvider stub."""

from app.providers.base import BarCallback, DataProvider
from app.providers.file_provider import FileProvider
from app.providers.models import (
    Bar,
    ProviderCapabilities,
    QualityBreakdown,
    ResolutionCoverageSegment,
)

__all__ = [
    "Bar",
    "BarCallback",
    "DataProvider",
    "FileProvider",
    "ProviderCapabilities",
    "QualityBreakdown",
    "ResolutionCoverageSegment",
]
