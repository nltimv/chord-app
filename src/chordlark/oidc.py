"""Single sign-on with OpenID Connect (AUTH=oidc): the authorization code flow with PKCE.

1. ``/api/auth/login`` sends the browser to the provider with a random ``state``, ``nonce`` and
   PKCE challenge; the three secrets stay in a short-lived, HTTP-only cookie in that browser.
2. The provider sends the browser back to ``/api/auth/callback`` with a code. The state must
   match the cookie's (so nobody can sign you in as them), the code is exchanged for tokens with
   the PKCE verifier (and the client secret, if there is one), and the ID token is checked: the
   provider's signature (asymmetric keys only), issuer, audience, expiry and nonce.
3. Who signed in may use Chordlark if no allowlist is set, or if their verified email address or
   one of their groups is on it.

The provider is only contacted while someone signs in: its discovery document and keys are
fetched then (and kept for an hour), never at startup.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import logging
import secrets
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Callable
from dataclasses import dataclass, field

import jwt

from . import __version__
from .config import OidcSettings, is_loopback

log = logging.getLogger("chordlark")

CACHE_S = 3600  # how long the discovery document and the keys are kept
TIMEOUT_S = 10
MAX_RESPONSE = 1024 * 1024
LEEWAY_S = 60  # clock difference allowed when checking token times
# Asymmetric signatures only: never "none", and never HMAC with the client secret.
ALGORITHMS = ["RS256", "RS384", "RS512", "PS256", "PS384", "PS512", "ES256", "ES384", "ES512",
              "EdDSA"]  # fmt: skip
# Say who is asking: a proxy in front of the provider may turn away urllib's own
# "Python-urllib/3.x" (Cloudflare's Browser Integrity Check does, with error 1010).
USER_AGENT = f"Chordlark/{__version__} (+https://github.com/nltimv/chord-app)"


class SignInError(Exception):
    """Signing in failed. ``code`` is what the sign-in page is told (denied, expired or failed);
    the message is for the log only, as it may carry the provider's words."""

    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


# fetch(url, form) -> JSON object; form data makes it a POST. Replaceable in tests.
Fetch = Callable[[str, dict | None, dict | None], dict]


def http_fetch(url: str, form: dict | None = None, headers: dict | None = None) -> dict:
    data = urllib.parse.urlencode(form).encode() if form is not None else None
    req = urllib.request.Request(url, data=data, headers={"Accept": "application/json",
                                                          "User-Agent": USER_AGENT,
                                                          **(headers or {})})  # fmt: skip
    try:
        with urllib.request.urlopen(req, timeout=TIMEOUT_S) as r:  # noqa: S310 (https, checked)
            body = r.read(MAX_RESPONSE + 1)
    except urllib.error.HTTPError as e:
        detail = e.read(2000).decode("utf-8", "replace")
        raise SignInError("failed", f"{url} answered {e.code}: {detail}") from e
    except (urllib.error.URLError, TimeoutError, OSError) as e:
        raise SignInError("failed", f"could not reach {url}: {e}") from e
    if len(body) > MAX_RESPONSE:
        raise SignInError("failed", f"{url} sent more than {MAX_RESPONSE} bytes")
    try:
        out = json.loads(body)
    except ValueError as e:
        raise SignInError("failed", f"{url} did not send JSON") from e
    if not isinstance(out, dict):
        raise SignInError("failed", f"{url} did not send a JSON object")
    return out


def _b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


@dataclass
class Pending:
    """A sign-in on its way: the secrets kept in the browser's cookie until it comes back."""

    state: str
    nonce: str
    verifier: str
    started: float

    @classmethod
    def new(cls) -> Pending:
        return cls(secrets.token_urlsafe(24), secrets.token_urlsafe(24),
                   secrets.token_urlsafe(48), time.time())  # fmt: skip

    @property
    def challenge(self) -> str:
        return _b64(hashlib.sha256(self.verifier.encode()).digest())

    def cookie(self) -> str:
        return _b64(json.dumps([self.state, self.nonce, self.verifier, self.started]).encode())

    @classmethod
    def from_cookie(cls, value: str | None) -> Pending | None:
        if not value or len(value) > 1000:
            return None
        try:
            state, nonce, verifier, started = json.loads(
                base64.urlsafe_b64decode(value + "=" * (-len(value) % 4)))
            return cls(str(state), str(nonce), str(verifier), float(started))
        except (ValueError, TypeError):
            return None


@dataclass
class Identity:
    issuer: str
    subject: str
    email: str | None
    email_verified: bool
    name: str | None
    groups: list[str] = field(default_factory=list)


class OidcClient:
    def __init__(self, settings: OidcSettings, fetch: Fetch = http_fetch):
        self.settings = settings
        self.fetch = fetch
        self._lock = threading.Lock()
        self._meta: tuple[float, dict] | None = None
        self._keys: tuple[float, dict[str | None, jwt.PyJWK]] | None = None

    # -- the provider's discovery document and keys --

    def metadata(self) -> dict:
        with self._lock:
            if self._meta and time.monotonic() - self._meta[0] < CACHE_S:
                return self._meta[1]
        url = self.settings.issuer + "/.well-known/openid-configuration"
        meta = self.fetch(url, None, None)
        if meta.get("issuer", "").rstrip("/") != self.settings.issuer:
            raise SignInError("failed", f"the discovery document at {url} is for issuer "
                                        f"{meta.get('issuer')!r}, not {self.settings.issuer!r}")
        for k in ("authorization_endpoint", "token_endpoint", "jwks_uri", "userinfo_endpoint"):
            v = meta.get(k)
            if v is None and k == "userinfo_endpoint":
                continue
            if not isinstance(v, str) or not _secure_url(v):
                raise SignInError("failed", f"the discovery document has no valid {k} (an https:// "
                                            f"address, or http:// on this machine): {v!r}")
        with self._lock:
            self._meta = (time.monotonic(), meta)
        return meta

    def _jwk_set(self, refresh: bool = False) -> dict[str | None, jwt.PyJWK]:
        with self._lock:
            if (not refresh and self._keys
                    and time.monotonic() - self._keys[0] < CACHE_S):  # fmt: skip
                return self._keys[1]
        raw = self.fetch(self.metadata()["jwks_uri"], None, None)
        keys: dict[str | None, jwt.PyJWK] = {}
        for k in raw.get("keys", []) if isinstance(raw.get("keys"), list) else []:
            if not isinstance(k, dict) or k.get("use", "sig") != "sig":
                continue
            try:
                keys[k.get("kid")] = jwt.PyJWK(k)
            except (jwt.PyJWKError, jwt.InvalidKeyError):
                continue  # a key type or algorithm this can't use
        with self._lock:
            self._keys = (time.monotonic(), keys)
        return keys

    def _key_for(self, token: str) -> tuple[jwt.PyJWK, str]:
        try:
            header = jwt.get_unverified_header(token)
        except jwt.InvalidTokenError as e:
            raise SignInError("failed", f"the ID token is not a JWT: {e}") from e
        alg = header.get("alg")
        if alg not in ALGORITHMS:
            raise SignInError("failed", f"the ID token is signed with {alg!r}: not allowed")
        kid = header.get("kid")
        for refresh in (False, True):  # a key not seen before: the provider may have rotated
            keys = self._jwk_set(refresh)
            if kid in keys:
                return keys[kid], alg
            if kid is None and len(keys) == 1:
                return next(iter(keys.values())), alg
        raise SignInError("failed", f"the provider has no signing key {kid!r}")

    # -- the flow --

    def authorize_url(self, pending: Pending) -> str:
        meta = self.metadata()
        params = {
            "response_type": "code",
            "client_id": self.settings.client_id,
            "redirect_uri": self.settings.redirect_uri,
            "scope": self.settings.scopes,
            "state": pending.state,
            "nonce": pending.nonce,
            "code_challenge": pending.challenge,
            "code_challenge_method": "S256",
        }
        sep = "&" if "?" in meta["authorization_endpoint"] else "?"
        return meta["authorization_endpoint"] + sep + urllib.parse.urlencode(params)

    def finish(self, pending: Pending | None, params: dict[str, str]) -> Identity:
        """Check what the provider sent the browser back with, exchange the code, check the ID
        token and return who signed in."""
        if pending is None or time.time() - pending.started > 600:
            raise SignInError("expired", "no sign-in was started in this browser, or it took "
                                         "more than 10 minutes")
        if not hmac.compare_digest(params.get("state", ""), pending.state):
            raise SignInError("expired", "the state does not match this browser's sign-in")
        if "error" in params:
            code = "denied" if params["error"] == "access_denied" else "failed"
            raise SignInError(code, f"the provider said {params['error']}: "
                                    f"{params.get('error_description', '')}")
        code = params.get("code")
        if not code:
            raise SignInError("failed", "the provider sent no code")
        meta = self.metadata()
        form = {"grant_type": "authorization_code", "code": code,
                "redirect_uri": self.settings.redirect_uri, "code_verifier": pending.verifier}
        headers = {}
        if self.settings.client_secret:
            # client_secret_basic, unless the provider only takes client_secret_post.
            methods = meta.get("token_endpoint_auth_methods_supported") or ["client_secret_basic"]
            if "client_secret_basic" in methods:
                pair = (f"{urllib.parse.quote(self.settings.client_id, safe='')}:"
                        f"{urllib.parse.quote(self.settings.client_secret, safe='')}")
                headers["Authorization"] = "Basic " + base64.b64encode(pair.encode()).decode()
            else:
                form |= {"client_id": self.settings.client_id,
                         "client_secret": self.settings.client_secret}
        else:
            form["client_id"] = self.settings.client_id
        tokens = self.fetch(meta["token_endpoint"], form, headers)
        id_token = tokens.get("id_token")
        if not isinstance(id_token, str):
            raise SignInError("failed", "the provider sent no ID token")
        claims = self.check_id_token(id_token, pending.nonce)
        access = tokens.get("access_token")
        if (meta.get("userinfo_endpoint") and isinstance(access, str)
                and not ({"email", "name", self.settings.groups_claim} <= claims.keys())):
            claims = self._with_userinfo(meta["userinfo_endpoint"], access, claims)
        return _identity(claims, self.settings.groups_claim)

    def check_id_token(self, token: str, nonce: str) -> dict:
        key, alg = self._key_for(token)
        try:
            claims = jwt.decode(
                token, key=key, algorithms=[alg], audience=self.settings.client_id,
                issuer=self._issuer_claim(), leeway=LEEWAY_S,
                options={"require": ["iss", "sub", "aud", "exp", "iat"]},
            )  # fmt: skip
        except jwt.InvalidTokenError as e:
            raise SignInError("failed", f"the ID token is not valid: {e}") from e
        aud = claims.get("aud")
        if isinstance(aud, list) and len(aud) > 1 and claims.get("azp") != self.settings.client_id:
            raise SignInError("failed", "the ID token is for several clients, not this one")
        if not hmac.compare_digest(str(claims.get("nonce", "")), nonce):
            raise SignInError("failed", "the ID token's nonce does not match")
        return claims

    def _issuer_claim(self) -> str:
        """The issuer exactly as the provider writes it (with or without the final slash)."""
        return self.metadata().get("issuer", self.settings.issuer)

    def _with_userinfo(self, url: str, access_token: str, claims: dict) -> dict:
        try:
            info = self.fetch(url, None, {"Authorization": f"Bearer {access_token}"})
        except SignInError as e:
            log.warning("single sign-on: could not read the user's details: %s", e)
            return claims
        if info.get("sub") != claims["sub"]:
            log.warning("single sign-on: the user details are for someone else; ignored")
            return claims
        return {**info, **claims}  # what the signed ID token says wins


def _secure_url(url: str) -> bool:
    """https, or plain http to this machine only (for a provider run locally)."""
    try:
        parts = urllib.parse.urlsplit(url)
    except ValueError:
        return False
    if parts.scheme == "https" and parts.hostname:
        return True
    return parts.scheme == "http" and bool(parts.hostname) and is_loopback(parts.hostname)


def _identity(claims: dict, groups_claim: str) -> Identity:
    def text(v, limit: int = 200) -> str | None:
        return v.strip()[:limit] or None if isinstance(v, str) else None

    groups = claims.get(groups_claim, [])
    if isinstance(groups, str):
        groups = [groups]
    verified = claims.get("email_verified")
    return Identity(
        issuer=str(claims["iss"]),
        subject=str(claims["sub"]),
        email=text(claims.get("email"), 320),
        email_verified=verified is True or verified == "true",
        name=text(claims.get("name")) or text(claims.get("preferred_username")),
        groups=[g for g in groups if isinstance(g, str)] if isinstance(groups, list) else [],
    )


def allowed(settings: OidcSettings, who: Identity) -> bool:
    """May this person use Chordlark? Anyone the provider signs in, unless there's an allowlist:
    then their verified email address (or its @domain), or one of their groups, must be on it."""
    if not settings.allowed_emails and not settings.allowed_groups:
        return True
    if who.email and (who.email_verified or settings.trust_unverified_emails):
        email = who.email.lower()
        domain = "@" + email.rsplit("@", 1)[-1]
        if email in settings.allowed_emails or domain in settings.allowed_emails:
            return True
    return any(g in settings.allowed_groups for g in who.groups)
