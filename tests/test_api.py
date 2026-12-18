"""API integration with ANALYZER=mock and a temp DATA_DIR (plan §10)."""

import json
import time

from chordlark.sheet import parse_sheet
from tests.conftest import upload


def wait_done(c, aid, timeout=30):
    t0 = time.time()
    while time.time() - t0 < timeout:
        a = c.get(f"/api/analyses/{aid}").json()
        if a["state"] in ("done", "failed", "cancelled"):
            return a
        time.sleep(0.1)
    raise AssertionError("analysis did not finish")


def analysed_song(c, media_files):
    song = upload(c, media_files["wav"], "My_Song.wav").json()
    a = c.post(f"/api/songs/{song['id']}/analyses", json={}).json()
    assert wait_done(c, a["id"])["state"] == "done"
    return song


def test_upload_analyse_sse_chords(client, media_files):
    r = upload(client, media_files["mp3"], "Some_Artist - Some Song.mp3")
    assert r.status_code == 201, r.text
    song = r.json()
    assert song["title"] == "Some Artist - Some Song"
    assert song["kind"] == "audio" and 2.5 < song["duration_s"] < 3.5
    assert song["has_chords"] is False

    r = client.post(f"/api/songs/{song['id']}/analyses", json={"quality": "standard"})
    assert r.status_code == 202
    a = r.json()
    assert a["state"] in ("queued", "running") and a["estimate_s"] > 0

    events = []
    with client.stream("GET", f"/api/analyses/{a['id']}/events") as s:
        assert s.headers["content-type"].startswith("text/event-stream")
        for line in s.iter_lines():
            if line.startswith("event: "):
                events.append(line[7:])
                if events[-1] in ("done", "failed", "cancelled"):
                    break
    assert events[-1] == "done"
    assert wait_done(client, a["id"])["state"] == "done"

    hist = client.get(f"/api/analyses/{a['id']}/sheet")
    assert hist.status_code == 200 and hist.json()["chords"]
    detail = client.get(f"/api/songs/{song['id']}").json()
    assert detail["estimates"]["standard"] > 0 and detail["analyses"][0]["id"] == a["id"]

    chords = client.get(f"/api/songs/{song['id']}/chords").json()
    assert chords["version"] == 0 and chords["edited"] is None
    sheet = parse_sheet(chords["detected"])
    assert sheet.chords and sheet.key.tonic == "C"

    listed = client.get("/api/songs").json()["songs"]
    assert listed[0]["id"] == song["id"]
    assert listed[0]["key"]["tonic"] == "C" and listed[0]["tempo_bpm"] == 120.0
    assert listed[0]["analysis"]["state"] == "done"


def test_upload_finds_the_chords_by_itself(client, media_files):
    song = upload(client, media_files["wav"]).json()
    assert [a["state"] in ("queued", "running", "done") for a in song["analyses"]] == [True]
    assert wait_done(client, song["analyses"][0]["id"])["state"] == "done"
    assert client.get(f"/api/songs/{song['id']}").json()["has_chords"] is True
    assert len(client.get(f"/api/songs/{song['id']}").json()["analyses"]) == 1


def test_upload_works_if_the_analysis_cannot_be_queued(client, media_files, monkeypatch):
    def broken(*a, **kw):
        raise RuntimeError("queue is broken")

    monkeypatch.setattr(client.app.state.jobs, "enqueue", broken)
    r = upload(client, media_files["wav"])
    assert r.status_code == 201
    assert r.json()["analyses"] == []  # "Find chords" is still there to try again


def test_second_request_returns_running_analysis(client, media_files):
    song = upload(client, media_files["wav"]).json()
    a1 = client.post(f"/api/songs/{song['id']}/analyses", json={}).json()
    a2 = client.post(f"/api/songs/{song['id']}/analyses", json={}).json()
    if a1["state"] in ("queued", "running"):
        assert a1["id"] == a2["id"] or a2["state"] == "queued"


def test_best_quality_not_yet(client, media_files):
    song = upload(client, media_files["wav"]).json()
    r = client.post(f"/api/songs/{song['id']}/analyses", json={"quality": "best"})
    assert r.status_code == 422


def test_fast_is_gone(client, media_files):
    song = upload(client, media_files["wav"]).json()
    r = client.post(f"/api/songs/{song['id']}/analyses", json={"quality": "fast"})
    assert r.status_code == 422
    # Only the analysis the upload started: none at Fast.
    assert [a["quality"] for a in client.get(f"/api/songs/{song['id']}").json()["analyses"]] == [
        "standard"]
    assert list(client.get(f"/api/songs/{song['id']}").json()["estimates"]) == ["standard"]


def test_find_chords_again_on_corrected_beats(client, media_files):
    song = analysed_song(client, media_files)
    url = f"/api/songs/{song['id']}/chords"
    start = f"/api/songs/{song['id']}/analyses"
    # Nothing corrected yet.
    r = client.post(start, json={"beats": "edited"})
    assert r.status_code == 422 and "Save your changes first" in r.json()["detail"]

    # Correct the beats by hand: one beat fewer, and bars of 3 from the second beat.
    detected = client.get(url).json()["detected"]
    edited = json.loads(json.dumps(detected))
    edited["beats"] = detected["beats"][:3] + detected["beats"][4:]
    edited["beats_per_bar"] = 3
    edited["bar_offset"] = 0
    edited["downbeats"] = edited["beats"][1::3]
    edited["chords"] = [{"start": 0, "end": detected["duration_s"], "label": "C:maj",
                         "confidence": 1, "alts": []}]
    edited["keys"] = []
    assert client.put(url, json=edited, headers={"If-Match": "0"}).status_code == 200
    runs = client.app.state.db.one("SELECT runs FROM timings WHERE quality = 'standard'")["runs"]

    r = client.post(start, json={"beats": "edited"})
    assert r.status_code == 202, r.text
    assert wait_done(client, r.json()["id"])["state"] == "done"
    view = client.get(url).json()
    new = view["detected"]
    assert new["beats"] == edited["beats"]
    assert new["beats_per_bar"] == 3 and new["downbeats"] == edited["downbeats"]
    assert new["made_with"]["beats"] == "mock final0, corrected by hand"
    # The chords were found again on those bars (the mock gives one chord per bar).
    assert [c["start"] for c in new["chords"][1:4]] == edited["downbeats"][:3]
    # The edit is kept; "Back to detected" shows the new chords.
    assert view["edited"] is not None and view["edited_analysis_id"] != view["analysis_id"]
    # A run on given beats is much quicker, so it doesn't count towards the estimates.
    assert client.app.state.db.one(
        "SELECT runs FROM timings WHERE quality = 'standard'")["runs"] == runs


def test_edit_with_versions(client, media_files):
    song = analysed_song(client, media_files)
    url = f"/api/songs/{song['id']}/chords"
    detected = client.get(url).json()["detected"]
    edited = json.loads(json.dumps(detected))
    edited["chords"][1]["label"] = "E:min"
    edited["bar_offset"] = 1

    assert client.put(url, json=edited).status_code == 428  # no If-Match
    r = client.put(url, json=edited, headers={"If-Match": "0"})
    assert r.status_code == 200, r.text
    assert r.json()["version"] == 1
    got = client.get(url).json()
    assert got["edited"]["chords"][1]["label"] == "E:min" and got["version"] == 1

    # A stale version is refused.
    r = client.put(url, json=detected, headers={"If-Match": "0"})
    assert r.status_code == 409 and "changed" in r.json()["detail"]

    # Invalid edits are refused with a plain message.
    bad = json.loads(json.dumps(edited))
    bad["chords"][1]["label"] = "Q:maj"
    r = client.put(url, json=bad, headers={"If-Match": "1"})
    assert r.status_code == 422 and "label" in r.json()["detail"]

    # Back to detected.
    r = client.delete(f"{url}/edits", headers={"If-Match": "1"})
    assert r.status_code == 200
    got = client.get(url).json()
    assert got["edited"] is None and got["version"] == 2


def test_export(client, media_files):
    song = analysed_song(client, media_files)
    r = client.get(f"/api/songs/{song['id']}/export?format=chordpro&transpose=2&capo=2&simple=true")
    assert r.status_code == 200
    assert "attachment" in r.headers["content-disposition"]
    assert "My Song.cho" in r.headers["content-disposition"]
    assert "{capo: 2}" in r.text and "{title: My Song}" in r.text
    # transpose +2 and capo 2 cancel out: C G Am F shapes.
    assert "| C . . . | G |" in r.text
    r = client.get(f"/api/songs/{song['id']}/export?format=txt&transpose=3")
    assert "Key: Eb" in r.text and "D#" not in r.text
    r = client.get(f"/api/songs/{song['id']}/export?format=json")
    assert r.json()["sheet"]["key"]["tonic"] == "C"
    assert client.get(f"/api/songs/{song['id']}/export?format=pdf").status_code == 422
    assert client.get(f"/api/songs/{song['id']}/export?transpose=9").status_code == 422


def test_tuning_is_found_and_shown(client, media_files):
    # A recording tuned to A = 440 Hz: the tuning is kept, and exports don't mention it.
    song = analysed_song(client, media_files)
    assert client.get(f"/api/songs/{song['id']}").json()["tuning_hz"] == 440.0
    assert "tuned" not in client.get(f"/api/songs/{song['id']}/export?format=txt").text.lower()

    # One tuned to A = 432 Hz.
    song = upload(client, media_files["flat"]).json()
    assert wait_done(client, song["analyses"][0]["id"])["state"] == "done"
    url = f"/api/songs/{song['id']}"
    assert client.get(url).json()["tuning_hz"] == 432.0
    assert [s["tuning_hz"] for s in client.get("/api/songs").json()["songs"]][0] == 432.0
    view = client.get(f"{url}/chords").json()
    assert view["detected"]["tuning_hz"] == 432.0
    assert "· tuned to A = 432 Hz" in client.get(f"{url}/export?format=txt").text
    assert "{comment: Tuned to A = 432 Hz}" in client.get(f"{url}/export?format=chordpro").text

    # An edit saved without it (as before 0.4) still has the recording's tuning.
    edited = dict(view["detected"])
    del edited["tuning_hz"]
    assert client.put(f"{url}/chords", json=edited, headers={"If-Match": "0"}).status_code == 200
    assert client.get(f"{url}/chords").json()["edited"]["tuning_hz"] == 432.0
    assert client.get(url).json()["tuning_hz"] == 432.0
    assert "tuned to A = 432 Hz" in client.get(f"{url}/export?format=txt").text


def test_export_before_analysis(client, media_files):
    song = upload(client, media_files["wav"]).json()
    assert client.get(f"/api/songs/{song['id']}/export").status_code == 409


def test_rename_search_paginate(client, media_files):
    ids = [upload(client, media_files["wav"], f"song {i}.wav").json()["id"] for i in range(3)]
    r = client.patch(f"/api/songs/{ids[0]}", json={"title": "  AC/DC   cover\x00 "})
    assert r.json()["title"] == "AC/DC cover"
    assert [s["id"] for s in client.get("/api/songs?q=ac/dc").json()["songs"]] == [ids[0]]
    assert client.get("/api/songs?q=%25").json()["songs"] == []  # % is literal
    page1 = client.get("/api/songs?limit=2").json()
    assert len(page1["songs"]) == 2 and page1["next_cursor"]
    page2 = client.get(f"/api/songs?limit=2&cursor={page1['next_cursor']}").json()
    assert len(page2["songs"]) == 1 and page2["next_cursor"] is None
    assert [s["id"] for s in page1["songs"] + page2["songs"]] == ids[::-1]
    assert client.get("/api/songs?cursor=garbage").status_code == 422


def test_delete_removes_files(client, media_files, settings):
    song = analysed_song(client, media_files)
    d = settings.media_dir / song["id"]
    assert d.is_dir() and any(d.iterdir())
    assert client.delete(f"/api/songs/{song['id']}").status_code == 204
    assert not d.exists()
    assert client.get(f"/api/songs/{song['id']}").status_code == 404
    assert client.get(f"/api/songs/{song['id']}/chords").status_code == 404


def test_range_requests(client, media_files):
    song = upload(client, media_files["mp4"]).json()
    assert song["kind"] == "video" and song["media_type"] == "video/mp4"
    full = client.get(f"/api/songs/{song['id']}/media")
    assert full.status_code == 200 and full.headers["accept-ranges"] == "bytes"
    assert full.headers["content-disposition"].startswith("inline")
    r = client.get(f"/api/songs/{song['id']}/media", headers={"Range": "bytes=100-199"})
    assert r.status_code == 206
    assert r.headers["content-range"] == f"bytes 100-199/{len(full.content)}"
    assert r.content == full.content[100:200]
    r = client.get(f"/api/songs/{song['id']}/audio", headers={"Range": "bytes=-50"})
    assert r.status_code == 206 and len(r.content) == 50
    assert r.headers["content-type"] == "audio/mp4"


def test_upload_rejections(client, media_files, settings):
    r = upload(client, media_files["text"])
    assert r.status_code == 422 and "could not be read" in r.json()["detail"]
    r = upload(client, media_files["long"])
    assert r.status_code == 422 and "too long" in r.json()["detail"]
    big = settings.data_dir / "big.wav"
    big.write_bytes(b"\0" * (6 * 1024 * 1024))
    r = upload(client, big)
    assert r.status_code == 413 and "too big" in r.json()["detail"]
    r = client.post("/api/songs", content=b"raw", headers={"content-type": "audio/wav"})
    assert r.status_code == 400
    # Nothing is left behind in tmp.
    assert not [p for p in (settings.data_dir / "tmp").iterdir() if p.name.startswith("upload-")]
    assert client.get("/api/songs").json()["songs"] == []


def test_unplayable_video_tells_the_user(client, media_files):
    song = upload(client, media_files["mov_mpeg4"]).json()
    assert song["kind"] == "video" and song["video_dropped"] is True
    assert song["media_type"] == "audio/mp4"


def test_unknown_ids_404(client):
    for url in ("/api/songs/nope", "/api/analyses/nope", "/api/songs/nope/chords",
                "/api/nothing-here"):
        r = client.get(url)
        assert r.status_code == 404 and r.json()["detail"]


def test_security_headers(client):
    r = client.get("/api/health")
    assert "default-src 'self'" in r.headers["content-security-policy"]
    assert r.headers["x-content-type-options"] == "nosniff"


def test_youtube_import_off_by_default(client):
    r = client.post("/api/imports", json={"url": "https://youtu.be/dQw4w9WgXcQ"})
    assert r.status_code == 404 and "turned off" in r.json()["detail"]
    assert client.get("/api/session").json()["config"]["youtube_import"] is False
