"""SQLite repository for rewind-safe trade journals, session reviews & screenshots."""

from __future__ import annotations

import json
import sqlite3
import uuid
from collections.abc import Iterable
from pathlib import Path
from typing import Any, Literal

from app.core.errors import NotFoundError
from app.core.timeframes import ensure_utc, format_iso_utc, parse_iso_utc, utc_now
from app.db.connection import SQLiteConnectionManager
from app.journal.models import (
    JournalListResponse,
    JournalScreenshotRef,
    JournalTagSuggestionsResponse,
    SessionReviewRecord,
    TradeJournalEntry,
)
from app.journal.screenshots import ScreenshotStorage


def _normalize_str_list(values: Iterable[str] | None) -> list[str]:
    if values is None:
        return []
    out: list[str] = []
    seen: set[str] = set()
    for raw in values:
        cleaned = str(raw).strip()
        if cleaned and cleaned.lower() not in seen:
            seen.add(cleaned.lower())
            out.append(cleaned)
    return out


class JournalRepository:
    """Manages `trade_journal`, `session_review`, rewind hide/restore, and screenshot files."""

    def __init__(
        self,
        conn_mgr: SQLiteConnectionManager,
        sessions_dir: Path,
    ) -> None:
        self._conn_mgr = conn_mgr
        self._screenshots = ScreenshotStorage(sessions_dir)

    @property
    def screenshot_storage(self) -> ScreenshotStorage:
        """Return underlying screenshot file helper."""
        return self._screenshots

    @staticmethod
    def _row_to_entry(row: sqlite3.Row) -> TradeJournalEntry:
        shots_raw = json.loads(str(row["screenshots_json"] or "[]"))
        shots = [JournalScreenshotRef.model_validate(item) for item in shots_raw]
        return TradeJournalEntry(
            id=str(row["id"]),
            session_id=str(row["session_id"]),
            position_id=str(row["position_id"]),
            note=str(row["note"] or ""),
            tags=list(json.loads(str(row["tags_json"] or "[]"))),
            emotion=str(row["emotion"] or ""),
            confidence_rating=(
                int(row["confidence_rating"])
                if row["confidence_rating"] is not None
                else None
            ),
            setup_label=str(row["setup_label"] or ""),
            mistakes=list(json.loads(str(row["mistakes_json"] or "[]"))),
            screenshots=shots,
            hidden=bool(row["hidden"]),
            created_at_utc=parse_iso_utc(str(row["created_at_utc"])),
            updated_at_utc=parse_iso_utc(str(row["updated_at_utc"])),
        )

    @staticmethod
    def _row_to_review(row: sqlite3.Row) -> SessionReviewRecord:
        return SessionReviewRecord(
            session_id=str(row["session_id"]),
            note=str(row["note"] or ""),
            rating=int(row["rating"]) if row["rating"] is not None else None,
            tags=list(json.loads(str(row["tags_json"] or "[]"))),
            created_at_utc=parse_iso_utc(str(row["created_at_utc"])),
            updated_at_utc=parse_iso_utc(str(row["updated_at_utc"])),
        )

    def _ensure_session_exists(self, conn: sqlite3.Connection, session_id: str) -> None:
        row = conn.execute("SELECT id FROM sessions WHERE id = ?;", (session_id,)).fetchone()
        if row is None:
            raise NotFoundError(
                f"Session {session_id!r} not found.",
                details={"session_id": session_id},
            )

    def get_entry(
        self,
        session_id: str,
        position_id: str,
        *,
        include_hidden: bool = False,
    ) -> TradeJournalEntry | None:
        """Fetch one journal entry for `(session_id, position_id)`."""
        with self._conn_mgr.connect() as conn:
            self._ensure_session_exists(conn, session_id)
            sql = "SELECT * FROM trade_journal WHERE session_id = ? AND position_id = ?"
            if not include_hidden:
                sql += " AND hidden = 0"
            sql += ";"
            row = conn.execute(sql, (session_id, position_id)).fetchone()
        return self._row_to_entry(row) if row is not None else None

    def list_entries(
        self,
        session_id: str,
        *,
        include_hidden: bool = False,
        tag: str | None = None,
        emotion: str | None = None,
        search: str | None = None,
    ) -> JournalListResponse:
        """List journal entries, hidden count, and session review for `session_id`."""
        with self._conn_mgr.connect() as conn:
            self._ensure_session_exists(conn, session_id)
            rows = conn.execute(
                """
                SELECT * FROM trade_journal
                WHERE session_id = ?
                ORDER BY created_at_utc ASC, position_id ASC;
                """,
                (session_id,),
            ).fetchall()
            review_row = conn.execute(
                "SELECT * FROM session_review WHERE session_id = ?;",
                (session_id,),
            ).fetchone()

        entries_all = [self._row_to_entry(r) for r in rows]
        hidden_count = sum(1 for e in entries_all if e.hidden)
        filtered: list[TradeJournalEntry] = []
        norm_tag = tag.strip().lower() if tag and tag.strip() else None
        norm_emotion = emotion.strip().lower() if emotion and emotion.strip() else None
        norm_search = search.strip().lower() if search and search.strip() else None

        for entry in entries_all:
            if not include_hidden and entry.hidden:
                continue
            if norm_tag is not None and not any(t.lower() == norm_tag for t in entry.tags):
                continue
            if norm_emotion is not None and entry.emotion.strip().lower() != norm_emotion:
                continue
            if norm_search is not None:
                haystack = " ".join(
                    [
                        entry.position_id,
                        entry.note,
                        entry.setup_label,
                        entry.emotion,
                        *entry.tags,
                        *entry.mistakes,
                    ]
                ).lower()
                if norm_search not in haystack:
                    continue
            filtered.append(entry)

        review = self._row_to_review(review_row) if review_row is not None else None
        return JournalListResponse(
            session_id=session_id,
            entries=filtered,
            review=review,
            hidden_count=hidden_count,
        )

    def upsert_entry(
        self,
        session_id: str,
        position_id: str,
        *,
        note: str | None = None,
        tags: list[str] | None = None,
        emotion: str | None = None,
        confidence_rating: int | None = None,
        clear_rating: bool = False,
        setup_label: str | None = None,
        mistakes: list[str] | None = None,
    ) -> TradeJournalEntry:
        """Create or update trade journal annotations (permitted on ended sessions)."""
        pos_clean = position_id.strip()
        if not pos_clean:
            raise NotFoundError("position_id must not be empty.")
        now = format_iso_utc(utc_now())

        with self._conn_mgr.transaction() as conn:
            self._ensure_session_exists(conn, session_id)
            existing_row = conn.execute(
                "SELECT * FROM trade_journal WHERE session_id = ? AND position_id = ?;",
                (session_id, pos_clean),
            ).fetchone()
            if existing_row is not None:
                existing = self._row_to_entry(existing_row)
                next_note = note if note is not None else existing.note
                next_tags = _normalize_str_list(tags) if tags is not None else existing.tags
                next_emotion = emotion.strip() if emotion is not None else existing.emotion
                next_rating = (
                    None
                    if clear_rating
                    else (
                        confidence_rating
                        if confidence_rating is not None
                        else existing.confidence_rating
                    )
                )
                next_setup = (
                    setup_label.strip() if setup_label is not None else existing.setup_label
                )
                next_mistakes = (
                    _normalize_str_list(mistakes) if mistakes is not None else existing.mistakes
                )
                conn.execute(
                    """
                    UPDATE trade_journal
                    SET note = ?,
                        tags_json = ?,
                        emotion = ?,
                        confidence_rating = ?,
                        setup_label = ?,
                        mistakes_json = ?,
                        hidden = 0,
                        updated_at_utc = ?
                    WHERE session_id = ? AND position_id = ?;
                    """,
                    (
                        next_note,
                        json.dumps(next_tags),
                        next_emotion,
                        next_rating,
                        next_setup,
                        json.dumps(next_mistakes),
                        now,
                        session_id,
                        pos_clean,
                    ),
                )
            else:
                entry_id = f"jrn_{uuid.uuid4().hex[:16]}"
                next_tags = _normalize_str_list(tags)
                next_mistakes = _normalize_str_list(mistakes)
                next_rating = None if clear_rating else confidence_rating
                conn.execute(
                    """
                    INSERT INTO trade_journal (
                        id, session_id, position_id, note, tags_json, emotion,
                        confidence_rating, setup_label, mistakes_json, screenshots_json,
                        hidden, created_at_utc, updated_at_utc
                    )
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', 0, ?, ?);
                    """,
                    (
                        entry_id,
                        session_id,
                        pos_clean,
                        note or "",
                        json.dumps(next_tags),
                        (emotion or "").strip(),
                        next_rating,
                        (setup_label or "").strip(),
                        json.dumps(next_mistakes),
                        now,
                        now,
                    ),
                )
            saved = conn.execute(
                "SELECT * FROM trade_journal WHERE session_id = ? AND position_id = ?;",
                (session_id, pos_clean),
            ).fetchone()
            assert saved is not None
            return self._row_to_entry(saved)

    def delete_entry(self, session_id: str, position_id: str) -> bool:
        """Delete a trade journal entry explicitly and clean any attached screenshot files."""
        with self._conn_mgr.transaction() as conn:
            self._ensure_session_exists(conn, session_id)
            row = conn.execute(
                "SELECT * FROM trade_journal WHERE session_id = ? AND position_id = ?;",
                (session_id, position_id),
            ).fetchone()
            if row is None:
                return False
            entry = self._row_to_entry(row)
            conn.execute(
                "DELETE FROM trade_journal WHERE session_id = ? AND position_id = ?;",
                (session_id, position_id),
            )
        self._screenshots.delete_files(session_id, entry.screenshots)
        return True

    def add_screenshot(
        self,
        session_id: str,
        position_id: str,
        *,
        image_base64: str,
        mime: Literal["image/png", "image/webp"] = "image/png",
        width: int | None = None,
        height: int | None = None,
        caption: str = "",
        captured_at_utc: Any = None,
    ) -> tuple[TradeJournalEntry, JournalScreenshotRef]:
        """Store compressed screenshot under session folder and attach ref to `trade_journal`."""
        with self._conn_mgr.connect() as conn:
            self._ensure_session_exists(conn, session_id)

        ref = self._screenshots.save_screenshot(
            session_id=session_id,
            image_base64=image_base64,
            mime=mime,
            width=width,
            height=height,
            caption=caption,
            captured_at_utc=ensure_utc(captured_at_utc) if captured_at_utc is not None else None,
        )
        now = format_iso_utc(utc_now())
        with self._conn_mgr.transaction() as conn:
            row = conn.execute(
                "SELECT * FROM trade_journal WHERE session_id = ? AND position_id = ?;",
                (session_id, position_id),
            ).fetchone()
            if row is None:
                entry_id = f"jrn_{uuid.uuid4().hex[:16]}"
                shots = [ref.model_dump(mode="json")]
                conn.execute(
                    """
                    INSERT INTO trade_journal (
                        id, session_id, position_id, note, tags_json, emotion,
                        confidence_rating, setup_label, mistakes_json, screenshots_json,
                        hidden, created_at_utc, updated_at_utc
                    )
                    VALUES (?, ?, ?, '', '[]', '', NULL, '', '[]', ?, 0, ?, ?);
                    """,
                    (entry_id, session_id, position_id, json.dumps(shots), now, now),
                )
            else:
                entry = self._row_to_entry(row)
                shots = [s.model_dump(mode="json") for s in entry.screenshots]
                shots.append(ref.model_dump(mode="json"))
                conn.execute(
                    """
                    UPDATE trade_journal
                    SET screenshots_json = ?, hidden = 0, updated_at_utc = ?
                    WHERE session_id = ? AND position_id = ?;
                    """,
                    (json.dumps(shots), now, session_id, position_id),
                )
            updated_row = conn.execute(
                "SELECT * FROM trade_journal WHERE session_id = ? AND position_id = ?;",
                (session_id, position_id),
            ).fetchone()
            assert updated_row is not None
            return self._row_to_entry(updated_row), ref

    def delete_screenshot(
        self,
        session_id: str,
        position_id: str,
        screenshot_id: str,
    ) -> TradeJournalEntry:
        """Detach screenshot ref from `trade_journal` and unlink its file from disk."""
        removed: list[JournalScreenshotRef] = []
        with self._conn_mgr.transaction() as conn:
            self._ensure_session_exists(conn, session_id)
            row = conn.execute(
                "SELECT * FROM trade_journal WHERE session_id = ? AND position_id = ?;",
                (session_id, position_id),
            ).fetchone()
            if row is None:
                raise NotFoundError(
                    f"Journal entry for position {position_id!r} not found.",
                    details={"session_id": session_id, "position_id": position_id},
                )
            entry = self._row_to_entry(row)
            remaining: list[JournalScreenshotRef] = []
            for s in entry.screenshots:
                if s.id == screenshot_id:
                    removed.append(s)
                else:
                    remaining.append(s)
            if not removed:
                raise NotFoundError(
                    f"Screenshot {screenshot_id!r} not found.",
                    details={
                        "session_id": session_id,
                        "position_id": position_id,
                        "screenshot_id": screenshot_id,
                    },
                )
            now = format_iso_utc(utc_now())
            conn.execute(
                """
                UPDATE trade_journal
                SET screenshots_json = ?, updated_at_utc = ?
                WHERE session_id = ? AND position_id = ?;
                """,
                (
                    json.dumps([s.model_dump(mode="json") for s in remaining]),
                    now,
                    session_id,
                    position_id,
                ),
            )
            saved_row = conn.execute(
                "SELECT * FROM trade_journal WHERE session_id = ? AND position_id = ?;",
                (session_id, position_id),
            ).fetchone()
            assert saved_row is not None
            updated = self._row_to_entry(saved_row)
        self._screenshots.delete_files(session_id, removed)
        return updated

    def get_screenshot_file(
        self,
        session_id: str,
        position_id: str,
        screenshot_id: str,
    ) -> tuple[Path, str]:
        """Resolve verified screenshot path + MIME content type on disk."""
        entry = self.get_entry(session_id, position_id, include_hidden=True)
        if entry is None:
            raise NotFoundError(
                f"Journal entry for position {position_id!r} not found.",
                details={"session_id": session_id, "position_id": position_id},
            )
        target_ref = next((s for s in entry.screenshots if s.id == screenshot_id), None)
        if target_ref is None:
            raise NotFoundError(
                f"Screenshot {screenshot_id!r} not found.",
                details={"session_id": session_id, "screenshot_id": screenshot_id},
            )
        file_path = self._screenshots.resolve_file_or_raise(session_id, target_ref)
        return file_path, target_ref.mime

    # ------------------------------------------------------------------
    # Rewind Hide / Restore & End-of-Session Purge
    # ------------------------------------------------------------------
    def sync_active_positions(
        self,
        session_id: str,
        active_position_ids: set[str],
    ) -> tuple[int, int]:
        """Hide journal entries undone by rewind (`hidden=1`), restore any present (`hidden=0`).

        Returns `(newly_hidden_count, restored_count)`.
        """
        now = format_iso_utc(utc_now())
        newly_hidden = 0
        restored = 0
        with self._conn_mgr.transaction() as conn:
            rows = conn.execute(
                "SELECT id, position_id, hidden FROM trade_journal WHERE session_id = ?;",
                (session_id,),
            ).fetchall()
            for r in rows:
                pid = str(r["position_id"])
                is_hidden = bool(r["hidden"])
                exists_now = pid in active_position_ids
                if not exists_now and not is_hidden:
                    conn.execute(
                        "UPDATE trade_journal SET hidden = 1, updated_at_utc = ? WHERE id = ?;",
                        (now, str(r["id"])),
                    )
                    newly_hidden += 1
                elif exists_now and is_hidden:
                    conn.execute(
                        "UPDATE trade_journal SET hidden = 0, updated_at_utc = ? WHERE id = ?;",
                        (now, str(r["id"])),
                    )
                    restored += 1
        return newly_hidden, restored

    def purge_hidden_entries(self, session_id: str) -> int:
        """Permanently purge hidden rewind-orphaned entries and delete their screenshots."""
        removed_shots: list[JournalScreenshotRef] = []
        with self._conn_mgr.transaction() as conn:
            rows = conn.execute(
                "SELECT * FROM trade_journal WHERE session_id = ? AND hidden = 1;",
                (session_id,),
            ).fetchall()
            if not rows:
                return 0
            for r in rows:
                removed_shots.extend(self._row_to_entry(r).screenshots)
            cursor = conn.execute(
                "DELETE FROM trade_journal WHERE session_id = ? AND hidden = 1;",
                (session_id,),
            )
            purged = int(cursor.rowcount)
        self._screenshots.delete_files(session_id, removed_shots)
        return purged

    # ------------------------------------------------------------------
    # Session Review & Autocomplete & Duplication
    # ------------------------------------------------------------------
    def get_review(self, session_id: str) -> SessionReviewRecord | None:
        """Fetch session-level review if any exists."""
        with self._conn_mgr.connect() as conn:
            self._ensure_session_exists(conn, session_id)
            row = conn.execute(
                "SELECT * FROM session_review WHERE session_id = ?;",
                (session_id,),
            ).fetchone()
        return self._row_to_review(row) if row is not None else None

    def upsert_review(
        self,
        session_id: str,
        *,
        note: str | None = None,
        rating: int | None = None,
        clear_rating: bool = False,
        tags: list[str] | None = None,
    ) -> SessionReviewRecord:
        """Create or update session-level review (permitted on ended sessions)."""
        now = format_iso_utc(utc_now())
        with self._conn_mgr.transaction() as conn:
            self._ensure_session_exists(conn, session_id)
            row = conn.execute(
                "SELECT * FROM session_review WHERE session_id = ?;",
                (session_id,),
            ).fetchone()
            if row is not None:
                cur = self._row_to_review(row)
                next_note = note if note is not None else cur.note
                next_rating = (
                    None
                    if clear_rating
                    else (rating if rating is not None else cur.rating)
                )
                next_tags = _normalize_str_list(tags) if tags is not None else cur.tags
                conn.execute(
                    """
                    UPDATE session_review
                    SET note = ?, rating = ?, tags_json = ?, updated_at_utc = ?
                    WHERE session_id = ?;
                    """,
                    (next_note, next_rating, json.dumps(next_tags), now, session_id),
                )
            else:
                next_rating = None if clear_rating else rating
                next_tags = _normalize_str_list(tags)
                conn.execute(
                    """
                    INSERT INTO session_review (
                        session_id, note, rating, tags_json, created_at_utc, updated_at_utc
                    )
                    VALUES (?, ?, ?, ?, ?, ?);
                    """,
                    (session_id, note or "", next_rating, json.dumps(next_tags), now, now),
                )
            saved = conn.execute(
                "SELECT * FROM session_review WHERE session_id = ?;",
                (session_id,),
            ).fetchone()
            assert saved is not None
            return self._row_to_review(saved)

    def list_tag_suggestions(
        self, session_id: str | None = None
    ) -> JournalTagSuggestionsResponse:
        """Collect distinct tags, setup labels, and emotions for autocomplete."""
        tags_seen: dict[str, str] = {}
        setups_seen: dict[str, str] = {}
        emotions_seen: dict[str, str] = {}

        with self._conn_mgr.connect() as conn:
            if session_id is not None:
                t_rows = conn.execute(
                    """
                    SELECT tags_json, setup_label, emotion
                    FROM trade_journal
                    WHERE session_id = ? AND hidden = 0;
                    """,
                    (session_id,),
                ).fetchall()
                r_rows = conn.execute(
                    "SELECT tags_json FROM session_review WHERE session_id = ?;",
                    (session_id,),
                ).fetchall()
            else:
                t_rows = conn.execute(
                    "SELECT tags_json, setup_label, emotion FROM trade_journal WHERE hidden = 0;"
                ).fetchall()
                r_rows = conn.execute("SELECT tags_json FROM session_review;").fetchall()

        for row in t_rows:
            for tag in json.loads(str(row["tags_json"] or "[]")):
                cleaned = str(tag).strip()
                if cleaned:
                    tags_seen.setdefault(cleaned.lower(), cleaned)
            setup = str(row["setup_label"] or "").strip()
            if setup:
                setups_seen.setdefault(setup.lower(), setup)
            emotion = str(row["emotion"] or "").strip()
            if emotion:
                emotions_seen.setdefault(emotion.lower(), emotion)

        for row in r_rows:
            for tag in json.loads(str(row["tags_json"] or "[]")):
                cleaned = str(tag).strip()
                if cleaned:
                    tags_seen.setdefault(cleaned.lower(), cleaned)

        return JournalTagSuggestionsResponse(
            tags=sorted(tags_seen.values(), key=str.lower),
            setups=sorted(setups_seen.values(), key=str.lower),
            emotions=sorted(emotions_seen.values(), key=str.lower),
        )

    def clone_session_journal(
        self,
        source_session_id: str,
        target_session_id: str,
        *,
        copy_notes: bool = True,
        copy_screenshots: bool = False,
    ) -> None:
        """Clone journal notes (and optionally screenshots) cleanly during session duplicate."""
        if not copy_notes and not copy_screenshots:
            return
        now = format_iso_utc(utc_now())
        with self._conn_mgr.transaction() as conn:
            self._ensure_session_exists(conn, source_session_id)
            self._ensure_session_exists(conn, target_session_id)

            rev_row = conn.execute(
                "SELECT * FROM session_review WHERE session_id = ?;",
                (source_session_id,),
            ).fetchone()
            if rev_row is not None and copy_notes:
                conn.execute(
                    """
                    INSERT OR REPLACE INTO session_review (
                        session_id, note, rating, tags_json, created_at_utc, updated_at_utc
                    )
                    VALUES (?, ?, ?, ?, ?, ?);
                    """,
                    (
                        target_session_id,
                        str(rev_row["note"] or ""),
                        rev_row["rating"],
                        str(rev_row["tags_json"] or "[]"),
                        now,
                        now,
                    ),
                )

            j_rows = conn.execute(
                "SELECT * FROM trade_journal WHERE session_id = ? AND hidden = 0;",
                (source_session_id,),
            ).fetchall()
            for r in j_rows:
                entry = self._row_to_entry(r)
                copied_shots = (
                    self._screenshots.clone_files(
                        source_session_id, target_session_id, entry.screenshots
                    )
                    if copy_screenshots
                    else []
                )
                note_val = entry.note if copy_notes else ""
                tags_val = entry.tags if copy_notes else []
                emotion_val = entry.emotion if copy_notes else ""
                rating_val = entry.confidence_rating if copy_notes else None
                setup_val = entry.setup_label if copy_notes else ""
                mistakes_val = entry.mistakes if copy_notes else []
                # Keep cloned position entries hidden until duplicated session opens matching trades
                conn.execute(
                    """
                    INSERT INTO trade_journal (
                        id, session_id, position_id, note, tags_json, emotion,
                        confidence_rating, setup_label, mistakes_json, screenshots_json,
                        hidden, created_at_utc, updated_at_utc
                    )
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?);
                    """,
                    (
                        f"jrn_{uuid.uuid4().hex[:16]}",
                        target_session_id,
                        entry.position_id,
                        note_val,
                        json.dumps(tags_val),
                        emotion_val,
                        rating_val,
                        setup_val,
                        json.dumps(mistakes_val),
                        json.dumps([s.model_dump(mode="json") for s in copied_shots]),
                        now,
                        now,
                    ),
                )
