"""Domain and API wire schemas for Phase 10 Trade Journal & Session Reviews."""

from __future__ import annotations

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field


class JournalScreenshotRef(BaseModel):
    """Metadata referencing a compressed chart screenshot stored in the session folder."""

    id: str
    filename: str
    mime: Literal["image/png", "image/webp"]
    size_bytes: int
    width: int | None = None
    height: int | None = None
    captured_at_utc: datetime
    caption: str = ""


class TradeJournalEntry(BaseModel):
    """User-authored trade annotation keyed by `(session_id, position_id)`."""

    id: str
    session_id: str
    position_id: str
    note: str = ""
    tags: list[str] = Field(default_factory=list)
    emotion: str = ""
    confidence_rating: int | None = Field(default=None, ge=1, le=5)
    setup_label: str = ""
    mistakes: list[str] = Field(default_factory=list)
    screenshots: list[JournalScreenshotRef] = Field(default_factory=list)
    hidden: bool = False
    created_at_utc: datetime
    updated_at_utc: datetime


class SessionReviewRecord(BaseModel):
    """Session-level review note and overall rating."""

    session_id: str
    note: str = ""
    rating: int | None = Field(default=None, ge=1, le=5)
    tags: list[str] = Field(default_factory=list)
    created_at_utc: datetime
    updated_at_utc: datetime


class TradeJournalUpsertRequest(BaseModel):
    """Create or update a trade journal annotation (allowed on ended sessions)."""

    note: str | None = None
    tags: list[str] | None = None
    emotion: str | None = None
    confidence_rating: int | None = Field(default=None, ge=1, le=5)
    clear_rating: bool = False
    setup_label: str | None = None
    mistakes: list[str] | None = None


class SessionReviewUpsertRequest(BaseModel):
    """Create or update a session-level review (allowed on ended sessions)."""

    note: str | None = None
    rating: int | None = Field(default=None, ge=1, le=5)
    clear_rating: bool = False
    tags: list[str] | None = None


class JournalScreenshotUploadRequest(BaseModel):
    """Upload a size-capped compressed PNG/WebP chart screenshot for a position."""

    image_base64: str
    mime: Literal["image/png", "image/webp"] = "image/png"
    width: int | None = Field(default=None, ge=1, le=16384)
    height: int | None = Field(default=None, ge=1, le=16384)
    caption: str = ""
    captured_at_utc: datetime | None = None


class JournalListResponse(BaseModel):
    """All visible journal entries and optional session review for a session."""

    session_id: str
    entries: list[TradeJournalEntry] = Field(default_factory=list)
    review: SessionReviewRecord | None = None
    hidden_count: int = 0


class JournalTagSuggestionsResponse(BaseModel):
    """Autocomplete suggestions collected from persisted journal entries."""

    tags: list[str] = Field(default_factory=list)
    setups: list[str] = Field(default_factory=list)
    emotions: list[str] = Field(default_factory=list)


class JournalDeleteResponse(BaseModel):
    """Delete response for journal entries or screenshots."""

    deleted: bool
    session_id: str
    position_id: str
    screenshot_id: str | None = None


class SessionReviewResponse(BaseModel):
    """Session-level review wrapper (nullable when no review note written yet)."""

    session_id: str
    review: SessionReviewRecord | None = None
