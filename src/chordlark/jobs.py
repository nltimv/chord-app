"""In-process job queue; each analysis runs in a child process (plan §7.3).

Worker threads take ``queued`` rows in order. Each worker drives one long-lived child process
(multiprocessing, spawn) that loads the models once and analyses songs one after another. A crash
or a memory blow-up in torch/ffmpeg only kills the child: the worker marks the analysis failed and
starts a new child. The parent enforces the timeout and kills the child on cancel if it does not
stop by itself.
"""

from __future__ import annotations

import asyncio
import json
import logging
import multiprocessing as mp
import threading
import time
import traceback
from dataclasses import dataclass
from multiprocessing.connection import Connection
from pathlib import Path
from typing import Any

from . import models
from .analysis.base import STAGE_TEXT, Stage
from .db import Database, now

log = logging.getLogger("chordlark.jobs")

CANCEL_GRACE_S = 3.0
CRASH_MESSAGE = "The analysis stopped unexpectedly. Try again."
TIMEOUT_MESSAGE = "The analysis took too long and was stopped."
GENERIC_MESSAGE = "Something went wrong while analysing this song."


# ---------------------------------------------------------------------------------------------
# Child process


def child_main(conn: Connection, analyzer_kind: str, models_dir: str, threads: int) -> None:
    """Runs in the child. Receives tasks, sends progress and results back."""
    from .analysis.base import AnalysisError, Cancelled, GivenBeats, Quality
    from .analysis.mock import get_analyzer
    from .media import MediaError

    analyzer = None
    while True:
        try:
            msg = conn.recv()
        except (EOFError, KeyboardInterrupt):
            return
        if msg[0] == "stop":
            return
        if msg[0] != "analyze":
            continue
        _, analysis_id, audio_path, quality, beats_json = msg
        cancelled = False

        def should_cancel() -> bool:
            nonlocal cancelled
            while conn.poll():
                if conn.recv()[0] == "cancel":
                    cancelled = True
            return cancelled

        def on_progress(stage: Stage, progress: float, analysis_id: str = analysis_id) -> None:
            conn.send(("progress", analysis_id, stage.value, float(progress)))

        t0 = time.perf_counter()
        try:
            if analyzer is None:
                analyzer = get_analyzer(analyzer_kind, Path(models_dir), threads)
            given = GivenBeats.from_json(json.loads(beats_json)) if beats_json else None
            sheet = analyzer.analyze(Path(audio_path), Quality(quality), on_progress,
                                     should_cancel, beats=given)
            conn.send(("done", analysis_id, sheet.model_dump_json(), time.perf_counter() - t0))
        except Cancelled:
            conn.send(("cancelled", analysis_id))
        except (AnalysisError, MediaError) as e:
            conn.send(("failed", analysis_id, str(e)))
        except Exception:
            traceback.print_exc()
            conn.send(("failed", analysis_id, GENERIC_MESSAGE))


class Child:
    """A long-lived analysis process and the parent's end of its pipe."""

    def __init__(self, analyzer_kind: str, models_dir: Path, threads: int):
        ctx = mp.get_context("spawn")
        self.conn, child_conn = ctx.Pipe()
        self.proc = ctx.Process(
            target=child_main,
            args=(child_conn, analyzer_kind, str(models_dir), threads),
            daemon=True,
            name="chordlark-analysis",
        )
        self.proc.start()
        child_conn.close()
        self.songs = 0

    def alive(self) -> bool:
        return self.proc.is_alive()

    def kill(self) -> None:
        if self.proc.is_alive():
            self.proc.kill()
        self.proc.join(timeout=5)
        self.conn.close()

    def stop(self) -> None:
        try:
            self.conn.send(("stop",))
        except (OSError, BrokenPipeError):
            pass
        self.proc.join(timeout=3)
        if self.proc.is_alive():
            self.kill()
        else:
            self.conn.close()


# ---------------------------------------------------------------------------------------------
# Events for SSE subscribers


class EventBus:
    """Thread-safe publish; subscribers are asyncio queues on the server's event loop."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._subs: dict[str, list[tuple[asyncio.AbstractEventLoop, asyncio.Queue]]] = {}

    def subscribe(self, analysis_id: str) -> asyncio.Queue:
        q: asyncio.Queue = asyncio.Queue(maxsize=100)
        loop = asyncio.get_running_loop()
        with self._lock:
            self._subs.setdefault(analysis_id, []).append((loop, q))
        return q

    def unsubscribe(self, analysis_id: str, q: asyncio.Queue) -> None:
        with self._lock:
            subs = self._subs.get(analysis_id, [])
            self._subs[analysis_id] = [(lp, x) for lp, x in subs if x is not q]
            if not self._subs[analysis_id]:
                del self._subs[analysis_id]

    def publish(self, analysis_id: str, event: str, data: dict[str, Any]) -> None:
        with self._lock:
            subs = list(self._subs.get(analysis_id, []))
        for loop, q in subs:
            try:
                loop.call_soon_threadsafe(_put, q, (event, data))
            except RuntimeError:
                pass  # loop closed


def _put(q: asyncio.Queue, item: tuple[str, dict]) -> None:
    try:
        q.put_nowait(item)
    except asyncio.QueueFull:
        pass


# ---------------------------------------------------------------------------------------------
# Manager


@dataclass
class JobSettings:
    analyzer: str
    models_dir: Path
    threads: int
    workers: int = 1
    timeout_s: float = 1800
    songs_per_worker: int = 50


class JobManager:
    def __init__(self, db: Database, media_dir: Path, settings: JobSettings):
        self.db = db
        self.media_dir = media_dir
        self.settings = settings
        self.events = EventBus()
        self._wake = threading.Condition()
        self._stop = threading.Event()
        self._cancel: set[str] = set()
        self._cancel_lock = threading.Lock()
        self._threads: list[threading.Thread] = []

    # -- lifecycle --

    def start(self) -> None:
        # Analyses interrupted by a restart go back to the queue.
        self.db.execute(
            "UPDATE analyses SET state = 'queued', stage = NULL, progress = 0, started_at = NULL "
            "WHERE state = 'running'"
        )
        for i in range(self.settings.workers):
            t = threading.Thread(target=self._worker, name=f"analysis-worker-{i}", daemon=True)
            t.start()
            self._threads.append(t)

    def stop(self) -> None:
        self._stop.set()
        with self._wake:
            self._wake.notify_all()
        for t in self._threads:
            t.join(timeout=10)

    def notify(self) -> None:
        with self._wake:
            self._wake.notify_all()

    # -- API --

    def enqueue(self, song_id: str, quality: str, *, owner: str | None,
                beats: str | None = None) -> str:
        aid = models.queue_analysis(self.db, song_id, quality, owner=owner, beats=beats)
        self.notify()
        return aid

    def cancel(self, analysis_id: str) -> bool:
        """Cancel a queued or running analysis. Returns False if it had already finished."""
        with self.db.transaction() as c:
            row = c.execute("SELECT state FROM analyses WHERE id = ?", (analysis_id,)).fetchone()
            if row is None:
                raise models.NotFound("No analysis with this id.")
            if row["state"] == "queued":
                c.execute(
                    "UPDATE analyses SET state = 'cancelled', finished_at = ? WHERE id = ?",
                    (now(), analysis_id),
                )
                queued = True
            elif row["state"] == "running":
                queued = False
            else:
                return False
        if queued:
            self.events.publish(analysis_id, "cancelled", {"state": "cancelled"})
        else:
            with self._cancel_lock:
                self._cancel.add(analysis_id)
        return True

    def cancel_song(self, song_id: str) -> None:
        for row in self.db.query(
            "SELECT id FROM analyses WHERE song_id = ? AND state IN ('queued', 'running')",
            (song_id,),
        ):
            self.cancel(row["id"])

    # -- worker --

    def _claim(self) -> Any:
        with self.db.transaction() as c:
            row = c.execute(
                "SELECT a.id, a.quality, a.beats, s.audio_path, s.duration_s FROM analyses a "
                "JOIN songs s ON s.id = a.song_id WHERE a.state = 'queued' "
                "ORDER BY a.created_at, a.rowid LIMIT 1"
            ).fetchone()
            if row is None:
                return None
            c.execute(
                "UPDATE analyses SET state = 'running', stage = ?, progress = 0, started_at = ? "
                "WHERE id = ?",
                (Stage.READING.value, now(), row["id"]),
            )
            return row

    def _new_child(self) -> Child:
        s = self.settings
        return Child(s.analyzer, s.models_dir, s.threads)

    def _worker(self) -> None:
        child: Child | None = None
        try:
            while not self._stop.is_set():
                job = self._claim()
                if job is None:
                    with self._wake:
                        self._wake.wait(timeout=1.0)
                    continue
                if child is None or not child.alive():
                    child = self._new_child()
                ok = self._run(child, job)
                child.songs += 1
                if not ok or child.songs >= self.settings.songs_per_worker:
                    child.kill() if not ok else child.stop()
                    child = None
        except Exception:
            log.exception("analysis worker failed")
        finally:
            if child is not None:
                child.stop()

    def _finish(self, analysis_id: str, state: str, **fields: Any) -> None:
        sets = ["state = ?", "finished_at = ?"] + [f"{k} = ?" for k in fields]
        self.db.execute(
            f"UPDATE analyses SET {', '.join(sets)} WHERE id = ? AND state = 'running'",
            (state, now(), *fields.values(), analysis_id),
        )

    def _run(self, child: Child, job: Any) -> bool:
        """Run one analysis. Returns False if the child must be replaced."""
        aid = job["id"]
        audio = self.media_dir / job["audio_path"]
        self.events.publish(aid, "stage", {"stage": Stage.READING.value,
                                           "text": STAGE_TEXT[Stage.READING], "progress": 0.0})
        try:
            child.conn.send(("analyze", aid, str(audio), job["quality"], job["beats"]))
        except (OSError, BrokenPipeError):
            self._fail(aid, CRASH_MESSAGE)
            return False
        started = time.monotonic()
        cancel_sent_at: float | None = None
        while True:
            if self._stop.is_set():
                return False  # the row stays 'running' and goes back to the queue on restart
            with self._cancel_lock:
                want_cancel = aid in self._cancel
            if want_cancel and cancel_sent_at is None:
                cancel_sent_at = time.monotonic()
                try:
                    child.conn.send(("cancel",))
                except (OSError, BrokenPipeError):
                    pass
            if cancel_sent_at is not None and time.monotonic() - cancel_sent_at > CANCEL_GRACE_S:
                self._mark_cancelled(aid)
                return False
            if time.monotonic() - started > self.settings.timeout_s:
                self._fail(aid, TIMEOUT_MESSAGE)
                return False
            try:
                ready = child.conn.poll(0.2)
            except (OSError, EOFError):
                ready = False
            if not ready:
                if not child.alive():
                    if cancel_sent_at is not None:
                        self._mark_cancelled(aid)
                    else:
                        self._fail(aid, CRASH_MESSAGE)
                    return False
                continue
            try:
                msg = child.conn.recv()
            except (EOFError, OSError):
                if cancel_sent_at is not None:
                    self._mark_cancelled(aid)
                else:
                    self._fail(aid, CRASH_MESSAGE)
                return False
            kind = msg[0]
            if kind == "progress":
                _, _, stage, progress = msg
                self.db.execute(
                    "UPDATE analyses SET stage = ?, progress = ? "
                    "WHERE id = ? AND state = 'running'",
                    (stage, progress, aid),
                )
                self.events.publish(aid, "stage", {"stage": stage,
                                                   "text": STAGE_TEXT[Stage(stage)],
                                                   "progress": progress})
            elif kind == "done":
                _, _, sheet_json, seconds = msg
                self._done(aid, job, sheet_json, seconds)
                return True
            elif kind == "cancelled":
                self._mark_cancelled(aid)
                return True
            elif kind == "failed":
                self._fail(aid, msg[2])
                return True

    def _done(self, aid: str, job: Any, sheet_json: str, seconds: float) -> None:
        from .sheet import SheetError, parse_sheet

        try:
            sheet = parse_sheet(sheet_json)  # validate the child's output like any other input
        except SheetError:
            log.exception("analysis %s produced an invalid sheet", aid)
            self._fail(aid, GENERIC_MESSAGE)
            return
        self._finish(
            aid, "done", stage=Stage.FINISHING.value, progress=1.0, sheet=sheet.model_dump_json(),
            made_with=json.dumps(sheet.made_with.model_dump()), seconds=round(seconds, 2),
        )  # fmt: skip
        if job["beats"] is None:  # runs on given beats are much quicker: not a fair sample
            models.record_timing(self.db, job["quality"], seconds, job["duration_s"])
        self._clear_cancel(aid)
        self.events.publish(aid, "done", {"state": "done", "seconds": round(seconds, 2)})

    def _fail(self, aid: str, message: str) -> None:
        self._finish(aid, "failed", error=message)
        self._clear_cancel(aid)
        self.events.publish(aid, "failed", {"state": "failed", "error": message})

    def _mark_cancelled(self, aid: str) -> None:
        self._finish(aid, "cancelled")
        self._clear_cancel(aid)
        self.events.publish(aid, "cancelled", {"state": "cancelled"})

    def _clear_cancel(self, aid: str) -> None:
        with self._cancel_lock:
            self._cancel.discard(aid)
