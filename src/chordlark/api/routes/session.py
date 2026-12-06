"""Login, logout and what the frontend needs to know at start."""

from __future__ import annotations

import hmac

from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import BaseModel, Field

from ...auth import CSRF_COOKIE, CSRF_HEADER
from ...sheet import LOW_CONFIDENCE

router = APIRouter()


class LoginBody(BaseModel):
    password: str = Field(max_length=1024)


@router.get("/session")
def get_session(request: Request, response: Response):
    auth = request.app.state.auth
    settings = request.app.state.settings
    csrf = auth.ensure_csrf_cookie(request, response)
    sess = auth.session(request)
    if sess:
        csrf = sess["csrf_token"]
    authed = auth.is_authenticated(request)
    return {
        "authenticated": authed,
        "auth": auth.mode,
        "csrf_token": csrf,
        "config": {
            "max_upload_mb": settings.max_upload_mb,
            "max_song_minutes": settings.max_song_minutes,
            "youtube_import": request.app.state.importer.enabled,
            "low_confidence": LOW_CONFIDENCE,
            "analyzer": settings.analyzer,
        }
        if authed
        else None,
    }


@router.post("/login")
def login(body: LoginBody, request: Request, response: Response):
    auth = request.app.state.auth
    if auth.mode == "none":
        return {"authenticated": True}
    header = request.headers.get(CSRF_HEADER, "")
    cookie = request.cookies.get(CSRF_COOKIE, "")
    if not header or not cookie or not hmac.compare_digest(header, cookie):
        raise HTTPException(403, "This request was blocked for your safety. Reload the page.")
    auth.login(request, response, body.password)
    return {"authenticated": True}


@router.post("/logout")
def logout(request: Request, response: Response):
    auth = request.app.state.auth
    auth.check(request)
    auth.logout(request, response)
    return {"authenticated": False}
