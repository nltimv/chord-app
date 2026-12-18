"""Experimental YouTube import. No network: yt-dlp is replaced by a fake download."""

import shutil
import time

import pytest

from chordlark import youtube


@pytest.mark.parametrize(
    "url",
    [
        "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
        "https://youtube.com/watch?v=dQw4w9WgXcQ&list=PL123&t=42",
        "https://m.youtube.com/watch?v=dQw4w9WgXcQ",
        "https://music.youtube.com/watch?v=dQw4w9WgXcQ",
        "https://youtu.be/dQw4w9WgXcQ?si=abc",
        "youtu.be/dQw4w9WgXcQ",
        "https://www.youtube.com/shorts/dQw4w9WgXcQ",
    ],
)
def test_video_id(url):
    assert youtube.video_id(url) == "dQw4w9WgXcQ"
    assert youtube.canonical_url("dQw4w9WgXcQ") == "https://www.youtube.com/watch?v=dQw4w9WgXcQ"


@pytest.mark.parametrize(
    "url",
    [
        "https://evil.example/watch?v=dQw4w9WgXcQ",
        "https://www.youtube.com.evil.example/watch?v=dQw4w9WgXcQ",
        "https://www.youtube.com/playlist?list=PL123",
        "https://www.youtube.com/watch?v=short",
        "https://www.youtube.com/watch?v=dQw4w9WgXcQ/../x",
        "file:///etc/passwd",
        "ftp://youtu.be/dQw4w9WgXcQ",
        "https://youtu.be/--option-here",
        "https://www.youtube.com/watch?v=" + "a" * 600,
    ],
)
def test_rejected_urls(url):
    with pytest.raises(youtube.ImportError_):
        youtube.video_id(url)


def test_import_flow(make_client, media_files, monkeypatch):
    def fake_download(vid, dest_dir, settings, keep_video, on_progress):
        assert vid == "dQw4w9WgXcQ"
        on_progress(0.5)
        f = dest_dir / "download.m4a"
        shutil.copy(media_files["m4a"], f)
        return {"title": "A\x07 Song\nTitle", "duration": 3, "_file": str(f)}

    monkeypatch.setattr(youtube, "download", fake_download)
    c = make_client(youtube_import=True)
    assert c.get("/api/session").json()["config"]["youtube_import"] is True
    r = c.post("/api/imports", json={"url": "https://www.youtube.com/watch?v=dQw4w9WgXcQ"})
    assert r.status_code == 202, r.text
    iid = r.json()["id"]
    for _ in range(100):
        imp = c.get(f"/api/imports/{iid}").json()
        if imp["state"] in ("done", "failed"):
            break
        time.sleep(0.05)
    assert imp["state"] == "done", imp
    song = c.get(f"/api/songs/{imp['song_id']}").json()
    assert song["title"] == "A Song Title"
    assert song["source"] == "youtube"
    assert song["source_url"] == "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
    # The chords are found without being asked.
    assert [a["quality"] for a in song["analyses"]] == ["standard"]


def test_import_failure_message(make_client, monkeypatch):
    def failing(*a, **k):
        raise youtube.ImportError_("This video is not available.")

    monkeypatch.setattr(youtube, "download", failing)
    c = make_client(youtube_import=True)
    iid = c.post("/api/imports", json={"url": "https://youtu.be/dQw4w9WgXcQ"}).json()["id"]
    for _ in range(100):
        imp = c.get(f"/api/imports/{iid}").json()
        if imp["state"] == "failed":
            break
        time.sleep(0.05)
    assert imp["error"] == "This video is not available."


def test_bad_url_is_422(make_client):
    c = make_client(youtube_import=True)
    r = c.post("/api/imports", json={"url": "https://vimeo.com/123"})
    assert r.status_code == 422 and "Only YouTube" in r.json()["detail"]
