import subprocess

import numpy as np
import pytest

from chordlark import media


@pytest.mark.parametrize("name", ["wav", "mp3", "flac", "ogg", "opus", "m4a"])
def test_audio_is_stored_as_m4a(media_files, tmp_path, name):
    info = media.probe(media_files[name])
    assert info.kind == "audio"
    assert 2.5 < info.duration_s < 3.5
    stored = media.store(media_files[name], tmp_path / "s", info, keep_video=True, timeout=60)
    assert stored.audio_path.name == "audio.m4a"
    assert stored.media_path == stored.audio_path
    out = media.probe(stored.audio_path)
    assert out.audio_codec == "aac"


@pytest.mark.parametrize("name, ext", [("mp4", ".mp4"), ("webm", ".webm")])
def test_playable_video_is_remuxed(media_files, tmp_path, name, ext):
    info = media.probe(media_files[name])
    assert info.kind == "video" and info.browser_playable_video
    stored = media.store(media_files[name], tmp_path / "s", info, keep_video=True, timeout=60)
    assert stored.media_path.suffix == ext
    assert not stored.video_dropped
    assert media.probe(stored.media_path).video_codec == info.video_codec
    assert stored.audio_path.is_file()


def test_unplayable_video_keeps_only_sound(media_files, tmp_path):
    info = media.probe(media_files["mov_mpeg4"])
    assert info.kind == "video" and not info.browser_playable_video
    stored = media.store(media_files["mov_mpeg4"], tmp_path / "s", info, keep_video=True,
                         timeout=60)
    assert stored.video_dropped
    assert stored.media_path == stored.audio_path


def test_keep_video_false(media_files, tmp_path):
    info = media.probe(media_files["mp4"])
    stored = media.store(media_files["mp4"], tmp_path / "s", info, keep_video=False, timeout=60)
    assert stored.video_dropped
    assert not list((tmp_path / "s").glob("video.*"))


@pytest.mark.parametrize("name", ["mp3", "m4a", "mp4"])
def test_metadata_is_stripped(media_files, tmp_path, name):
    info = media.probe(media_files[name])
    stored = media.store(media_files[name], tmp_path / "s", info, keep_video=True, timeout=60)
    for p in {stored.audio_path, stored.media_path}:
        out = subprocess.run(["ffprobe", "-v", "error", "-show_format", "-show_streams", str(p)],
                             capture_output=True, text=True, check=True).stdout
        assert "SECRET" not in out


def test_too_long(media_files):
    with pytest.raises(media.MediaError, match="too long"):
        media.probe(media_files["long"], max_seconds=60)


def test_not_media(media_files):
    with pytest.raises(media.MediaError):
        media.probe(media_files["text"])


def test_no_sound(media_files):
    with pytest.raises(media.MediaError, match="no sound"):
        media.probe(media_files["silent_video"])


def test_unsupported_container(tmp_path):
    from tests.conftest import SINE, ffmpeg

    p = ffmpeg(tmp_path / "tone.aiff", *SINE)
    with pytest.raises(media.MediaError, match="not supported"):
        media.probe(p)


def test_timeout(media_files, monkeypatch):
    # A "probe" that never finishes is killed after the timeout.
    monkeypatch.setattr(media, "FFPROBE", "sleep")
    with pytest.raises(media.MediaError, match="too long"):
        media.run_tool(["sleep", "5"], timeout=0.5)


def test_decode(media_files):
    y = media.decode(media_files["wav"], sr=22050)
    assert y.dtype == np.float32
    assert abs(len(y) / 22050 - 3.0) < 0.1
    assert 0.1 < np.abs(y).max() <= 1.0


def test_limits_wrapper_is_used():
    cmd = media._limited(["ffprobe", "x"], 30)
    assert cmd[0].endswith("prlimit") and "--as=4294967296" in cmd and cmd[-2:] == ["ffprobe", "x"]
