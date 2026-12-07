"""Login: one password, a session cookie, CSRF protection and a login rate limit (plan §7.6).

With AUTH=none there is no login (for running behind a proxy that authenticates), but the CSRF
check still applies.
"""

from __future__ import annotations

import hashlib
import hmac
import ipaddress
import secrets
import threading
import time
from collections import deque
from datetime import UTC, datetime, timedelta

from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError
from fastapi import HTTPException, Request, Response

from .config import ConfigError, Settings
from .db import Database, now

SESSION_COOKIE = "chordlark_session"
CSRF_COOKIE = "chordlark_csrf"
CSRF_HEADER = "x-csrf-token"
SESSION_DAYS = 30
SAFE_METHODS = {"GET", "HEAD", "OPTIONS"}
CSRF_MESSAGE = "This request was blocked for your safety. Reload the page."

_hasher = PasswordHasher()


def _hash_token(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def is_loopback(host: str | None) -> bool:
    if not host:
        return True
    if host == "localhost":
        return True
    try:
        return ipaddress.ip_address(host.strip("[]")).is_loopback
    except ValueError:
        return False


class RateLimiter:
    """Failed logins per client: at most ``per_minute`` a minute and ``per_hour`` an hour."""

    def __init__(self, per_minute: int = 5, per_hour: int = 30, global_per_hour: int = 300):
        self.per_minute = per_minute
        self.per_hour = per_hour
        self.global_per_hour = global_per_hour
        self._lock = threading.Lock()
        self._fails: dict[str, deque[float]] = {}
        self._global: deque[float] = deque()

    def _prune(self, q: deque[float], t: float) -> None:
        while q and q[0] < t - 3600:
            q.popleft()

    def blocked(self, client: str) -> bool:
        t = time.monotonic()
        with self._lock:
            self._prune(self._global, t)
            if len(self._global) >= self.global_per_hour:
                return True
            q = self._fails.get(client)
            if not q:
                return False
            self._prune(q, t)
            recent = sum(1 for x in q if x > t - 60)
            return recent >= self.per_minute or len(q) >= self.per_hour

    def fail(self, client: str) -> None:
        t = time.monotonic()
        with self._lock:
            self._fails.setdefault(client, deque()).append(t)
            self._global.append(t)
            if len(self._fails) > 10_000:  # keep memory bounded
                self._fails.clear()

    def reset(self, client: str) -> None:
        with self._lock:
            self._fails.pop(client, None)


class Auth:
    def __init__(self, settings: Settings, db: Database):
        self.settings = settings
        self.db = db
        self.mode = settings.auth
        self.limiter = RateLimiter()
        if self.mode == "password":
            self._init_password()

    def _init_password(self) -> None:
        """Store APP_PASSWORD as an argon2 hash; the plain password is never stored."""
        stored = self.db.get_setting("password_hash")
        pw = self.settings.app_password
        if pw:
            if len(pw) < 8:
                raise ConfigError("APP_PASSWORD must be at least 8 characters long")
            if not stored or not self._verify(stored, pw):
                self.db.set_setting("password_hash", _hasher.hash(pw))
                # A new password logs everyone out.
                self.db.execute("DELETE FROM sessions")
        elif not stored:
            raise ConfigError(
                "Set APP_PASSWORD (at least 8 characters), or AUTH=none behind a proxy that "
                "already asks for a login"
            )

    @staticmethod
    def _verify(hashed: str, pw: str) -> bool:
        try:
            return _hasher.verify(hashed, pw)
        except (VerificationError, InvalidHashError):
            return False

    # -- cookies --

    def _secure(self, request: Request) -> bool:
        if self.settings.secure_cookies == "true":
            return True
        if self.settings.secure_cookies == "false":
            return False
        return request.url.scheme == "https"

    def _set_cookie(self, response: Response, request: Request, name: str, value: str,
                    http_only: bool, max_age: int | None) -> None:
        response.set_cookie(
            name, value, max_age=max_age, httponly=http_only, samesite="lax",
            secure=self._secure(request), path="/",
        )  # fmt: skip

    def ensure_csrf_cookie(self, request: Request, response: Response) -> str:
        token = request.cookies.get(CSRF_COOKIE)
        if not token or len(token) < 20:
            token = secrets.token_urlsafe(24)
            self._set_cookie(response, request, CSRF_COOKIE, token, False, None)
        return token

    # -- sessions --

    def session(self, request: Request) -> dict | None:
        token = request.cookies.get(SESSION_COOKIE)
        if not token:
            return None
        row = self.db.one(
            "SELECT * FROM sessions WHERE token_hash = ? AND expires_at > ?",
            (_hash_token(token), now()),
        )
        return dict(row) if row else None

    def is_authenticated(self, request: Request) -> bool:
        return self.mode == "none" or self.session(request) is not None

    def login(self, request: Request, response: Response, password: str) -> None:
        client = request.client.host if request.client else "unknown"
        if self.limiter.blocked(client):
            raise HTTPException(429, "Too many tries. Wait a minute and try again.")
        stored = self.db.get_setting("password_hash")
        if not stored or not self._verify(stored, password):
            self.limiter.fail(client)
            raise HTTPException(401, "That password is not right.")
        self.limiter.reset(client)
        token = secrets.token_urlsafe(32)
        csrf = self.ensure_csrf_cookie(request, response)
        expires = datetime.now(UTC) + timedelta(days=SESSION_DAYS)
        self.db.execute(
            "INSERT INTO sessions (token_hash, csrf_token, created_at, expires_at) "
            "VALUES (?, ?, ?, ?)",
            (_hash_token(token), csrf, now(),
             expires.isoformat(timespec="milliseconds").replace("+00:00", "Z")),
        )  # fmt: skip
        self.db.execute("DELETE FROM sessions WHERE expires_at <= ?", (now(),))
        self._set_cookie(response, request, SESSION_COOKIE, token, True, SESSION_DAYS * 86400)

    def logout(self, request: Request, response: Response) -> None:
        token = request.cookies.get(SESSION_COOKIE)
        if token:
            self.db.execute("DELETE FROM sessions WHERE token_hash = ?", (_hash_token(token),))
        response.delete_cookie(SESSION_COOKIE, path="/")

    # -- checks for every API request --

    def check(self, request: Request) -> None:
        """401 if not logged in; 403 if a state-changing request lacks the CSRF token."""
        sess = None
        if self.mode == "password":
            sess = self.session(request)
            if sess is None:
                raise HTTPException(401, "Please log in.")
        if request.method not in SAFE_METHODS:
            header = request.headers.get(CSRF_HEADER, "")
            cookie = request.cookies.get(CSRF_COOKIE, "")
            expected = sess["csrf_token"] if sess else cookie
            if not header or not expected or not hmac.compare_digest(header, expected):
                raise HTTPException(403, CSRF_MESSAGE)
            if cookie and not hmac.compare_digest(header, cookie):
                raise HTTPException(403, CSRF_MESSAGE)


def check_bind(settings: Settings, host: str | None) -> None:
    """Refuse AUTH=none on a non-loopback address unless I_HAVE_A_PROXY=true."""
    if settings.auth == "none" and not is_loopback(host) and not settings.i_have_a_proxy:
        raise ConfigError(
            f"AUTH=none would let anyone who can reach {host} use the app. Bind to 127.0.0.1, "
            "set APP_PASSWORD, or set I_HAVE_A_PROXY=true if a proxy in front asks for a login."
        )
