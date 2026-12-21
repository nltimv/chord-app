"""Login (password or single sign-on), logout and what the frontend needs to know at start."""

from __future__ import annotations

import hmac

from fastapi import APIRouter, HTTPException, Request, Response
from fastapi.responses import RedirectResponse
from pydantic import BaseModel, Field

from ... import __version__
from ...auth import CSRF_COOKIE, CSRF_HEADER
from ...oidc import SignInError
from ...sheet import LOW_CONFIDENCE

router = APIRouter()


class LoginBody(BaseModel):
    password: str = Field(max_length=1024)


@router.get("/session")
def get_session(request: Request, response: Response):
    auth = request.app.state.auth
    settings = request.app.state.settings
    sess = auth.session(request) if auth.mode != "none" else None
    csrf = auth.csrf_token(request, response, sess)
    user = auth.user(request)
    authed = user is not None
    oidc = settings.oidc
    return {
        "authenticated": authed,
        "auth": auth.mode,
        "csrf_token": csrf,
        # Single sign-on: who is signed in, and the provider's name for the button.
        "user": user.public() if authed and auth.mode == "oidc" else None,
        "provider_name": oidc.provider_name if oidc else None,
        "config": {
            "max_upload_mb": settings.max_upload_mb,
            "max_song_minutes": settings.max_song_minutes,
            "youtube_import": request.app.state.importer.enabled,
            "low_confidence": LOW_CONFIDENCE,
            "analyzer": settings.analyzer,
            # Which release this is (such as 1.2.3+42), or "dev". Only for people signed in.
            "version": __version__,
        }
        if authed
        else None,
    }


@router.post("/login")
def login(body: LoginBody, request: Request, response: Response):
    auth = request.app.state.auth
    if auth.mode == "none":
        return {"authenticated": True}
    if auth.mode == "oidc":
        raise HTTPException(409, "This Chordlark uses single sign-on: there is no password.")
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


# Single sign-on. These are page navigations, not API calls: they answer with redirects, and a
# failure sends the browser back to the app with a short reason (?signin=denied|expired|failed),
# never the provider's own words.


@router.get("/auth/login")
def sign_in(request: Request):
    auth = request.app.state.auth
    if auth.mode != "oidc":
        raise HTTPException(404, "Single sign-on is not turned on.")
    response = RedirectResponse("/", status_code=303)
    try:
        url = auth.start_sign_in(request, response)
    except SignInError as e:
        auth.log_sign_in_error(e)
        return RedirectResponse(f"/?signin={e.code}", status_code=303)
    response.headers["location"] = url
    return response


@router.get("/auth/callback")
def sign_in_callback(request: Request):
    auth = request.app.state.auth
    if auth.mode != "oidc":
        raise HTTPException(404, "Single sign-on is not turned on.")
    response = RedirectResponse("/", status_code=303)
    problem = auth.finish_sign_in(request, response)
    if problem:
        response.headers["location"] = f"/?signin={problem}"
    return response
