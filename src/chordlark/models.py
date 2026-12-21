"""Songs, analyses, edits and timings: the queries the API and the job runner use."""

from __future__ import annotations

import base64
import json
import secrets
import sqlite3
from dataclasses import dataclass
from typing import Any

from .analysis.base import DEFAULT_SECONDS_PER_SONG_SECOND, STAGE_TEXT, Stage
from .db import Database, now
from .sheet import ChordSheet, dump_sheet, parse_sheet

TERMINAL = ("done", "failed", "cancelled")
ACTIVE = ("queued", "running")
MODEL_LOAD_S = 2.0  # added to estimates: models load once per worker
GIVEN_BEATS_SHARE = 0.25  # of the time an analysis takes when the beats are given (phase 0)


def new_id() -> str:
    return secrets.token_urlsafe(9)


class NotFound(Exception):
    pass


class Conflict(Exception):
    pass


# ---------------------------------------------------------------------------------------------
# Songs


def _latest_done_sheet(db: Database, song_id: str) -> tuple[str, str] | None:
    row = db.one(
        "SELECT id, sheet FROM analyses WHERE song_id = ? AND state = 'done' "
        "ORDER BY created_at DESC, rowid DESC LIMIT 1",
        (song_id,),
    )
    return (row["id"], row["sheet"]) if row else None


def _detected_tuning(db: Database, song_id: str) -> float | None:
    row = db.one(
        "SELECT json_extract(sheet, '$.tuning_hz') AS hz FROM analyses "
        "WHERE song_id = ? AND state = 'done' ORDER BY created_at DESC, rowid DESC LIMIT 1",
        (song_id,),
    )
    return row["hz"] if row else None


def song_summary(db: Database, row: sqlite3.Row) -> dict[str, Any]:
    latest = db.one(
        "SELECT id, state, quality, stage, progress FROM analyses WHERE song_id = ? "
        "ORDER BY created_at DESC, rowid DESC LIMIT 1",
        (row["id"],),
    )
    key = tempo = tuning = None
    edit = db.one("SELECT sheet FROM edits WHERE song_id = ? AND sheet IS NOT NULL", (row["id"],))
    sheet_json = edit["sheet"] if edit else None
    if sheet_json is None:
        done = _latest_done_sheet(db, row["id"])
        sheet_json = done[1] if done else None
    if sheet_json:
        data = json.loads(sheet_json)
        key = data.get("key")
        tempo = data.get("tempo_bpm")
        tuning = data.get("tuning_hz")
        if tuning is None and edit:  # an edit from before the tuning was kept
            tuning = _detected_tuning(db, row["id"])
    has_chords = sheet_json is not None
    return {
        "id": row["id"],
        "title": row["title"],
        "kind": row["kind"],
        "source": row["source"],
        "duration_s": row["duration_s"],
        "size": row["size"],
        "video_dropped": bool(row["video_dropped"]),
        "created_at": row["created_at"],
        "key": key,
        "tempo_bpm": tempo,
        "tuning_hz": tuning,
        # EBU R 128 integrated loudness and true peak; None until measured.
        "loudness_lufs": row["loudness_lufs"],
        "peak_db": row["peak_db"],
        "has_chords": has_chords,
        "analysis": (
            {
                "id": latest["id"],
                "state": latest["state"],
                "quality": latest["quality"],
                "stage": latest["stage"],
                "progress": latest["progress"],
            }
            if latest
            else None
        ),
        "media_type": media_type(row["media_path"]),
    }


def media_type(path: str) -> str:
    if path.endswith(".webm"):
        return "video/webm"
    if path.endswith(".mp4"):
        return "video/mp4"
    return "audio/mp4"


def create_song(
    db: Database,
    *,
    song_id: str,
    title: str,
    original_filename: str | None,
    kind: str,
    media_path: str,
    audio_path: str,
    duration_s: float,
    size: int,
    video_dropped: bool,
    owner_id: str,
    source: str = "upload",
    source_url: str | None = None,
) -> sqlite3.Row:
    db.execute(
        "INSERT INTO songs (id, title, original_filename, kind, source, source_url, media_path, "
        "audio_path, duration_s, size, video_dropped, created_at, owner_id) "
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        (song_id, title, original_filename, kind, source, source_url, media_path, audio_path,
         duration_s, size, int(video_dropped), now(), owner_id),
    )  # fmt: skip
    return get_song_row(db, song_id, owner=owner_id)


# Every query a request can reach takes ``owner``: the id of the signed-in user, whose songs are
# the only ones they can see, or None where every song may be seen (one user: a password or no
# login; or the app itself, such as the job runner). Someone else's song reads as missing.


def get_song_row(db: Database, song_id: str, *, owner: str | None) -> sqlite3.Row:
    row = db.one("SELECT * FROM songs WHERE id = ?", (song_id,))
    if row is None or (owner is not None and row["owner_id"] != owner):
        raise NotFound("No song with this id.")
    return row


def _encode_cursor(created_at: str, song_id: str) -> str:
    return base64.urlsafe_b64encode(f"{created_at}|{song_id}".encode()).decode()


def _decode_cursor(cursor: str) -> tuple[str, str]:
    try:
        created_at, song_id = base64.urlsafe_b64decode(cursor.encode()).decode().split("|", 1)
    except (ValueError, UnicodeDecodeError) as e:
        raise ValueError("bad cursor") from e
    return created_at, song_id


def list_songs(db: Database, q: str | None, cursor: str | None, limit: int, *,
               owner: str | None) -> dict[str, Any]:  # fmt: skip
    where = []
    args: list[Any] = []
    if owner is not None:
        where.append("owner_id = ?")
        args.append(owner)
    if q:
        where.append("title LIKE ? ESCAPE '\\'")
        esc = q.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
        args.append(f"%{esc}%")
    if cursor:
        created_at, sid = _decode_cursor(cursor)
        where.append("(created_at < ? OR (created_at = ? AND id < ?))")
        args += [created_at, created_at, sid]
    sql = "SELECT * FROM songs"
    if where:
        sql += " WHERE " + " AND ".join(where)
    sql += " ORDER BY created_at DESC, id DESC LIMIT ?"
    args.append(limit + 1)
    rows = db.query(sql, tuple(args))
    more = len(rows) > limit
    rows = rows[:limit]
    return {
        "songs": [song_summary(db, r) for r in rows],
        "next_cursor": _encode_cursor(rows[-1]["created_at"], rows[-1]["id"]) if more else None,
    }


def rename_song(db: Database, song_id: str, title: str, *, owner: str | None) -> None:
    get_song_row(db, song_id, owner=owner)
    if db.execute("UPDATE songs SET title = ? WHERE id = ?", (title, song_id)) == 0:
        raise NotFound("No song with this id.")


def delete_song(db: Database, song_id: str, *, owner: str | None) -> None:
    get_song_row(db, song_id, owner=owner)
    if db.execute("DELETE FROM songs WHERE id = ?", (song_id,)) == 0:
        raise NotFound("No song with this id.")


# ---------------------------------------------------------------------------------------------
# Analyses


def seconds_per_song_second(db: Database, quality: str) -> float:
    row = db.one("SELECT seconds_per_song_second FROM timings WHERE quality = ?", (quality,))
    if row:
        return float(row["seconds_per_song_second"])
    return DEFAULT_SECONDS_PER_SONG_SECOND.get(quality, 0.05)


def estimate_seconds(db: Database, quality: str, duration_s: float) -> float:
    return round(seconds_per_song_second(db, quality) * duration_s + MODEL_LOAD_S, 1)


def record_timing(db: Database, quality: str, seconds: float, duration_s: float) -> None:
    """Moving average of analysis seconds per second of song."""
    if duration_s <= 0:
        return
    measured = seconds / duration_s
    with db.transaction() as c:
        row = c.execute("SELECT * FROM timings WHERE quality = ?", (quality,)).fetchone()
        if row is None:
            c.execute("INSERT INTO timings VALUES (?, ?, 1)", (quality, measured))
        else:
            avg = 0.7 * row["seconds_per_song_second"] + 0.3 * measured
            c.execute(
                "UPDATE timings SET seconds_per_song_second = ?, runs = runs + 1 WHERE quality = ?",
                (avg, quality),
            )


def queue_analysis(db: Database, song_id: str, quality: str, *, owner: str | None,
                   beats: str | None = None) -> str:
    """Queue an analysis, unless one is already waiting or running for the song (then that one
    is returned). ``beats``: GivenBeats as JSON, to find the chords on them."""
    song = get_song_row(db, song_id, owner=owner)
    with db.transaction() as c:
        active = c.execute(
            "SELECT id FROM analyses WHERE song_id = ? AND state IN ('queued', 'running')",
            (song_id,),
        ).fetchone()
        if active:
            return active["id"]
        aid = new_id()
        estimate = estimate_seconds(db, quality, song["duration_s"])
        if beats is not None:  # finding the beat is most of the work
            estimate = round(max(MODEL_LOAD_S, estimate * GIVEN_BEATS_SHARE), 1)
        c.execute(
            "INSERT INTO analyses (id, song_id, quality, state, stage, progress, estimate_s, "
            "created_at, beats) VALUES (?, ?, ?, 'queued', NULL, 0, ?, ?, ?)",
            (aid, song_id, quality, estimate, now(), beats),
        )
    return aid


def analysis_dict(db: Database, row: sqlite3.Row) -> dict[str, Any]:
    position = None
    if row["state"] == "queued":
        position = db.one(
            "SELECT COUNT(*) AS n FROM analyses WHERE state = 'queued' AND "
            "(created_at < ? OR (created_at = ? AND rowid < (SELECT rowid FROM analyses "
            "WHERE id = ?)))",
            (row["created_at"], row["created_at"], row["id"]),
        )["n"]
    stage = row["stage"]
    return {
        "id": row["id"],
        "song_id": row["song_id"],
        "quality": row["quality"],
        "state": row["state"],
        "stage": stage,
        "stage_text": STAGE_TEXT.get(Stage(stage)) if stage else None,
        "progress": row["progress"],
        "error": row["error"],
        "estimate_s": row["estimate_s"],
        "seconds": row["seconds"],
        "made_with": json.loads(row["made_with"]) if row["made_with"] else None,
        "queue_position": position,
        "created_at": row["created_at"],
        "started_at": row["started_at"],
        "finished_at": row["finished_at"],
    }


def get_analysis_row(db: Database, analysis_id: str, *, owner: str | None) -> sqlite3.Row:
    row = db.one("SELECT * FROM analyses WHERE id = ?", (analysis_id,))
    if row is None:
        raise NotFound("No analysis with this id.")
    if owner is not None:
        try:
            get_song_row(db, row["song_id"], owner=owner)
        except NotFound:
            raise NotFound("No analysis with this id.") from None
    return row


def song_analyses(db: Database, song_id: str) -> list[dict[str, Any]]:
    rows = db.query(
        "SELECT * FROM analyses WHERE song_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 50",
        (song_id,),
    )
    return [analysis_dict(db, r) for r in rows]


# ---------------------------------------------------------------------------------------------
# Chords and edits


@dataclass
class ChordsView:
    detected: ChordSheet | None
    edited: ChordSheet | None
    version: int
    analysis_id: str | None
    edited_analysis_id: str | None
    checked: bool = False  # the user checked every chord of the edited sheet


def get_chords(db: Database, song_id: str, *, owner: str | None) -> ChordsView:
    get_song_row(db, song_id, owner=owner)
    done = _latest_done_sheet(db, song_id)
    edit = db.one("SELECT * FROM edits WHERE song_id = ?", (song_id,))
    detected = parse_sheet(done[1]) if done else None
    edited = parse_sheet(edit["sheet"]) if edit and edit["sheet"] else None
    if edited and detected and detected.tuning_hz is not None:
        # The tuning belongs to the recording: an edit has the one found last.
        edited = edited.model_copy(update={"tuning_hz": detected.tuning_hz})
    return ChordsView(
        detected=detected,
        edited=edited,
        version=edit["version"] if edit else 0,
        analysis_id=done[0] if done else None,
        edited_analysis_id=edit["analysis_id"] if edit and edit["sheet"] else None,
        checked=bool(edit["checked"]) if edit and edit["sheet"] else False,
    )


def save_edit(db: Database, song_id: str, sheet: ChordSheet | None, if_match: int, *,
              owner: str | None) -> int:  # fmt: skip
    """Save (or with sheet=None, drop) the edited sheet if the version still matches."""
    get_song_row(db, song_id, owner=owner)
    done = _latest_done_sheet(db, song_id)
    with db.transaction() as c:
        row = c.execute("SELECT version FROM edits WHERE song_id = ?", (song_id,)).fetchone()
        current = row["version"] if row else 0
        if current != if_match:
            raise Conflict("These chords were changed somewhere else. Reload to see the changes.")
        version = current + 1
        c.execute(
            "INSERT INTO edits (song_id, sheet, analysis_id, version, updated_at) "
            "VALUES (?, ?, ?, ?, ?) ON CONFLICT (song_id) DO UPDATE SET sheet = excluded.sheet, "
            "analysis_id = excluded.analysis_id, version = excluded.version, "
            "updated_at = excluded.updated_at, "
            "checked = CASE WHEN excluded.sheet IS NULL THEN 0 ELSE edits.checked END",
            (song_id, dump_sheet(sheet) if sheet else None, done[0] if done else None, version,
             now()),
        )  # fmt: skip
    return version


def set_checked(db: Database, song_id: str, checked: bool, if_match: int, *,
                owner: str | None) -> int:  # fmt: skip
    """Mark (or unmark) the song's chords as checked all the way through, if the version still
    matches. Checking chords that were never edited keeps a copy of the detected ones as the
    edit, so finding the chords again later doesn't change what was checked."""
    get_song_row(db, song_id, owner=owner)
    done = _latest_done_sheet(db, song_id)
    with db.transaction() as c:
        row = c.execute("SELECT version, sheet FROM edits WHERE song_id = ?", (song_id,)).fetchone()
        current = row["version"] if row else 0
        if current != if_match:
            raise Conflict("These chords were changed somewhere else. Reload to see the changes.")
        has_edit = bool(row and row["sheet"])
        if not has_edit and not checked:
            return current
        if not has_edit and not done:
            raise Conflict("Find the chords before marking them as checked.")
        version = current + 1
        if has_edit:
            c.execute("UPDATE edits SET checked = ?, version = ?, updated_at = ? WHERE song_id = ?",
                      (int(checked), version, now(), song_id))
        else:
            c.execute(
                "INSERT INTO edits (song_id, sheet, analysis_id, version, updated_at, checked) "
                "VALUES (?, ?, ?, ?, ?, 1) ON CONFLICT (song_id) DO UPDATE SET "
                "sheet = excluded.sheet, analysis_id = excluded.analysis_id, "
                "version = excluded.version, updated_at = excluded.updated_at, checked = 1",
                (song_id, done[1], done[0], version, now()),
            )
    return version


def current_sheet(db: Database, song_id: str, *, owner: str | None) -> ChordSheet | None:
    v = get_chords(db, song_id, owner=owner)
    return v.edited or v.detected
