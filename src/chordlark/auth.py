"""Login: one password, or single sign-on; a session cookie, CSRF protection and a login rate
limit (plan §7.6).

With AUTH=password everyone who knows the password is the one built-in user. With AUTH=oidc each
person signs in at an OpenID Connect provider and has their own songs (see oidc.py and
users.py). With AUTH=none there is no login (for running behind a proxy that authenticates), but
the CSRF check still applies.
"""

from __future__ import annotations

import hashlib
import hmac
import logging
import secrets
import threading
import time
from collections import deque
from datetime import UTC, datetime, timedelta

from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError
from fastapi import HTTPException, Request, Response

from .config import ConfigError, Settings, is_loopback
from .db import Database, now
from .oidc import OidcClient, Pending, SignInError, allowed
from .users import LOCAL, LOCAL_ID, User, get_user, sign_in

log = logging.getLogger("chordlark")

SESSION_COOKIE = "chordlark_session"
CSRF_COOKIE = "chordlark_csrf"
SIGN_IN_COOKIE = "chordlark_sign_in"  # the secrets of a single sign-on on its way
SIGN_IN_PATH = "/api/auth"
CSRF_HEADER = "x-csrf-token"
SESSION_DAYS = 30
SAFE_METHODS = {"GET", "HEAD", "OPTIONS"}
CSRF_MESSAGE = "This request was blocked for your safety. Reload the page."

_hasher = PasswordHasher()


def _hash_token(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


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
        self.oidc: OidcClient | None = None
        if self.mode == "password":
            self._init_password()
            # Sessions from single sign-on are not valid with a password, and the other way round.
            self.db.execute("DELETE FROM sessions WHERE user_id != ?", (LOCAL_ID,))
        elif self.mode == "oidc":
            assert settings.oidc is not None
            self.oidc = OidcClient(settings.oidc)
            self.db.execute("DELETE FROM sessions WHERE user_id = ?", (LOCAL_ID,))
            if not settings.oidc.allowed_emails and not settings.oidc.allowed_groups:
                log.warning(
                    "Anyone who can sign in at %s can use Chordlark. Set OIDC_ALLOWED_EMAILS or "
                    "OIDC_ALLOWED_GROUPS, or limit who may use the app at the provider.",
                    settings.oidc.issuer,
                )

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
        """The CSRF token for someone not logged in (the login form, or AUTH=none)."""
        token = request.cookies.get(CSRF_COOKIE)
        if not token or len(token) < 20:
            token = secrets.token_urlsafe(24)
            self._set_cookie(response, request, CSRF_COOKIE, token, False, None)
        return token

    def csrf_token(self, request: Request, response: Response, sess: dict | None) -> str:
        """The CSRF token the page should send. With a session, that is the session's own; the
        cookie is put back to match when the browser lost or replaced it (a browser forgets
        cookies without an expiry when it restarts, but keeps the 30-day session cookie)."""
        if sess is None:
            return self.ensure_csrf_cookie(request, response)
        token = sess["csrf_token"]
        if request.cookies.get(CSRF_COOKIE) != token:
            self._set_cookie(response, request, CSRF_COOKIE, token, False, SESSION_DAYS * 86400)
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

    def user(self, request: Request) -> User | None:
        """Who is signed in, if anyone."""
        if self.mode == "none":
            return LOCAL
        return self._user_of(self.session(request))

    def _user_of(self, sess: dict | None) -> User | None:
        if sess is None:
            return None
        if self.mode == "password":
            return LOCAL if sess["user_id"] == LOCAL_ID else None
        return get_user(self.db, sess["user_id"]) if sess["user_id"] != LOCAL_ID else None

    def is_authenticated(self, request: Request) -> bool:
        return self.user(request) is not None

    def _start_session(self, request: Request, response: Response, user_id: str) -> None:
        token = secrets.token_urlsafe(32)
        # A new CSRF token for every session, kept as long as the session.
        csrf = secrets.token_urlsafe(24)
        self._set_cookie(response, request, CSRF_COOKIE, csrf, False, SESSION_DAYS * 86400)
        expires = datetime.now(UTC) + timedelta(days=SESSION_DAYS)
        self.db.execute(
            "INSERT INTO sessions (token_hash, csrf_token, created_at, expires_at, user_id) "
            "VALUES (?, ?, ?, ?, ?)",
            (_hash_token(token), csrf, now(),
             expires.isoformat(timespec="milliseconds").replace("+00:00", "Z"), user_id),
        )  # fmt: skip
        self.db.execute("DELETE FROM sessions WHERE expires_at <= ?", (now(),))
        self._set_cookie(response, request, SESSION_COOKIE, token, True, SESSION_DAYS * 86400)

    def login(self, request: Request, response: Response, password: str) -> None:
        client = request.client.host if request.client else "unknown"
        if self.limiter.blocked(client):
            raise HTTPException(429, "Too many tries. Wait a minute and try again.")
        stored = self.db.get_setting("password_hash")
        if not stored or not self._verify(stored, password):
            self.limiter.fail(client)
            raise HTTPException(401, "That password is not right.")
        self.limiter.reset(client)
        self._start_session(request, response, LOCAL_ID)

    # -- single sign-on --

    def start_sign_in(self, request: Request, response: Response) -> str:
        """Where to send the browser to sign in; remembers the sign-in's secrets in a cookie."""
        assert self.oidc is not None
        pending = Pending.new()
        url = self.oidc.authorize_url(pending)
        response.set_cookie(SIGN_IN_COOKIE, pending.cookie(), max_age=600, httponly=True,
                            samesite="lax", secure=self._secure(request), path=SIGN_IN_PATH)
        return url

    @staticmethod
    def log_sign_in_error(e: SignInError) -> None:
        log.warning("single sign-on failed (%s): %s", e.code, e)

    def finish_sign_in(self, request: Request, response: Response) -> str | None:
        """Finish a sign-in the provider sent the browser back from. Returns None when signed
        in, or why not: denied (not allowed, or said no at the provider), expired or failed."""
        assert self.oidc is not None and self.settings.oidc is not None
        response.delete_cookie(SIGN_IN_COOKIE, path=SIGN_IN_PATH)
        pending = Pending.from_cookie(request.cookies.get(SIGN_IN_COOKIE))
        params = {k: v[:4000] for k, v in request.query_params.items()}
        try:
            who = self.oidc.finish(pending, params)
        except SignInError as e:
            self.log_sign_in_error(e)
            return e.code
        if not allowed(self.settings.oidc, who):
            log.warning("single sign-on: %s (%s) is not on the allowlist%s", who.email or "-",
                        who.subject, "" if who.email_verified or not who.email
                        else "; the provider did not say the email address is verified")
            return "denied"
        user = sign_in(self.db, who.issuer, who.subject, who.email, who.name)
        self._start_session(request, response, user.id)
        return None

    def logout(self, request: Request, response: Response) -> None:
        token = request.cookies.get(SESSION_COOKIE)
        if token:
            self.db.execute("DELETE FROM sessions WHERE token_hash = ?", (_hash_token(token),))
        response.delete_cookie(SESSION_COOKIE, path="/")

    # -- checks for every API request --

    def check(self, request: Request) -> User:
        """Who is signed in. 401 if nobody; 403 if a state-changing request lacks the CSRF
        token."""
        sess = None
        user = LOCAL
        if self.mode != "none":
            sess = self.session(request)
            found = self._user_of(sess)
            if sess is None or found is None:
                raise HTTPException(401, "Please log in.")
            user = found
        if request.method not in SAFE_METHODS:
            # With a session, its own token (kept on the server) is what counts; without one
            # (AUTH=none), the header must repeat the cookie.
            header = request.headers.get(CSRF_HEADER, "")
            expected = sess["csrf_token"] if sess else request.cookies.get(CSRF_COOKIE, "")
            if not header or not expected or not hmac.compare_digest(header, expected):
                raise HTTPException(403, CSRF_MESSAGE)
        return user


def check_bind(settings: Settings, host: str | None) -> None:
    """Refuse AUTH=none on a non-loopback address unless I_HAVE_A_PROXY=true."""
    if settings.auth == "none" and not is_loopback(host) and not settings.i_have_a_proxy:
        raise ConfigError(
            f"AUTH=none would let anyone who can reach {host} use the app. Bind to 127.0.0.1, "
            "set APP_PASSWORD, or set I_HAVE_A_PROXY=true if a proxy in front asks for a login."
        )
