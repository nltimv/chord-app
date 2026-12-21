import time

import pytest

from chordlark import __version__, loudness, media
from tests.conftest import PASSWORD, do_login, ffmpeg, upload

SUMMARY = """
[Parsed_ebur128_0 @ 0x55] Summary:

  Integrated loudness:
    I:         -14.2 LUFS
    Threshold: -24.4 LUFS

  Loudness range:
    LRA:         6.3 LU
    Threshold: -34.5 LUFS
    LRA low:   -19.1 LUFS
    LRA high:  -12.8 LUFS

  True peak:
    Peak:        0.5 dBFS
"""


def test_reads_ffmpegs_summary():
    assert loudness.parse_summary("frame lines\n" + SUMMARY) == loudness.Loudness(-14.2, 0.5)
    # Silence: the loudness is at the gate and the peak is minus infinity.
    quiet = SUMMARY.replace("-14.2 LUFS", "-70.0 LUFS").replace("0.5 dBFS", "-inf dBFS")
    assert loudness.parse_summary(quiet) == loudness.Loudness(-70.0, -120.0)
    with pytest.raises(media.MediaError):
        loudness.parse_summary("no summary here")


@pytest.mark.parametrize("amplitude,expected", [(0.1, -20.0), (0.5, -6.0)])
def test_measures_a_tone(tmp_path, amplitude, expected):
    # A 1 kHz sine in both channels: its loudness in LUFS is its peak in dBFS (EBU R 128).
    tone = ffmpeg(tmp_path / "tone.wav", "-f", "lavfi", "-i",
                  f"aevalsrc={amplitude}*sin(2*PI*1000*t)|{amplitude}*sin(2*PI*1000*t)"
                  ":s=48000:d=5")  # fmt: skip
    found = loudness.measure(tone)
    assert found.lufs == pytest.approx(expected, abs=0.3)
    assert found.peak_db == pytest.approx(expected, abs=0.3)


def test_the_worker_measures_songs_newest_first(client, media_files, settings):
    # Uploaded songs are measured in the background; the song says how loud it is.
    song = upload(client, media_files["wav"]).json()
    deadline = time.monotonic() + 20
    while client.get(f"/api/songs/{song['id']}").json()["loudness_lufs"] is None:
        assert time.monotonic() < deadline, "the uploaded song was never measured"
        time.sleep(0.1)
    detail = client.get(f"/api/songs/{song['id']}").json()
    # ffmpeg's sine is at 1/8 of full scale (-18 dBFS), made stereo at -3 dB per channel.
    assert detail["loudness_lufs"] == pytest.approx(-21.5, abs=1)
    assert detail["peak_db"] == pytest.approx(-21, abs=1)


def test_the_worker_skips_a_song_it_cannot_measure(make_client, media_files, settings):
    c = make_client()
    app_db = c.app.state.db
    worker = c.app.state.loudness
    worker.stop()  # measured by hand below
    a = upload(c, media_files["wav"]).json()["id"]
    b = upload(c, media_files["mp3"]).json()["id"]
    app_db.execute("UPDATE songs SET loudness_lufs = NULL, peak_db = NULL")
    (settings.media_dir / b / "audio.m4a").unlink()  # the newer song's file is gone
    assert worker.run_once()  # b: fails, and is left alone
    assert worker.run_once()  # a
    assert not worker.run_once()
    rows = {r["id"]: r for r in app_db.query("SELECT id, loudness_lufs FROM songs")}
    assert rows[a]["loudness_lufs"] is not None
    assert rows[b]["loudness_lufs"] is None


def test_the_version_is_shown_to_people_signed_in(make_client):
    c = make_client(login=False)
    assert c.get("/api/session").json()["config"] is None
    assert do_login(c, PASSWORD).status_code == 200
    assert c.get("/api/session").json()["config"]["version"] == __version__
