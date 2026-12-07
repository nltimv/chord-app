"""Adding songs to the library: probe and store an untrusted media file, then record it."""

from __future__ import annotations

import shutil
import unicodedata
from pathlib import Path

from . import media, models
from .config import Settings
from .db import Database

MAX_TITLE = 200


def clean_title(text: str | None, fallback: str = "Untitled song") -> str:
    """A display title: control characters removed, spaces collapsed, at most 200 characters."""
    if not text:
        return fallback
    text = unicodedata.normalize("NFC", text)
    text = "".join(
        (" " if ch.isspace() else "") if unicodedata.category(ch)[0] == "C" else ch for ch in text
    )
    text = " ".join(text.split())
    return text[:MAX_TITLE] or fallback


def title_from_filename(name: str | None) -> str:
    """'My_Song (live).mp3' → 'My Song (live)'. The file name is only ever used as a title."""
    if not name:
        return "Untitled song"
    stem = name.replace("\\", "/").rsplit("/", 1)[-1]
    if "." in stem and 1 <= len(stem.rsplit(".", 1)[1]) <= 5:
        stem = stem.rsplit(".", 1)[0]
    return clean_title(stem.replace("_", " "))


def ingest(
    settings: Settings,
    db: Database,
    src: Path,
    *,
    title: str,
    original_filename: str | None,
    owner_id: str,
    source: str = "upload",
    source_url: str | None = None,
    keep_video: bool | None = None,
) -> str:
    """Probe ``src``, store playable copies under media/<id>/, and add the song. Returns its id.

    ``src`` is left for the caller to delete.
    """
    info = media.probe(src, timeout=60, max_seconds=settings.max_song_minutes * 60)
    song_id = models.new_id()
    song_dir = settings.media_dir / song_id
    try:
        stored = media.store(
            src,
            song_dir,
            info,
            keep_video=settings.keep_video if keep_video is None else keep_video,
            timeout=settings.ffmpeg_timeout_s,
        )
        # Re-probe what we wrote: its duration is what the player and the analysis see.
        duration = media.probe(stored.audio_path, timeout=60).duration_s
        size = sum(p.stat().st_size for p in song_dir.iterdir() if p.is_file())
        models.create_song(
            db,
            song_id=song_id,
            title=title,
            original_filename=(original_filename or "")[:255] or None,
            kind=stored.kind,
            media_path=f"{song_id}/{stored.media_path.name}",
            audio_path=f"{song_id}/{stored.audio_path.name}",
            duration_s=duration,
            size=size,
            video_dropped=stored.video_dropped,
            source=source,
            source_url=source_url,
            owner_id=owner_id,
        )
    except BaseException:
        shutil.rmtree(song_dir, ignore_errors=True)
        raise
    return song_id


def delete_files(settings: Settings, song_id: str) -> None:
    d = (settings.media_dir / song_id).resolve()
    if d.parent == settings.media_dir.resolve() and d.is_dir():
        shutil.rmtree(d, ignore_errors=True)
