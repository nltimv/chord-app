"""Analyses: queue, status, cancel, and progress as server-sent events."""

from __future__ import annotations

import asyncio
import json
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel

from ... import models
from ...analysis.base import STAGE_TEXT, GivenBeats, Stage
from ...sheet import sheet_bars
from ...users import User
from ..deps import db as get_db
from ..deps import jobs as get_jobs
from ..deps import require_user

router = APIRouter(dependencies=[Depends(require_user)])
KEEPALIVE_S = 15


class AnalysisBody(BaseModel):
    quality: Literal["standard", "best"] = "standard"  # "fast" was removed in 0.3
    # "edited": find the chords on the beats and bar lines of the saved edited chords (someone
    # corrected them) instead of finding the beat again.
    beats: Literal["found", "edited"] = "found"


def _edited_beats(db, song_id: str, owner: str | None) -> str:
    edited = models.get_chords(db, song_id, owner=owner).edited
    if edited is None or len(edited.beats) < 2:
        raise HTTPException(422, "There are no corrected beats to use. Save your changes first.")
    lines = [start for start, _, number in sheet_bars(edited) if number > 0]
    found = edited.made_with.beats or ""
    name = found if "by hand" in found else f"{found}, corrected by hand" if found else ""
    given = GivenBeats(beats=edited.beats, bar_lines=lines, beats_per_bar=edited.beats_per_bar,
                       name=name or "corrected by hand")
    return json.dumps(given.to_json())


@router.post("/songs/{song_id}/analyses", status_code=202)
def start_analysis(song_id: str, body: AnalysisBody, db=Depends(get_db), jobs=Depends(get_jobs),
                   user: User = Depends(require_user)):  # fmt: skip
    if body.quality == "best":
        raise HTTPException(422, "Best quality (with instrument separation) is not available yet.")
    beats = _edited_beats(db, song_id, user.owner) if body.beats == "edited" else None
    aid = jobs.enqueue(song_id, body.quality, owner=user.owner, beats=beats)
    return models.analysis_dict(db, models.get_analysis_row(db, aid, owner=user.owner))


@router.get("/songs/{song_id}/analyses")
def list_analyses(song_id: str, db=Depends(get_db), user: User = Depends(require_user)):
    models.get_song_row(db, song_id, owner=user.owner)
    return {"analyses": models.song_analyses(db, song_id)}


@router.get("/analyses/{analysis_id}")
def get_analysis(analysis_id: str, db=Depends(get_db), user: User = Depends(require_user)):
    return models.analysis_dict(db, models.get_analysis_row(db, analysis_id, owner=user.owner))


@router.get("/analyses/{analysis_id}/sheet")
def get_analysis_sheet(analysis_id: str, db=Depends(get_db), user: User = Depends(require_user)):
    row = models.get_analysis_row(db, analysis_id, owner=user.owner)
    if row["state"] != "done" or not row["sheet"]:
        raise HTTPException(409, "This analysis has no chords.")
    return json.loads(row["sheet"])


@router.delete("/analyses/{analysis_id}")
def cancel_analysis(analysis_id: str, db=Depends(get_db), jobs=Depends(get_jobs),
                    user: User = Depends(require_user)):  # fmt: skip
    models.get_analysis_row(db, analysis_id, owner=user.owner)
    jobs.cancel(analysis_id)
    return models.analysis_dict(db, models.get_analysis_row(db, analysis_id, owner=user.owner))


def _sse(event: str, data: dict) -> bytes:
    return f"event: {event}\ndata: {json.dumps(data)}\n\n".encode()


@router.get("/analyses/{analysis_id}/events")
async def analysis_events(analysis_id: str, request: Request, db=Depends(get_db),
                          jobs=Depends(get_jobs), user: User = Depends(require_user)):  # fmt: skip
    models.get_analysis_row(db, analysis_id, owner=user.owner)
    queue = jobs.events.subscribe(analysis_id)

    async def stream():
        try:
            # Start with the current state, so a late subscriber misses nothing.
            row = models.get_analysis_row(db, analysis_id, owner=None)
            state = row["state"]
            if state in ("done", "failed", "cancelled"):
                data = {"state": state}
                if state == "failed":
                    data["error"] = row["error"]
                yield _sse(state, data)
                return
            stage = row["stage"]
            yield _sse("stage", {
                "stage": stage, "text": STAGE_TEXT[Stage(stage)] if stage else "Waiting to start",
                "progress": row["progress"], "state": state,
                "queue_position": models.analysis_dict(db, row)["queue_position"],
            })  # fmt: skip
            while True:
                if await request.is_disconnected():
                    return
                try:
                    event, data = await asyncio.wait_for(queue.get(), KEEPALIVE_S)
                except TimeoutError:
                    # Also re-check the row, in case an event was missed.
                    row = models.get_analysis_row(db, analysis_id, owner=None)
                    if row["state"] in ("done", "failed", "cancelled"):
                        data = {"state": row["state"]}
                        if row["error"]:
                            data["error"] = row["error"]
                        yield _sse(row["state"], data)
                        return
                    yield b": keepalive\n\n"
                    continue
                yield _sse(event, data)
                if event in ("done", "failed", "cancelled"):
                    return
        finally:
            jobs.events.unsubscribe(analysis_id, queue)

    return StreamingResponse(
        stream(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"},
    )
