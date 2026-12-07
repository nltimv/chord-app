"""A stand-in OpenID Connect provider for the single sign-on tests: it answers the app's
requests (discovery, keys, token, user info) through ``fetch``, and plays the browser's visit to
its sign-in page with ``approve``."""

from __future__ import annotations

import base64
import hashlib
import json
import secrets
import time
from urllib.parse import parse_qs, urlsplit

import jwt
from cryptography.hazmat.primitives.asymmetric import rsa

from chordlark.oidc import SignInError

ISSUER = "https://id.example.test/realms/home"
CLIENT_ID = "chordlark"
CLIENT_SECRET = "s3cret with spaces & such"
PUBLIC_URL = "https://chords.example.test"


def _new_key():
    return rsa.generate_private_key(public_exponent=65537, key_size=2048)


class FakeProvider:
    def __init__(self):
        self.key = _new_key()
        self.kid = "k1"
        self.codes: dict[str, dict] = {}
        self.requests: list[str] = []
        self.token_requests: list[tuple[dict, dict]] = []
        # Changes to what the next ID token says or how it is signed (for failure tests).
        self.tamper: dict = {}
        self.sign_with = None  # (private key, kid, alg) instead of the published key
        self.userinfo: dict | None = None

    # -- what the app fetches --

    def fetch(self, url: str, form: dict | None, headers: dict | None) -> dict:
        self.requests.append(url)
        if url == ISSUER + "/.well-known/openid-configuration":
            return {
                "issuer": ISSUER,
                "authorization_endpoint": ISSUER + "/auth",
                "token_endpoint": ISSUER + "/token",
                "jwks_uri": ISSUER + "/certs",
                "userinfo_endpoint": ISSUER + "/userinfo",
                "token_endpoint_auth_methods_supported": ["client_secret_basic"],
            }
        if url == ISSUER + "/certs":
            jwk = json.loads(jwt.algorithms.RSAAlgorithm.to_jwk(self.key.public_key()))
            return {"keys": [jwk | {"kid": self.kid, "use": "sig", "alg": "RS256"}]}
        if url == ISSUER + "/token":
            return self._token(form or {}, headers or {})
        if url == ISSUER + "/userinfo":
            if self.userinfo is None:
                raise SignInError("failed", "no user info here")
            return self.userinfo
        raise SignInError("failed", f"unknown URL {url}")

    def _token(self, form: dict, headers: dict) -> dict:
        self.token_requests.append((form, headers))
        expected = "Basic " + base64.b64encode(
            b"chordlark:s3cret%20with%20spaces%20%26%20such").decode()
        if headers.get("Authorization") != expected:
            raise SignInError("failed", "token endpoint: wrong client credentials")
        grant = self.codes.pop(form.get("code", ""), None)
        if grant is None or form.get("grant_type") != "authorization_code":
            raise SignInError("failed", "token endpoint: invalid_grant")
        challenge = base64.urlsafe_b64encode(
            hashlib.sha256(form.get("code_verifier", "").encode()).digest()).rstrip(b"=").decode()
        back = form.get("redirect_uri")
        if challenge != grant["code_challenge"] or back != grant["redirect_uri"]:
            raise SignInError("failed", "token endpoint: PKCE or redirect URI mismatch")
        t = int(time.time())
        claims = {"iss": ISSUER, "sub": grant["sub"], "aud": CLIENT_ID, "iat": t, "exp": t + 300,
                  "nonce": grant["nonce"], **grant["claims"]}
        claims |= self.tamper
        claims = {k: v for k, v in claims.items() if v is not None}
        key, kid, alg = self.sign_with or (self.key, self.kid, "RS256")
        token = jwt.encode(claims, key, algorithm=alg, headers={"kid": kid})
        return {"access_token": secrets.token_urlsafe(16), "token_type": "Bearer",
                "id_token": token}

    # -- the browser at the provider's sign-in page --

    def approve(self, authorize_url: str, sub: str, **claims) -> dict:
        """Sign in as ``sub`` and give back what the provider would send the browser back
        with (code and state)."""
        q = {k: v[0] for k, v in parse_qs(urlsplit(authorize_url).query).items()}
        assert authorize_url.startswith(ISSUER + "/auth?")
        assert q["response_type"] == "code" and q["client_id"] == CLIENT_ID
        assert q["code_challenge_method"] == "S256"
        code = secrets.token_urlsafe(12)
        self.codes[code] = {"sub": sub, "claims": claims, **q}
        return {"code": code, "state": q["state"]}


def other_key():
    return _new_key()
