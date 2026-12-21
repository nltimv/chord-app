"""How loud each song is (EBU R 128), so the player can play every song at about the same volume.

The player turns a song up or down towards one loudness. For that it needs the song's integrated
loudness, and its true peak so that a quiet song is never turned up so far that it distorts. Both
are measured once, with ffmpeg's ebur128 filter, on the sound kept for playback: in the
background, newest song first, for songs just added and for songs added before this existed.
"""

from __future__ import annotations

import logging
import re
import threading
from dataclasses import dataclass
from pathlib import Path

from . import media
from .db import Database

log = logging.getLogger("chordlark")

SILENCE_LUFS = -70.0  # EBU R 128's absolute gate: quieter than this counts as silence
PEAK_FLOOR_DB = -120.0  # what silence's peak (minus infinity) is stored as

_NUMBER = r"(-?(?:\d+(?:\.\d+)?|inf))"
_INTEGRATED = re.compile(rf"^\s*I:\s+{_NUMBER}\s+LUFS", re.MULTILINE)
_PEAK = re.compile(rf"^\s*Peak:\s+{_NUMBER}\s+dBFS", re.MULTILINE)


@dataclass(frozen=True)
class Loudness:
    lufs: float  # integrated loudness
    peak_db: float  # true peak, dBFS


def parse_summary(text: str) -> Loudness:
    """The loudness from the summary ffmpeg's ebur128 filter prints at the end."""
    at = text.rfind("Summary:")
    if at < 0:
        raise media.MediaError("The loudness of this song could not be measured.")
    summary = text[at:]
    i, p = _INTEGRATED.search(summary), _PEAK.search(summary)
    if not i or not p:
        raise media.MediaError("The loudness of this song could not be measured.")
    lufs, peak = float(i.group(1)), float(p.group(1))  # "-inf" parses as minus infinity
    return Loudness(
        lufs=round(max(lufs, SILENCE_LUFS), 2), peak_db=round(max(peak, PEAK_FLOOR_DB), 2)
    )


def measure(path: Path, timeout: float = 600) -> Loudness:
    """Integrated loudness and true peak of the sound in ``path`` (an untrusted file is fine: the
    same limits as every other ffmpeg run apply)."""
    err = media.run_tool(
        [
            media.FFMPEG, "-nostdin", "-hide_banner", "-nostats", "-loglevel", "info",
            "-protocol_whitelist", media.PROTOCOLS, "-threads", media.FFMPEG_THREADS,
            "-i", str(path), "-map", "0:a:0", "-vn", "-sn", "-dn",
            "-af", "ebur128=peak=true:framelog=quiet", "-f", "null", "-",
        ],
        timeout,
        stdout_limit=1024 * 1024,
        stderr=True,
    )  # fmt: skip
    return parse_summary(err.decode("utf-8", "replace"))


class LoudnessWorker:
    """Measures the songs that have no loudness yet, one at a time, newest first, in a thread.

    ``notify`` after adding a song measures it straight away; otherwise the worker looks again
    every ``poll_s`` seconds. A song that can't be measured is left alone until the next start.
    """

    def __init__(self, db: Database, media_dir: Path, timeout: float = 600, poll_s: float = 60):
        self.db = db
        self.media_dir = media_dir
        self.timeout = timeout
        self.poll_s = poll_s
        self._failed: set[str] = set()
        self._wake = threading.Event()
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None

    def start(self) -> None:
        if self._thread is None:
            self._thread = threading.Thread(target=self._loop, name="loudness", daemon=True)
            self._thread.start()

    def notify(self) -> None:
        self._wake.set()

    def stop(self) -> None:
        self._stop.set()
        self._wake.set()
        if self._thread is not None:
            self._thread.join(timeout=5)
            self._thread = None

    def run_once(self) -> bool:
        """Measure the newest song without a loudness. False when there is none left."""
        rows = self.db.query(
            "SELECT id, audio_path FROM songs WHERE loudness_lufs IS NULL "
            "ORDER BY created_at DESC, id DESC"
        )
        row = next((r for r in rows if r["id"] not in self._failed), None)
        if row is None:
            return False
        base = self.media_dir.resolve()
        path = (base / row["audio_path"]).resolve()
        try:
            if not path.is_relative_to(base) or not path.is_file():
                raise media.MediaError("The song's sound file is missing.")
            found = measure(path, self.timeout)
        except Exception as e:  # noqa: BLE001 - one song's trouble must not stop the others
            log.warning("Could not measure the loudness of song %s: %s", row["id"], e)
            self._failed.add(row["id"])
            return True
        self.db.execute(
            "UPDATE songs SET loudness_lufs = ?, peak_db = ? "
            "WHERE id = ? AND loudness_lufs IS NULL",
            (found.lufs, found.peak_db, row["id"]),
        )
        return True

    def _loop(self) -> None:
        while not self._stop.is_set():
            self._wake.clear()
            while not self._stop.is_set() and self.run_once():
                pass
            self._wake.wait(self.poll_s)
