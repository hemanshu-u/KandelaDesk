"""Compressed screenshot validation, atomic file storage, and cleanup for trade journals."""

from __future__ import annotations

import base64
import binascii
import os
import re
import shutil
import uuid
from datetime import datetime
from pathlib import Path
from typing import Literal

from app.core.errors import BadRequestError, NotFoundError
from app.core.timeframes import ensure_utc, utc_now
from app.journal.models import JournalScreenshotRef

MAX_SCREENSHOT_BYTES = 1_572_864  # 1.5 MiB hard per-screenshot cap
_SAFE_ID_RE = re.compile(r"^[A-Za-z0-9_.-]+$")
_PNG_MAGIC = b"\x89PNG\r\n\x1a\n"
_DATA_URL_PREFIX_RE = re.compile(r"^data:image/(png|webp);base64,", re.IGNORECASE)


def _validate_safe_segment(value: str, label: str) -> str:
    cleaned = value.strip()
    if not cleaned or not _SAFE_ID_RE.fullmatch(cleaned) or ".." in cleaned:
        raise BadRequestError(
            f"Invalid {label} identifier {value!r}.",
            details={label: value},
        )
    return cleaned


def decode_and_validate_screenshot(
    image_base64: str,
    mime: Literal["image/png", "image/webp"],
) -> bytes:
    """Decode base64 screenshot payload, verify image magic bytes, and enforce size cap."""
    raw_b64 = _DATA_URL_PREFIX_RE.sub("", image_base64.strip())
    if not raw_b64:
        raise BadRequestError("Screenshot payload must not be empty.")
    # Guard against giant base64 strings before decoding whole buffer
    if len(raw_b64) > (MAX_SCREENSHOT_BYTES * 2):
        raise BadRequestError(
            f"Screenshot exceeds maximum allowed size of {MAX_SCREENSHOT_BYTES} bytes.",
            details={"max_bytes": MAX_SCREENSHOT_BYTES},
        )
    try:
        raw_bytes = base64.b64decode(raw_b64, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise BadRequestError("Invalid base64 encoding in screenshot payload.") from exc

    if not raw_bytes:
        raise BadRequestError("Decoded screenshot payload is empty.")
    if len(raw_bytes) > MAX_SCREENSHOT_BYTES:
        raise BadRequestError(
            f"Screenshot size ({len(raw_bytes)} bytes) exceeds cap ({MAX_SCREENSHOT_BYTES} bytes).",
            details={"size_bytes": len(raw_bytes), "max_bytes": MAX_SCREENSHOT_BYTES},
        )

    if mime == "image/png":
        if not raw_bytes.startswith(_PNG_MAGIC):
            raise BadRequestError("Invalid PNG file header in screenshot payload.")
    elif mime == "image/webp" and (
        len(raw_bytes) < 12 or raw_bytes[:4] != b"RIFF" or raw_bytes[8:12] != b"WEBP"
    ):
        raise BadRequestError("Invalid WebP file header in screenshot payload.")
    return raw_bytes


class ScreenshotStorage:
    """Session-scoped screenshot storage under `<sessions_dir>/<session_id>/screenshots/`."""

    def __init__(self, sessions_dir: Path) -> None:
        self._sessions_dir = sessions_dir

    def screenshots_dir(self, session_id: str) -> Path:
        """Return safe directory path holding screenshots for `session_id`."""
        sid = _validate_safe_segment(session_id, "session_id")
        return self._sessions_dir / sid / "screenshots"

    def save_screenshot(
        self,
        *,
        session_id: str,
        image_base64: str,
        mime: Literal["image/png", "image/webp"],
        width: int | None = None,
        height: int | None = None,
        caption: str = "",
        captured_at_utc: datetime | None = None,
    ) -> JournalScreenshotRef:
        """Decode, verify, atomically write screenshot file, and return its metadata ref."""
        raw_bytes = decode_and_validate_screenshot(image_base64, mime)
        shot_id = f"shot_{uuid.uuid4().hex[:12]}"
        ext = "png" if mime == "image/png" else "webp"
        filename = f"{shot_id}.{ext}"

        target_dir = self.screenshots_dir(session_id)
        target_dir.mkdir(parents=True, exist_ok=True)
        target_path = target_dir / filename
        tmp_path = target_dir / f".{filename}.{os.getpid()}.tmp"
        try:
            with open(tmp_path, "wb") as fh:
                fh.write(raw_bytes)
                fh.flush()
                os.fsync(fh.fileno())
            os.replace(tmp_path, target_path)
        except Exception:
            if tmp_path.exists():
                tmp_path.unlink(missing_ok=True)
            raise

        ts = ensure_utc(captured_at_utc) if captured_at_utc is not None else utc_now()
        return JournalScreenshotRef(
            id=shot_id,
            filename=filename,
            mime=mime,
            size_bytes=len(raw_bytes),
            width=width,
            height=height,
            captured_at_utc=ts,
            caption=caption.strip(),
        )

    def resolve_file_or_raise(self, session_id: str, ref: JournalScreenshotRef) -> Path:
        """Return verified screenshot file path on disk or raise NotFoundError."""
        target_dir = self.screenshots_dir(session_id).resolve()
        fname = _validate_safe_segment(ref.filename, "filename")
        candidate = (target_dir / fname).resolve()
        if candidate.parent != target_dir or not candidate.is_file():
            raise NotFoundError(
                f"Screenshot file {ref.filename!r} not found.",
                details={"session_id": session_id, "screenshot_id": ref.id},
            )
        return candidate

    def delete_files(self, session_id: str, refs: list[JournalScreenshotRef]) -> None:
        """Delete specified screenshot files if present on disk."""
        if not refs:
            return
        base = self.screenshots_dir(session_id)
        for ref in refs:
            try:
                fname = _validate_safe_segment(ref.filename, "filename")
                (base / fname).unlink(missing_ok=True)
            except BadRequestError:
                continue

    def clone_files(
        self,
        source_session_id: str,
        target_session_id: str,
        refs: list[JournalScreenshotRef],
    ) -> list[JournalScreenshotRef]:
        """Copy screenshot files cleanly to a duplicated session folder."""
        if not refs:
            return []
        src_dir = self.screenshots_dir(source_session_id)
        dst_dir = self.screenshots_dir(target_session_id)
        copied: list[JournalScreenshotRef] = []
        for ref in refs:
            try:
                fname = _validate_safe_segment(ref.filename, "filename")
            except BadRequestError:
                continue
            src_path = src_dir / fname
            if not src_path.is_file():
                continue
            dst_dir.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src_path, dst_dir / fname)
            copied.append(ref.model_copy())
        return copied
