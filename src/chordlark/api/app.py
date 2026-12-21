"""The FastAPI app: JSON API under /api, plus the built frontend (plan §7.1)."""

from __future__ import annotations

import logging
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse, Response
from starlette.exceptions import HTTPException as StarletteHTTPException

from .. import media
from ..auth import Auth, check_bind
from ..config import ConfigError, Settings
from ..db import Database
from ..jobs import JobManager, JobSettings
from ..loudness import LoudnessWorker
from ..models import Conflict, NotFound
from ..youtube import Importer
from .routes import analyses, chords, imports, session, songs

log = logging.getLogger("chordlark")

# Every API route, under /api (tests walk these to check that users can't reach each other's songs).
API_ROUTERS = (session.router, songs.router, analyses.router, chords.router, imports.router)

CSP = "; ".join(
    [
        "default-src 'self'",
        "script-src 'self'",
        "style-src 'self'",
        "img-src 'self' data: blob:",
        "media-src 'self' blob:",
        "font-src 'self'",
        "connect-src 'self'",
        "object-src 'none'",
        "base-uri 'none'",
        "form-action 'self'",
        "frame-ancestors 'none'",
    ]
)
SECURITY_HEADERS = {
    "Content-Security-Policy": CSP,
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "X-Frame-Options": "DENY",
    "Cross-Origin-Opener-Policy": "same-origin",
    "Cross-Origin-Resource-Policy": "same-origin",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=()",
}


def default_static_dir() -> Path | None:
    here = Path(__file__).resolve().parents[1] / "static"
    if (here / "index.html").is_file():
        return here
    dev = Path(__file__).resolve().parents[3] / "web" / "dist"
    if (dev / "index.html").is_file():
        return dev
    return None


def create_app(settings: Settings, host: str | None = None, start_jobs: bool = True) -> FastAPI:
    check_bind(settings, host)
    if settings.analyzer == "real":
        from ..analysis.weights import WEIGHTS

        missing = [w.filename for w in WEIGHTS.values()
                   if not (settings.models_dir / w.filename).is_file()]  # fmt: skip
        if missing:
            raise ConfigError(
                f"Model files missing from {settings.models_dir}: {', '.join(missing)}. "
                "Run `chordlark fetch-models`, or set ANALYZER=mock to try the app without them."
            )
    settings.data_dir.mkdir(parents=True, exist_ok=True)
    settings.media_dir.mkdir(parents=True, exist_ok=True)
    (settings.data_dir / "tmp").mkdir(parents=True, exist_ok=True)
    media.set_max_jobs(settings.max_ffmpeg_jobs)
    db = Database(settings.db_path)
    auth = Auth(settings, db)
    jobs = JobManager(
        db,
        settings.media_dir,
        JobSettings(
            analyzer=settings.analyzer,
            models_dir=settings.models_dir,
            threads=settings.analysis_threads,
            workers=settings.max_concurrent_analyses,
            timeout_s=settings.analysis_timeout_s,
            songs_per_worker=settings.songs_per_worker,
        ),
    )
    # How loud each song is, for playing songs at about the same volume (in the background).
    loudness = LoudnessWorker(db, settings.media_dir, timeout=settings.ffmpeg_timeout_s)

    def added(song_id: str, owner: str | None) -> None:
        # A song is analysed as soon as it is in the library: no need to ask.
        jobs.enqueue(song_id, "standard", owner=owner)
        loudness.notify()

    importer = Importer(settings, db, on_song=added)

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        # Leftover temp files from an interrupted upload or import.
        for p in (settings.data_dir / "tmp").iterdir():
            if p.is_file():
                p.unlink(missing_ok=True)
        importer.recover()
        if start_jobs:
            jobs.start()
            loudness.start()
        yield
        jobs.stop()
        loudness.stop()
        importer.shutdown()

    app = FastAPI(title="Chordlark", lifespan=lifespan, docs_url=None, redoc_url=None,
                  openapi_url=None)  # fmt: skip
    app.state.settings = settings
    app.state.db = db
    app.state.auth = auth
    app.state.jobs = jobs
    app.state.loudness = loudness
    app.state.importer = importer

    @app.middleware("http")
    async def security_headers(request: Request, call_next):
        response = await call_next(request)
        for k, v in SECURITY_HEADERS.items():
            response.headers.setdefault(k, v)
        if request.url.path.startswith("/api/"):
            response.headers.setdefault("Cache-Control", "no-store")
        return response

    @app.exception_handler(StarletteHTTPException)
    async def http_error(request: Request, exc: StarletteHTTPException):
        detail = exc.detail if isinstance(exc.detail, str) else "Request failed."
        if exc.status_code == 404 and detail == "Not Found":
            detail = "Not found."
        return JSONResponse({"detail": detail}, status_code=exc.status_code,
                            headers=getattr(exc, "headers", None))  # fmt: skip

    @app.exception_handler(RequestValidationError)
    async def validation_error(request: Request, exc: RequestValidationError):
        errs = exc.errors()
        msg = "The request is not valid."
        if errs:
            loc = ".".join(str(p) for p in errs[0].get("loc", ()) if p not in ("body", "query"))
            msg = f"The request is not valid: {errs[0].get('msg', '')}"
            if loc:
                msg += f" ({loc})"
        return JSONResponse({"detail": msg}, status_code=422)

    @app.exception_handler(NotFound)
    async def not_found(request: Request, exc: NotFound):
        return JSONResponse({"detail": str(exc)}, status_code=404)

    @app.exception_handler(Conflict)
    async def conflict(request: Request, exc: Conflict):
        return JSONResponse({"detail": str(exc)}, status_code=409)

    @app.exception_handler(media.MediaError)
    async def media_error(request: Request, exc: media.MediaError):
        return JSONResponse({"detail": str(exc)}, status_code=exc.status)

    @app.exception_handler(Exception)
    async def server_error(request: Request, exc: Exception):
        log.exception("unhandled error on %s %s", request.method, request.url.path)
        return JSONResponse({"detail": "Something went wrong on the server."}, status_code=500)

    @app.get("/api/health")
    def health():
        return {"status": "ok", "analyzer": settings.analyzer}

    for r in API_ROUTERS:
        app.include_router(r, prefix="/api")

    @app.api_route("/api/{rest:path}", methods=["GET", "POST", "PUT", "PATCH", "DELETE"])
    def api_not_found(rest: str):
        raise HTTPException(404, "Not found.")

    static = settings.static_dir or default_static_dir()
    if static is not None:
        static = static.resolve()
        index = static / "index.html"

        @app.get("/{path:path}", include_in_schema=False)
        def frontend(path: str):
            if path:
                target = (static / path).resolve()
                if target.is_relative_to(static) and target.is_file():
                    cache = ("public, max-age=31536000, immutable" if path.startswith("assets/")
                             else "no-cache")  # fmt: skip
                    return FileResponse(target, headers={"Cache-Control": cache})
            return FileResponse(index, headers={"Cache-Control": "no-cache"})
    else:

        @app.get("/", include_in_schema=False)
        def no_frontend():
            return Response(
                "Chordlark API is running. The web app is not built: run `npm run build` in web/.",
                media_type="text/plain",
            )

    return app
