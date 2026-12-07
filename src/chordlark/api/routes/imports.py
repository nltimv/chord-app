"""Experimental YouTube import (EXPERIMENTAL_YOUTUBE_IMPORT=true)."""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from ...users import User
from ...youtube import ImportError_
from ..deps import importer as get_importer
from ..deps import require_user

router = APIRouter(dependencies=[Depends(require_user)])


class ImportBody(BaseModel):
    url: str = Field(min_length=5, max_length=500)
    keep_video: bool = False


def _enabled(importer) -> None:
    if not importer.enabled:
        raise HTTPException(
            404, "YouTube import is turned off. Set EXPERIMENTAL_YOUTUBE_IMPORT=true to use it."
        )


@router.post("/imports", status_code=202)
def start_import(body: ImportBody, importer=Depends(get_importer),
                 user: User = Depends(require_user)):
    _enabled(importer)
    try:
        iid = importer.start(body.url, body.keep_video, user.id)
    except ImportError_ as e:
        raise HTTPException(422, str(e)) from e
    return importer.get(iid, owner=user.owner)


@router.get("/imports/{import_id}")
def get_import(import_id: str, importer=Depends(get_importer), user: User = Depends(require_user)):
    _enabled(importer)
    return importer.get(import_id, owner=user.owner)
