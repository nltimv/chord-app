"""Chords: the detected and edited sheets, saving edits with versions, and exports."""

from __future__ import annotations

from typing import Annotated, Literal
from urllib.parse import quote

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request
from fastapi.responses import Response
from pydantic import BaseModel, ConfigDict

from ... import models
from ...export import EXTENSIONS, MEDIA_TYPES, ExportOptions, export, safe_filename
from ...sheet import MAX_SHEET_BYTES, SheetError, parse_sheet
from ...users import User
from ..deps import db as get_db
from ..deps import require_user

router = APIRouter(dependencies=[Depends(require_user)])


def _view(v: models.ChordsView) -> dict:
    return {
        "detected": v.detected.model_dump() if v.detected else None,
        "edited": v.edited.model_dump() if v.edited else None,
        "version": v.version,
        "analysis_id": v.analysis_id,
        "edited_analysis_id": v.edited_analysis_id,
        "checked": v.checked,
    }


@router.get("/songs/{song_id}/chords")
def get_chords(song_id: str, db=Depends(get_db), user: User = Depends(require_user)):
    return _view(models.get_chords(db, song_id, owner=user.owner))


def _version(if_match: str | None) -> int:
    if if_match is None:
        raise HTTPException(428, "Send the version you edited (If-Match).")
    v = if_match.strip().strip('"').removeprefix("W/").strip('"')
    if not v.isdigit():
        raise HTTPException(400, "If-Match must be a version number.")
    return int(v)


@router.put("/songs/{song_id}/chords")
async def save_chords(
    song_id: str,
    request: Request,
    db=Depends(get_db),
    user: User = Depends(require_user),
    if_match: Annotated[str | None, Header()] = None,
):
    version = _version(if_match)
    song = models.get_song_row(db, song_id, owner=user.owner)
    body = bytearray()
    async for chunk in request.stream():
        body += chunk
        if len(body) > MAX_SHEET_BYTES:
            raise HTTPException(413, "The chord sheet is too large (at most 2 MB).")
    try:
        sheet = parse_sheet(bytes(body))
    except SheetError as e:
        raise HTTPException(422, str(e)) from e
    if abs(sheet.duration_s - song["duration_s"]) > 1.0:
        raise HTTPException(422, "The chord sheet does not match this song's length.")
    new_version = models.save_edit(db, song_id, sheet, version, owner=user.owner)
    return _view(models.get_chords(db, song_id, owner=user.owner)) | {"version": new_version}


@router.delete("/songs/{song_id}/chords/edits")
def reset_chords(
    song_id: str,
    db=Depends(get_db),
    user: User = Depends(require_user),
    if_match: Annotated[str | None, Header()] = None,
):
    view = models.get_chords(db, song_id, owner=user.owner)
    version = _version(if_match) if if_match is not None else view.version
    models.save_edit(db, song_id, None, version, owner=user.owner)
    return _view(models.get_chords(db, song_id, owner=user.owner))


class CheckedBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    checked: bool


@router.put("/songs/{song_id}/chords/checked")
def set_checked(
    song_id: str,
    body: CheckedBody,
    db=Depends(get_db),
    user: User = Depends(require_user),
    if_match: Annotated[str | None, Header()] = None,
):
    """Mark the chords as checked all the way through (or not): ``chordlark eval --library``
    scores the chords found against checked songs."""
    version = models.set_checked(db, song_id, body.checked, _version(if_match), owner=user.owner)
    return _view(models.get_chords(db, song_id, owner=user.owner)) | {"version": version}


@router.get("/songs/{song_id}/export")
def export_song(
    song_id: str,
    db=Depends(get_db),
    user: User = Depends(require_user),
    format: Literal["chordpro", "txt", "json"] = "chordpro",
    transpose: Annotated[int, Query(ge=-6, le=6)] = 0,
    capo: Annotated[int, Query(ge=0, le=9)] = 0,
    simple: bool = False,
):
    song = models.get_song_row(db, song_id, owner=user.owner)
    sheet = models.current_sheet(db, song_id, owner=user.owner)
    if sheet is None:
        raise HTTPException(409, "Find the chords before exporting.")
    text = export(sheet, format, song["title"], ExportOptions(transpose, capo, simple))
    name = safe_filename(song["title"], EXTENSIONS[format])
    ascii_name = name.encode("ascii", "replace").decode().replace("?", "_").replace('"', "_")
    return Response(
        text.encode("utf-8"),
        media_type=MEDIA_TYPES[format],
        headers={
            "Content-Disposition": f"attachment; filename=\"{ascii_name}\"; "
            f"filename*=UTF-8''{quote(name)}"
        },
    )
