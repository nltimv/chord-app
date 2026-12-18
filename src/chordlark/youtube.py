"""Experimental: import a song from YouTube with yt-dlp.

Off unless EXPERIMENTAL_YOUTUBE_IMPORT=true. It makes the server contact YouTube, YouTube's terms
may not allow downloading, and yt-dlp breaks when YouTube changes. Only single public videos are
accepted: the URL is reduced to its video id and rebuilt, so no other site or playlist can be
reached through it. The downloaded file then goes through the same checks as an upload.
"""

from __future__ import annotations

import json
import logging
import re
import shutil
import subprocess
import sys
import tempfile
import threading
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from . import library, media, models
from .config import Settings
from .db import Database, now

log = logging.getLogger("chordlark.youtube")

_ID_RE = re.compile(r"^[A-Za-z0-9_-]{11}$")
_HOSTS = {"youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com"}
_PROGRESS_RE = re.compile(r"^progress:\s*([0-9.]+)%")
DOWNLOAD_TIMEOUT_S = 900


class ImportError_(Exception):
    """A plain message for the user."""


def video_id(url: str) -> str:
    """The 11-character video id of a YouTube video URL, or raise ImportError_."""
    url = url.strip()
    if len(url) > 500:
        raise ImportError_("That link is too long.")
    if "://" not in url:
        url = "https://" + url
    parts = urlsplit(url)
    host = (parts.hostname or "").lower()
    if parts.scheme not in ("http", "https"):
        raise ImportError_("Paste a YouTube link (https://…).")
    vid = None
    if host == "youtu.be":
        vid = parts.path.lstrip("/").split("/")[0]
    elif host in _HOSTS:
        if parts.path == "/watch":
            vid = (parse_qs(parts.query).get("v") or [None])[0]
        else:
            m = re.match(r"^/(shorts|live|embed)/([^/?#]+)", parts.path)
            vid = m.group(2) if m else None
    else:
        raise ImportError_("Only YouTube links are supported.")
    if not vid or not _ID_RE.match(vid):
        raise ImportError_("That doesn't look like a link to a single YouTube video.")
    return vid


def canonical_url(vid: str) -> str:
    return f"https://www.youtube.com/watch?v={vid}"


def yt_dlp_available() -> bool:
    try:
        import yt_dlp  # noqa: F401
    except ImportError:
        return False
    return True


def _js_runtime() -> list[str]:
    """yt-dlp needs a JavaScript runtime for YouTube; use whichever is installed."""
    for name in ("deno", "node", "bun"):
        if shutil.which(name):
            return ["--js-runtimes", name]
    return []


def download(vid: str, dest_dir: Path, settings: Settings, keep_video: bool, on_progress) -> dict:
    """Download one video's sound (or video) into dest_dir. Returns yt-dlp's info dict."""
    max_s = settings.max_song_minutes * 60
    if keep_video:
        fmt = ("bv*[height<=720][vcodec^=avc1]+ba[ext=m4a]/b[ext=mp4][height<=720]/"
               "bv*[height<=720]+ba/b[height<=720]")  # fmt: skip
    else:
        fmt = "ba[ext=m4a]/ba/b"
    cmd = [
        sys.executable, "-m", "yt_dlp",
        "--ignore-config", "--no-playlist", "--no-cache-dir", "--no-mtime", "--no-part",
        "--restrict-filenames", "--newline", "--no-warnings", "--quiet", "--progress",
        "--progress-template", "download:progress: %(progress._percent_str)s",
        "--max-filesize", f"{settings.max_upload_mb}M",
        "--match-filter", f"duration <= {max_s} & !is_live",
        "--socket-timeout", "30",
        "-f", fmt,
        "-o", str(dest_dir / "download.%(ext)s"),
        "--print-to-file", "%()j", str(dest_dir / "info.json"),
        *_js_runtime(),
        "--", vid,
    ]  # fmt: skip
    proc = subprocess.Popen(
        cmd, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True
    )
    timer = threading.Timer(DOWNLOAD_TIMEOUT_S, proc.kill)
    timer.start()
    try:
        assert proc.stdout is not None
        for line in proc.stdout:
            m = _PROGRESS_RE.match(line.strip())
            if m:
                on_progress(min(float(m.group(1)) / 100, 1.0))
        stderr = proc.stderr.read() if proc.stderr else ""
        proc.wait()
    finally:
        timer.cancel()
    files = [p for p in dest_dir.iterdir() if p.name.startswith("download.")]
    info_path = dest_dir / "info.json"
    info = {}
    if info_path.is_file():
        try:
            info = json.loads(info_path.read_text().splitlines()[0])
        except (ValueError, IndexError):
            info = {}
    if proc.returncode != 0 or not files:
        log.warning("yt-dlp failed for %s: %s", vid, stderr[-2000:])
        low = stderr.lower()
        if "does not pass filter" in low or (info and info.get("duration", 0) > max_s):
            raise ImportError_(
                f"This video is too long or is a live stream. The limit is "
                f"{settings.max_song_minutes} minutes."
            )
        if "larger than max-filesize" in low or "file is larger" in low:
            raise ImportError_(f"This video is too big. The limit is {settings.max_upload_mb} MB.")
        if "private video" in low or "sign in" in low or "age" in low and "restricted" in low:
            raise ImportError_("This video is private, age-restricted or needs a login.")
        if "video unavailable" in low:
            raise ImportError_("This video is not available.")
        raise ImportError_(
            "The download from YouTube failed. YouTube import is experimental and breaks when "
            "YouTube changes; updating the app may help."
        )
    info["_file"] = str(files[0])
    return info


class Importer:
    def __init__(self, settings: Settings, db: Database,
                 on_song: Callable[[str, str], object] | None = None):
        self.settings = settings
        self.db = db
        self.on_song = on_song  # called with (song id, owner id) once a song is in the library
        self._pool = ThreadPoolExecutor(max_workers=1, thread_name_prefix="youtube-import")

    @property
    def enabled(self) -> bool:
        return self.settings.youtube_import and yt_dlp_available()

    def start(self, url: str, keep_video: bool, owner_id: str) -> str:
        vid = video_id(url)
        iid = models.new_id()
        self.db.execute(
            "INSERT INTO imports (id, url, state, progress, keep_video, created_at, owner_id) "
            "VALUES (?, ?, 'queued', 0, ?, ?, ?)",
            (iid, canonical_url(vid), int(keep_video), now(), owner_id),
        )
        self._pool.submit(self._run, iid, vid, keep_video, owner_id)
        return iid

    def recover(self) -> None:
        self.db.execute(
            "UPDATE imports SET state = 'failed', error = ?, finished_at = ? "
            "WHERE state IN ('queued', 'running')",
            ("The import was interrupted by a restart. Try again.", now()),
        )

    def _set(self, iid: str, **fields) -> None:
        sets = ", ".join(f"{k} = ?" for k in fields)
        self.db.execute(f"UPDATE imports SET {sets} WHERE id = ?", (*fields.values(), iid))

    def _run(self, iid: str, vid: str, keep_video: bool, owner_id: str) -> None:
        tmp = Path(tempfile.mkdtemp(dir=self.settings.data_dir / "tmp", prefix="yt-"))
        try:
            self._set(iid, state="running", progress=0.0)
            info = download(vid, tmp, self.settings, keep_video,
                            lambda p: self._set(iid, progress=round(p * 0.9, 3)))
            title = library.clean_title(str(info.get("title") or ""), fallback=f"YouTube {vid}")
            song_id = library.ingest(
                self.settings, self.db, Path(info["_file"]), title=title,
                original_filename=None, source="youtube", source_url=canonical_url(vid),
                keep_video=keep_video and self.settings.keep_video, owner_id=owner_id,
            )  # fmt: skip
            self._set(iid, state="done", progress=1.0, song_id=song_id, finished_at=now())
            if self.on_song:
                try:
                    self.on_song(song_id, owner_id)
                except Exception:  # the import itself worked; the chords can be found by hand
                    log.exception("Could not queue an analysis for imported song %s", song_id)
        except ImportError_ as e:
            self._set(iid, state="failed", error=str(e), finished_at=now())
        except media.MediaError as e:
            self._set(iid, state="failed", error=str(e), finished_at=now())
        except Exception:
            log.exception("YouTube import %s failed", iid)
            self._set(iid, state="failed", error="The import failed.", finished_at=now())
        finally:
            shutil.rmtree(tmp, ignore_errors=True)

    def get(self, iid: str, *, owner: str | None) -> dict:
        row = self.db.one("SELECT * FROM imports WHERE id = ?", (iid,))
        if row is None or (owner is not None and row["owner_id"] != owner):
            raise models.NotFound("No import with this id.")
        return {k: row[k] for k in ("id", "url", "state", "progress", "error", "song_id",
                                    "created_at", "finished_at")}  # fmt: skip

    def shutdown(self) -> None:
        self._pool.shutdown(wait=False, cancel_futures=True)
