"""Parser for HistData.com `.txt` gap-report companion files."""

from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path

from app.ingestion.timezone_utils import parse_timezone_spec

_GAP_LINE_RE = re.compile(
    r"^Gap of (\d+)s found between (\d{14}) and (\d{14})\.",
    re.IGNORECASE,
)


@dataclass(frozen=True, slots=True)
class KnownGapAnnotation:
    """Time span documented as a known data gap by a source companion report."""

    start_utc: datetime
    end_utc: datetime
    gap_seconds: int
    source_file: str


def is_histdata_gap_report(path: Path) -> bool:
    """Return True if `path` looks like a HistData status report `.txt` file."""
    if not path.is_file() or path.suffix.lower() != ".txt":
        return False
    try:
        with path.open("r", encoding="utf-8", errors="replace") as fh:
            head = "".join(fh.readline() for _ in range(4))
        return "HistData.com" in head and "Status Report" in head
    except OSError:
        return False


def parse_histdata_gap_report(
    txt_path: Path,
    source_timezone: str,
) -> list[KnownGapAnnotation]:
    """Parse gap spans from a HistData `.txt` file and convert them to UTC."""
    if not txt_path.exists():
        return []
    tz = parse_timezone_spec(source_timezone)
    annotations: list[KnownGapAnnotation] = []
    with txt_path.open("r", encoding="utf-8", errors="replace") as fh:
        for raw_line in fh:
            match = _GAP_LINE_RE.match(raw_line.strip())
            if not match:
                continue
            gap_sec = int(match.group(1))
            start_naive = datetime.strptime(match.group(2), "%Y%m%d%H%M%S")
            end_naive = datetime.strptime(match.group(3), "%Y%m%d%H%M%S")
            start_utc = start_naive.replace(tzinfo=tz).astimezone(UTC)
            end_utc = end_naive.replace(tzinfo=tz).astimezone(UTC)
            annotations.append(
                KnownGapAnnotation(
                    start_utc=start_utc,
                    end_utc=end_utc,
                    gap_seconds=gap_sec,
                    source_file=txt_path.name,
                )
            )
    return annotations
