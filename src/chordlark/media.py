"""Uploaded media: probe, store for playback, decode for analysis (plan §7.6).

Uploads are untrusted. Every ffmpeg/ffprobe run has a timeout, a memory and CPU limit, capped
threads, a file-only protocol whitelist, and a cap on how many run at once.
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import threading
from dataclasses import dataclass
from pathlib import Path

import numpy as np

FFMPEG = os.environ.get("FFMPEG_BIN", "ffmpeg")
FFPROBE = os.environ.get("FFPROBE_BIN", "ffprobe")
MEMORY_LIMIT_BYTES = 4 * 1024**3
FFMPEG_THREADS = "2"
PROTOCOLS = "file,pipe"

# Container names as ffprobe reports them (format_name is a comma list of aliases).
ALLOWED_FORMATS = {"mp3", "mov", "mp4", "m4a", "3gp", "wav", "flac", "ogg", "matroska", "webm"}
ALLOWED_AUDIO_CODECS = {"mp3", "aac", "alac", "flac", "vorbis", "opus"}
BROWSER_VIDEO_CODECS = {"h264", "vp8", "vp9", "av1"}

_sem_lock = threading.Lock()
_semaphore: threading.BoundedSemaphore | None = None


class MediaError(Exception):
    """A plain message for the user, e.g. 'This file is not a song or a video.'"""

    def __init__(self, message: str, status: int = 422):
        super().__init__(message)
        self.status = status


def set_max_jobs(n: int) -> None:
    global _semaphore
    with _sem_lock:
        _semaphore = threading.BoundedSemaphore(max(1, n))


def _sem() -> threading.BoundedSemaphore:
    global _semaphore
    with _sem_lock:
        if _semaphore is None:
            _semaphore = threading.BoundedSemaphore(2)
        return _semaphore


def _limited(cmd: list[str], timeout: float) -> list[str]:
    """Wrap a command so the kernel limits its memory and CPU time before it runs."""
    prlimit = shutil.which("prlimit")
    if not prlimit:
        return cmd
    cpu = max(int(timeout) + 5, 10)
    return [prlimit, f"--as={MEMORY_LIMIT_BYTES}", f"--cpu={cpu}", "--", *cmd]


def run_tool(
    cmd: list[str], timeout: float, stdout_limit: int | None = None, *, stderr: bool = False
) -> bytes:
    """Run ffmpeg/ffprobe with limits. Returns stdout (or stderr, where ffmpeg reports what a
    filter measured). Raises MediaError on failure."""
    with _sem():
        try:
            proc = subprocess.run(
                _limited(cmd, timeout),
                stdin=subprocess.DEVNULL,
                capture_output=True,
                timeout=timeout,
                check=False,
            )
        except subprocess.TimeoutExpired as e:
            raise MediaError("Reading the file took too long.") from e
        except FileNotFoundError as e:
            raise MediaError("ffmpeg is not installed on the server.", 500) from e
    if proc.returncode != 0:
        raise MediaError("This file could not be read as a song or a video.")
    out = proc.stderr if stderr else proc.stdout
    if stdout_limit is not None and len(out) > stdout_limit:
        raise MediaError("This file is too large to read.")
    return out


@dataclass(frozen=True)
class ProbeResult:
    format_names: tuple[str, ...]
    duration_s: float
    audio_codec: str
    video_codec: str | None  # None when there is no real video (cover art does not count)
    size: int

    @property
    def kind(self) -> str:
        return "video" if self.video_codec else "audio"

    @property
    def browser_playable_video(self) -> bool:
        return self.video_codec in BROWSER_VIDEO_CODECS


def probe(path: Path, timeout: float = 30, max_seconds: float | None = None) -> ProbeResult:
    out = run_tool(
        [
            FFPROBE, "-v", "error", "-protocol_whitelist", PROTOCOLS,
            "-show_format", "-show_streams", "-of", "json", str(path),
        ],
        timeout,
        stdout_limit=4 * 1024 * 1024,
    )  # fmt: skip
    try:
        info = json.loads(out)
    except ValueError as e:
        raise MediaError("This file could not be read as a song or a video.") from e
    fmt = info.get("format") or {}
    names = tuple(n.strip() for n in str(fmt.get("format_name", "")).split(",") if n.strip())
    if not names or not set(names) & ALLOWED_FORMATS:
        raise MediaError(
            "This kind of file is not supported. Use mp3, m4a, mp4, mov, wav, flac, ogg, opus "
            "or webm."
        )
    streams = info.get("streams") or []
    audio = [s for s in streams if s.get("codec_type") == "audio"]
    video = [
        s
        for s in streams
        if s.get("codec_type") == "video"
        and not (s.get("disposition") or {}).get("attached_pic")
        and s.get("codec_name") not in ("mjpeg", "png", "bmp", "gif")
    ]
    if not audio:
        raise MediaError("This file has no sound.")
    acodec = str(audio[0].get("codec_name", ""))
    if acodec not in ALLOWED_AUDIO_CODECS and not acodec.startswith("pcm_"):
        raise MediaError("The sound in this file is in a format that is not supported.")
    try:
        duration = float(fmt.get("duration") or audio[0].get("duration") or 0)
    except ValueError:
        duration = 0.0
    if not duration or duration != duration or duration <= 0.5:
        raise MediaError("This file is too short or its length cannot be read.")
    if max_seconds is not None and duration > max_seconds:
        minutes = int(max_seconds // 60)
        raise MediaError(f"This song is too long. The limit is {minutes} minutes.")
    return ProbeResult(
        format_names=names,
        duration_s=round(duration, 3),
        audio_codec=acodec,
        video_codec=str(video[0].get("codec_name")) if video else None,
        size=path.stat().st_size,
    )


_STRIP = ["-map_metadata", "-1", "-map_chapters", "-1", "-fflags", "+bitexact"]


def _ffmpeg(args: list[str], timeout: float) -> None:
    run_tool(
        [
            FFMPEG, "-nostdin", "-hide_banner", "-loglevel", "error", "-y",
            "-protocol_whitelist", PROTOCOLS, "-threads", FFMPEG_THREADS, *args,
        ],
        timeout,
    )  # fmt: skip


@dataclass(frozen=True)
class StoredMedia:
    kind: str  # "audio" or "video"
    audio_path: Path  # AAC .m4a, always present
    media_path: Path  # what the player plays: the video if kept, else the audio
    video_dropped: bool  # a video whose picture was not kept


def store(
    src: Path, dest_dir: Path, info: ProbeResult, keep_video: bool, timeout: float
) -> StoredMedia:
    """Transcode the sound to AAC .m4a, and remux a browser-playable video, metadata stripped."""
    dest_dir.mkdir(parents=True, exist_ok=True)
    audio = dest_dir / "audio.m4a"
    _ffmpeg(
        ["-i", str(src), "-map", "0:a:0", "-vn", "-sn", "-dn", *_STRIP,
         "-flags:a", "+bitexact", "-c:a", "aac", "-b:a", "256k", "-ac", "2",
         "-movflags", "+faststart", str(audio)],
        timeout,
    )  # fmt: skip
    if info.video_codec is None:
        return StoredMedia("audio", audio, audio, False)
    if not keep_video or not info.browser_playable_video:
        return StoredMedia("video", audio, audio, True)
    if info.video_codec in ("vp8", "vp9"):
        video = dest_dir / "video.webm"
        acodec = ["-c:a", "libopus", "-b:a", "160k"]
        extra: list[str] = []
    else:
        video = dest_dir / "video.mp4"
        acodec = ["-c:a", "aac", "-b:a", "192k"]
        extra = ["-movflags", "+faststart"]
    try:
        _ffmpeg(
            ["-i", str(src), "-map", "0:v:0", "-map", "0:a:0", "-sn", "-dn", *_STRIP,
             "-flags:a", "+bitexact", "-c:v", "copy", *acodec, *extra, str(video)],
            timeout,
        )  # fmt: skip
    except MediaError:
        video.unlink(missing_ok=True)
        return StoredMedia("video", audio, audio, True)
    return StoredMedia("video", audio, video, False)


def decode(
    path: Path, sr: int = 22050, timeout: float = 300, max_seconds: float = 3600
) -> np.ndarray:
    """Decode to mono float32 at ``sr`` Hz, through a pipe."""
    limit = int((max_seconds + 5) * sr * 4)
    out = run_tool(
        [
            FFMPEG, "-nostdin", "-hide_banner", "-loglevel", "error",
            "-protocol_whitelist", PROTOCOLS, "-threads", FFMPEG_THREADS,
            "-i", str(path), "-map", "0:a:0", "-vn", "-ac", "1", "-ar", str(sr),
            "-f", "f32le", "pipe:1",
        ],
        timeout,
        stdout_limit=limit,
    )  # fmt: skip
    y = np.frombuffer(out, dtype="<f4").astype(np.float32)
    if y.size == 0:
        raise MediaError("This file has no sound we can read.")
    return y
