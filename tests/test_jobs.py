"""The job queue: order, restart recovery, cancel, timeout and a crashing child."""

import time

import pytest

from chordlark import models
from chordlark.db import Database
from chordlark.jobs import CRASH_MESSAGE, TIMEOUT_MESSAGE, JobManager, JobSettings


def add_song(db, media_dir, src, name="audio.m4a"):
    sid = models.new_id()
    (media_dir / sid).mkdir(parents=True)
    (media_dir / sid / name).write_bytes(src.read_bytes())
    models.create_song(db, song_id=sid, title="t", original_filename=None, kind="audio",
                       media_path=f"{sid}/{name}", audio_path=f"{sid}/{name}", duration_s=3.0,
                       size=1, video_dropped=False, owner_id="local")
    return sid


@pytest.fixture
def env(tmp_path, media_files):
    db = Database(tmp_path / "db.sqlite")
    media_dir = tmp_path / "media"
    managers = []

    def manager(**kw):
        s = JobSettings(analyzer="mock", models_dir=tmp_path, threads=1, **kw)
        m = JobManager(db, media_dir, s)
        managers.append(m)
        return m

    yield db, media_dir, media_files["m4a"], manager
    for m in managers:
        m.stop()


def wait_state(db, aid, states=("done", "failed", "cancelled"), timeout=30):
    t0 = time.time()
    while time.time() - t0 < timeout:
        row = models.get_analysis_row(db, aid, owner=None)
        if row["state"] in states:
            return row
        time.sleep(0.05)
    raise AssertionError(f"still {row['state']}")


def test_queue_order(env):
    db, media_dir, src, manager = env
    m = manager()
    ids = [m.enqueue(add_song(db, media_dir, src), "standard", owner=None) for _ in range(3)]
    m.start()
    rows = [wait_state(db, a) for a in ids]
    assert all(r["state"] == "done" for r in rows)
    started = [r["started_at"] for r in rows]
    assert started == sorted(started)
    assert db.one("SELECT runs FROM timings WHERE quality = 'standard'")["runs"] == 3


def test_restart_recovery(env):
    db, media_dir, src, manager = env
    sid = add_song(db, media_dir, src)
    aid = models.queue_analysis(db, sid, "standard", owner=None)
    db.execute("UPDATE analyses SET state = 'running', stage = 'beats' WHERE id = ?", (aid,))
    m = manager()
    m.start()  # a 'running' row from before the restart goes back to the queue and runs
    assert wait_state(db, aid)["state"] == "done"


def test_cancel_queued(env):
    db, media_dir, src, manager = env
    m = manager()
    aid = m.enqueue(add_song(db, media_dir, src), "standard", owner=None)
    assert m.cancel(aid) is True
    assert models.get_analysis_row(db, aid, owner=None)["state"] == "cancelled"
    m.start()
    time.sleep(0.5)
    assert models.get_analysis_row(db, aid, owner=None)["state"] == "cancelled"


def test_cancel_running(env, monkeypatch):
    monkeypatch.setenv("MOCK_DELAY_S", "1.0")
    db, media_dir, src, manager = env
    m = manager()
    m.start()
    aid = m.enqueue(add_song(db, media_dir, src), "standard", owner=None)
    wait_state(db, aid, ("running",))
    time.sleep(0.3)
    m.cancel(aid)
    assert wait_state(db, aid)["state"] == "cancelled"
    # The worker keeps going afterwards.
    aid2 = m.enqueue(add_song(db, media_dir, src), "standard", owner=None)
    monkeypatch.setenv("MOCK_DELAY_S", "0.01")
    assert wait_state(db, aid2, timeout=60)["state"] == "done"


def test_timeout(env, monkeypatch):
    monkeypatch.setenv("MOCK_DELAY_S", "2.0")
    db, media_dir, src, manager = env
    m = manager(timeout_s=1.0)
    m.start()
    aid = m.enqueue(add_song(db, media_dir, src), "standard", owner=None)
    row = wait_state(db, aid)
    assert row["state"] == "failed" and row["error"] == TIMEOUT_MESSAGE


def test_crashing_child(env):
    db, media_dir, src, manager = env
    m = manager()
    m.start()
    crash = m.enqueue(add_song(db, media_dir, src, name="crash-me.m4a"), "standard", owner=None)
    row = wait_state(db, crash)
    assert row["state"] == "failed" and row["error"] == CRASH_MESSAGE
    # A new child takes the next song.
    ok = m.enqueue(add_song(db, media_dir, src), "standard", owner=None)
    assert wait_state(db, ok)["state"] == "done"


def test_bad_media_fails_with_plain_message(env, tmp_path):
    db, media_dir, src, manager = env
    bad = tmp_path / "bad.m4a"
    bad.write_text("not audio")
    m = manager()
    m.start()
    aid = m.enqueue(add_song(db, media_dir, bad), "standard", owner=None)
    row = wait_state(db, aid)
    assert row["state"] == "failed" and "could not be read" in row["error"]


def test_fast_analyses_from_before_0_3(tmp_path, monkeypatch):
    # Fast was removed in 0.3: analyses still waiting for it run at Standard, finished ones keep
    # their label, and its timings go.
    from chordlark import db as db_module

    path = tmp_path / "db.sqlite"
    with monkeypatch.context() as m:
        m.setattr(db_module, "MIGRATIONS", db_module.MIGRATIONS[:4])  # a database from 0.2
        db = Database(path)
    db.execute("INSERT INTO songs (id, title, kind, media_path, audio_path, duration_s, size, "
               "created_at) VALUES ('s', 't', 'audio', 'a', 'a', 3, 1, '2026-01-01')")
    for aid, state in (("waiting", "queued"), ("busy", "running"), ("old", "done")):
        db.execute("INSERT INTO analyses (id, song_id, quality, state, created_at) "
                   "VALUES (?, 's', 'fast', ?, '2026-01-01')", (aid, state))
    db.execute("INSERT INTO timings VALUES ('fast', 0.03, 4), ('standard', 0.04, 2)")

    db = Database(path)
    quality = {r["id"]: r["quality"] for r in db.query("SELECT id, quality FROM analyses")}
    assert quality == {"waiting": "standard", "busy": "standard", "old": "fast"}
    assert [r["quality"] for r in db.query("SELECT quality FROM timings")] == ["standard"]
