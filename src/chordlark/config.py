"""Settings from environment variables (plan §9)."""

from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path


class ConfigError(RuntimeError):
    pass


def _bool(name: str, default: bool) -> bool:
    v = os.environ.get(name)
    if v is None or v == "":
        return default
    if v.lower() in ("1", "true", "yes", "on"):
        return True
    if v.lower() in ("0", "false", "no", "off"):
        return False
    raise ConfigError(f"{name} must be true or false, not {v!r}")


def _int(name: str, default: int, minimum: int = 0) -> int:
    v = os.environ.get(name)
    if v is None or v == "":
        return default
    try:
        n = int(v)
    except ValueError as e:
        raise ConfigError(f"{name} must be a whole number, not {v!r}") from e
    if n < minimum:
        raise ConfigError(f"{name} must be at least {minimum}")
    return n


def default_models_dir() -> Path:
    env = os.environ.get("MODELS_DIR")
    if env:
        return Path(env)
    # Inside the image the weights live in /opt/chordlark/models; in a checkout, ./models.
    image = Path("/opt/chordlark/models")
    if image.is_dir():
        return image
    return Path(__file__).resolve().parents[2] / "models"


@dataclass
class Settings:
    data_dir: Path = field(default_factory=lambda: Path("/data"))
    models_dir: Path = field(default_factory=default_models_dir)
    auth: str = "password"
    app_password: str | None = None
    max_upload_mb: int = 200
    max_song_minutes: int = 10
    keep_video: bool = True
    max_concurrent_analyses: int = 1
    analysis_threads: int = field(default_factory=lambda: os.cpu_count() or 1)
    analysis_timeout_s: int = 1800
    analyzer: str = "real"
    i_have_a_proxy: bool = False
    secure_cookies: str = "auto"  # auto | true | false
    ffmpeg_timeout_s: int = 300
    max_ffmpeg_jobs: int = 2
    songs_per_worker: int = 50  # restart the analysis child after this many songs
    # Experimental: import from YouTube with yt-dlp. Off by default; makes outbound requests.
    youtube_import: bool = False
    llm_base_url: str | None = None
    llm_model: str | None = None
    llm_api_key: str | None = None
    static_dir: Path | None = None

    @property
    def db_path(self) -> Path:
        return self.data_dir / "chordlark.db"

    @property
    def media_dir(self) -> Path:
        return self.data_dir / "media"

    @property
    def max_upload_bytes(self) -> int:
        return self.max_upload_mb * 1024 * 1024

    @classmethod
    def from_env(cls) -> Settings:
        auth = os.environ.get("AUTH", "password").strip().lower()
        if auth not in ("password", "none"):
            raise ConfigError("AUTH must be 'password' or 'none'")
        analyzer = os.environ.get("ANALYZER", "real").strip().lower()
        if analyzer not in ("real", "mock"):
            raise ConfigError("ANALYZER must be 'real' or 'mock'")
        secure = os.environ.get("SECURE_COOKIES", "auto").strip().lower()
        if secure not in ("auto", "true", "false"):
            raise ConfigError("SECURE_COOKIES must be auto, true or false")
        static = os.environ.get("STATIC_DIR")
        return cls(
            data_dir=Path(os.environ.get("DATA_DIR", "/data")),
            models_dir=default_models_dir(),
            auth=auth,
            app_password=os.environ.get("APP_PASSWORD") or None,
            max_upload_mb=_int("MAX_UPLOAD_MB", 200, 1),
            max_song_minutes=_int("MAX_SONG_MINUTES", 10, 1),
            keep_video=_bool("KEEP_VIDEO", True),
            max_concurrent_analyses=_int("MAX_CONCURRENT_ANALYSES", 1, 1),
            analysis_threads=_int("ANALYSIS_THREADS", os.cpu_count() or 1, 1),
            analysis_timeout_s=_int("ANALYSIS_TIMEOUT_S", 1800, 10),
            analyzer=analyzer,
            i_have_a_proxy=_bool("I_HAVE_A_PROXY", False),
            secure_cookies=secure,
            ffmpeg_timeout_s=_int("FFMPEG_TIMEOUT_S", 300, 5),
            max_ffmpeg_jobs=_int("MAX_FFMPEG_JOBS", 2, 1),
            songs_per_worker=_int("SONGS_PER_WORKER", 50, 1),
            youtube_import=_bool("EXPERIMENTAL_YOUTUBE_IMPORT", False),
            llm_base_url=os.environ.get("LLM_BASE_URL") or None,
            llm_model=os.environ.get("LLM_MODEL") or None,
            llm_api_key=os.environ.get("LLM_API_KEY") or None,
            static_dir=Path(static) if static else None,
        )
