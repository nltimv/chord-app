import os
import subprocess
from pathlib import Path

import pytest

os.environ.setdefault("MOCK_DELAY_S", "0.02")

PASSWORD = "correct horse battery"


def ffmpeg(out: Path, *args: str) -> Path:
    subprocess.run(
        ["ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error", "-y", *args, str(out)],
        check=True,
    )
    return out


SINE = ["-f", "lavfi", "-i", "sine=frequency=440:duration=3:sample_rate=44100"]
VIDEO = ["-f", "lavfi", "-i", "testsrc=size=64x64:rate=10:duration=3"]


@pytest.fixture(scope="session")
def media_files(tmp_path_factory) -> dict[str, Path]:
    d = tmp_path_factory.mktemp("media")
    meta = ["-metadata", "title=SECRET-TITLE", "-metadata", "artist=SECRET-ARTIST"]
    files = {
        "wav": ffmpeg(d / "tone.wav", *SINE),
        "mp3": ffmpeg(d / "tone.mp3", *SINE, *meta, "-c:a", "libmp3lame"),
        "flac": ffmpeg(d / "tone.flac", *SINE),
        "ogg": ffmpeg(d / "tone.ogg", *SINE, "-c:a", "libvorbis"),
        "opus": ffmpeg(d / "tone.opus", *SINE, "-c:a", "libopus"),
        "m4a": ffmpeg(d / "tone.m4a", *SINE, *meta, "-c:a", "aac"),
        "mp4": ffmpeg(d / "clip.mp4", *VIDEO, *SINE, "-shortest", *meta, "-c:v", "libx264",
                      "-pix_fmt", "yuv420p", "-c:a", "aac"),
        "webm": ffmpeg(d / "clip.webm", *VIDEO, *SINE, "-shortest", "-c:v", "libvpx-vp9",
                       "-c:a", "libopus"),
        # A video codec browsers can't play: only the sound is kept.
        "mov_mpeg4": ffmpeg(d / "clip.mov", *VIDEO, *SINE, "-shortest", "-c:v", "mpeg4",
                            "-c:a", "aac"),
        # Tuned to A = 432 Hz instead of 440.
        "flat": ffmpeg(d / "flat.wav", "-f", "lavfi", "-i",
                       "sine=frequency=432:duration=3:sample_rate=44100"),
        "long": ffmpeg(d / "long.wav", "-f", "lavfi", "-i",
                       "sine=frequency=220:duration=75:sample_rate=8000"),
        "silent_video": ffmpeg(d / "noaudio.mp4", *VIDEO, "-c:v", "libx264", "-pix_fmt",
                               "yuv420p"),
    }
    text = d / "notes.mp3"
    text.write_text("this is not a song\n" * 100)
    files["text"] = text
    return files


@pytest.fixture
def settings(tmp_path):
    from chordlark.config import Settings

    return Settings(
        data_dir=tmp_path / "data",
        analyzer="mock",
        auth="password",
        app_password=PASSWORD,
        max_upload_mb=5,
        max_song_minutes=1,
        analysis_threads=1,
        analysis_timeout_s=60,
    )


@pytest.fixture
def make_client(settings):
    from fastapi.testclient import TestClient

    from chordlark.api.app import create_app

    clients = []

    def make(login: bool = True, **over):
        for k, v in over.items():
            setattr(settings, k, v)
        app = create_app(settings, host="127.0.0.1")
        c = TestClient(app)
        c.__enter__()
        clients.append(c)
        if login:
            do_login(c)
        return c

    yield make
    for c in clients:
        c.__exit__(None, None, None)


@pytest.fixture
def client(make_client):
    return make_client()


def do_login(c, password: str = PASSWORD):
    csrf = c.get("/api/session").json()["csrf_token"]
    r = c.post("/api/login", json={"password": password}, headers={"x-csrf-token": csrf})
    if r.status_code == 200:
        c.headers["x-csrf-token"] = c.get("/api/session").json()["csrf_token"]
    return r


def upload(c, path: Path, name: str | None = None):
    with open(path, "rb") as f:
        files = {"file": (name or path.name, f, "application/octet-stream")}
        return c.post("/api/songs", files=files)
