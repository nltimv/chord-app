"""Settings from environment variables (plan §9)."""

from __future__ import annotations

import ipaddress
import os
from dataclasses import dataclass, field
from pathlib import Path
from urllib.parse import urlsplit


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


def _list(name: str) -> tuple[str, ...]:
    """A comma-separated list (spaces around entries ignored)."""
    return tuple(x.strip() for x in os.environ.get(name, "").split(",") if x.strip())


def _url(name: str, value: str) -> str:
    """An http(s) URL without a query or fragment; plain http only for this machine."""
    try:
        u = urlsplit(value)
        host = u.hostname or ""
    except ValueError as e:
        raise ConfigError(f"{name} is not a valid URL: {value!r}") from e
    if u.scheme not in ("https", "http") or not host or u.query or u.fragment:
        raise ConfigError(f"{name} must be an https:// URL, such as https://example.com")
    if u.scheme == "http" and not is_loopback(host):
        raise ConfigError(f"{name} must use https:// (plain http only works for localhost)")
    return value.rstrip("/")


def is_loopback(host: str | None) -> bool:
    """This machine only (no host at all counts too)."""
    if not host or host == "localhost":
        return True
    try:
        return ipaddress.ip_address(host.strip("[]")).is_loopback
    except ValueError:
        return False


@dataclass(frozen=True)
class OidcSettings:
    """Single sign-on with an OpenID Connect provider (AUTH=oidc)."""

    issuer: str
    client_id: str
    client_secret: str | None
    public_url: str  # where people open Chordlark; the provider sends them back to it
    scopes: str = "openid email profile"
    allowed_emails: tuple[str, ...] = ()  # addresses, or @domain for a whole domain
    allowed_groups: tuple[str, ...] = ()
    groups_claim: str = "groups"
    provider_name: str | None = None  # for the button: "Sign in with <name>"
    trust_unverified_emails: bool = False

    @property
    def redirect_uri(self) -> str:
        return self.public_url + "/api/auth/callback"

    @classmethod
    def from_env(cls) -> OidcSettings:
        missing = [n for n in ("OIDC_ISSUER", "OIDC_CLIENT_ID", "PUBLIC_URL")
                   if not os.environ.get(n, "").strip()]  # fmt: skip
        if missing:
            raise ConfigError(f"AUTH=oidc needs {', '.join(missing)}")
        scopes = " ".join(os.environ.get("OIDC_SCOPES", "openid email profile").split())
        if "openid" not in scopes.split():
            raise ConfigError("OIDC_SCOPES must include openid")
        emails = tuple(e.lower() for e in _list("OIDC_ALLOWED_EMAILS"))
        for e in emails:
            if "@" not in e or e.count("@") > 1:
                raise ConfigError(f"OIDC_ALLOWED_EMAILS: {e!r} is not an email address or "
                                  "@domain")  # fmt: skip
        return cls(
            issuer=_url("OIDC_ISSUER", os.environ["OIDC_ISSUER"].strip()),
            client_id=os.environ["OIDC_CLIENT_ID"].strip(),
            client_secret=os.environ.get("OIDC_CLIENT_SECRET") or None,
            public_url=_url("PUBLIC_URL", os.environ["PUBLIC_URL"].strip()),
            scopes=scopes,
            allowed_emails=emails,
            allowed_groups=_list("OIDC_ALLOWED_GROUPS"),
            groups_claim=os.environ.get("OIDC_GROUPS_CLAIM", "").strip() or "groups",
            provider_name=os.environ.get("OIDC_PROVIDER_NAME", "").strip()[:40] or None,
            trust_unverified_emails=_bool("OIDC_TRUST_UNVERIFIED_EMAILS", False),
        )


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
    auth: str = "password"  # password | none | oidc
    app_password: str | None = None
    oidc: OidcSettings | None = None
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
        if auth not in ("password", "none", "oidc"):
            raise ConfigError("AUTH must be 'password', 'oidc' or 'none'")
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
            oidc=OidcSettings.from_env() if auth == "oidc" else None,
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
