"""Songs: upload, list, rename, delete, and stream the stored media (with Range support)."""

from __future__ import annotations

import logging
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from ... import library, models
from ...uploads import UploadError, receive_file
from ...users import User
from ..deps import db as get_db
from ..deps import jobs as get_jobs
from ..deps import require_user
from ..deps import settings as get_settings

log = logging.getLogger(__name__)
router = APIRouter(dependencies=[Depends(require_user)])


def song_detail(db, song_id: str, owner: str | None) -> dict:
    row = models.get_song_row(db, song_id, owner=owner)
    out = models.song_summary(db, row)
    out["original_filename"] = row["original_filename"]
    out["source_url"] = row["source_url"]
    out["analyses"] = models.song_analyses(db, song_id)
    out["estimates"] = {"standard": models.estimate_seconds(db, "standard", row["duration_s"])}
    return out


@router.post("/songs", status_code=201)
async def upload_song(request: Request, settings=Depends(get_settings), db=Depends(get_db),
                      jobs=Depends(get_jobs), user: User = Depends(require_user)):  # fmt: skip
    length = request.headers.get("content-length")
    if length and length.isdigit() and int(length) > settings.max_upload_bytes + 1024 * 1024:
        raise HTTPException(413, f"This file is too big. The limit is {settings.max_upload_mb} MB.")
    try:
        up = await receive_file(
            request.headers.get("content-type"),
            request.stream(),
            settings.data_dir / "tmp",
            settings.max_upload_bytes,
        )
    except UploadError as e:
        raise HTTPException(e.status, str(e)) from e
    try:
        song_id = await run_in_threadpool(
            library.ingest,
            settings,
            db,
            up.path,
            title=library.title_from_filename(up.filename),
            original_filename=up.filename,
            owner_id=user.id,
        )
    finally:
        up.path.unlink(missing_ok=True)
    # Find the chords straight away (or queue them behind the songs already waiting).
    try:
        jobs.enqueue(song_id, "standard", owner=user.owner)
    except Exception:  # the upload itself worked; the chords can be found by hand
        log.exception("Could not queue an analysis for uploaded song %s", song_id)
    request.app.state.loudness.notify()  # and how loud it is
    return song_detail(db, song_id, user.owner)


@router.get("/songs")
def list_songs(
    db=Depends(get_db),
    user: User = Depends(require_user),
    q: Annotated[str | None, Query(max_length=200)] = None,
    cursor: Annotated[str | None, Query(max_length=500)] = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
):
    try:
        return models.list_songs(db, q or None, cursor or None, limit, owner=user.owner)
    except ValueError as e:
        raise HTTPException(422, "The page cursor is not valid.") from e


@router.get("/songs/{song_id}")
def get_song(song_id: str, db=Depends(get_db), user: User = Depends(require_user)):
    return song_detail(db, song_id, user.owner)


class SongPatch(BaseModel):
    title: str = Field(min_length=1, max_length=200)


@router.patch("/songs/{song_id}")
def rename_song(song_id: str, body: SongPatch, db=Depends(get_db),
                user: User = Depends(require_user)):
    title = library.clean_title(body.title, fallback="")
    if not title:
        raise HTTPException(422, "The title cannot be empty.")
    models.rename_song(db, song_id, title, owner=user.owner)
    return song_detail(db, song_id, user.owner)


@router.delete("/songs/{song_id}", status_code=204)
def delete_song(song_id: str, db=Depends(get_db), jobs=Depends(get_jobs),
                settings=Depends(get_settings), user: User = Depends(require_user)):  # fmt: skip
    models.get_song_row(db, song_id, owner=user.owner)
    jobs.cancel_song(song_id)
    models.delete_song(db, song_id, owner=user.owner)
    library.delete_files(settings, song_id)


def _file_response(settings, rel: str, filename: str) -> FileResponse:
    path = (settings.media_dir / rel).resolve()
    if not path.is_relative_to(settings.media_dir.resolve()) or not path.is_file():
        raise HTTPException(404, "The file for this song is missing.")
    return FileResponse(
        path,
        media_type=models.media_type(rel),
        content_disposition_type="inline",
        filename=filename,
        headers={"Cache-Control": "private, max-age=3600"},
    )


@router.get("/songs/{song_id}/media")
def song_media(song_id: str, db=Depends(get_db), settings=Depends(get_settings),
               user: User = Depends(require_user)):  # fmt: skip
    row = models.get_song_row(db, song_id, owner=user.owner)
    return _file_response(settings, row["media_path"], row["media_path"].split("/")[-1])


@router.get("/songs/{song_id}/audio")
def song_audio(song_id: str, db=Depends(get_db), settings=Depends(get_settings),
               user: User = Depends(require_user)):  # fmt: skip
    row = models.get_song_row(db, song_id, owner=user.owner)
    return _file_response(settings, row["audio_path"], "audio.m4a")
