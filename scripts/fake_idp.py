"""A stand-in OpenID Connect provider, for the end-to-end tests and for trying single sign-on on
your own machine. NOT for real use: anyone can sign in as anyone, by typing a name.

    uv run python scripts/fake_idp.py --port 8098 --client-id chordlark \\
        --client-secret dev-secret --redirect-uri http://127.0.0.1:8080/api/auth/callback

and run Chordlark with:

    AUTH=oidc OIDC_ISSUER=http://127.0.0.1:8098 OIDC_CLIENT_ID=chordlark \\
    OIDC_CLIENT_SECRET=dev-secret PUBLIC_URL=http://127.0.0.1:8080 chordlark serve

Its sign-in page asks for a user name; the email address is <name>@example.test (verified),
and users whose name starts with "band-" are in the group "band". "Cancel" says no.
"""

from __future__ import annotations

import argparse
import base64
import hashlib
import html
import json
import secrets
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlencode, urlsplit

import jwt
from cryptography.hazmat.primitives.asymmetric import rsa


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    p.add_argument("--port", type=int, default=8098)
    p.add_argument("--client-id", default="chordlark")
    p.add_argument("--client-secret", default="dev-secret")
    p.add_argument("--redirect-uri", required=True)
    args = p.parse_args()

    issuer = f"http://127.0.0.1:{args.port}"
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    jwk = json.loads(jwt.algorithms.RSAAlgorithm.to_jwk(key.public_key()))
    codes: dict[str, dict] = {}
    tokens: dict[str, dict] = {}

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *a) -> None:  # quiet
            pass

        def _send(self, status: int, body: str | bytes, kind: str = "application/json",
                  headers: dict | None = None) -> None:  # fmt: skip
            data = body.encode() if isinstance(body, str) else body
            self.send_response(status)
            self.send_header("Content-Type", kind)
            self.send_header("Content-Length", str(len(data)))
            for k, v in (headers or {}).items():
                self.send_header(k, v)
            self.end_headers()
            self.wfile.write(data)

        def _json(self, obj: dict, status: int = 200) -> None:
            self._send(status, json.dumps(obj))

        def _form(self) -> dict[str, str]:
            n = int(self.headers.get("Content-Length") or 0)
            return {k: v[0] for k, v in parse_qs(self.rfile.read(n).decode()).items()}

        def do_GET(self) -> None:
            url = urlsplit(self.path)
            q = {k: v[0] for k, v in parse_qs(url.query).items()}
            if url.path == "/.well-known/openid-configuration":
                return self._json({
                    "issuer": issuer,
                    "authorization_endpoint": issuer + "/auth",
                    "token_endpoint": issuer + "/token",
                    "jwks_uri": issuer + "/certs",
                    "userinfo_endpoint": issuer + "/userinfo",
                    "token_endpoint_auth_methods_supported": ["client_secret_basic"],
                })  # fmt: skip
            if url.path == "/certs":
                return self._json({"keys": [jwk | {"kid": "dev", "use": "sig", "alg": "RS256"}]})
            if url.path == "/auth":
                known = (q.get("client_id"), q.get("redirect_uri"))
                if known != (args.client_id, args.redirect_uri):
                    return self._send(400, "Unknown client or redirect URI", "text/plain")
                hidden = "".join(
                    f'<input type="hidden" name="{html.escape(k)}" value="{html.escape(v)}">'
                    for k, v in q.items())
                return self._send(200, f"""<!doctype html><title>Fake sign-in</title>
<h1>Fake sign-in (testing only)</h1>
<form method="post" action="/auth">{hidden}
<label>User name <input name="username" required autofocus></label>
<button name="answer" value="yes">Sign in</button>
<button name="answer" value="no" formnovalidate>Cancel</button></form>""", "text/html")
            if url.path == "/userinfo":
                auth = self.headers.get("Authorization", "")
                info = tokens.get(auth.removeprefix("Bearer "))
                return self._json(info) if info else self._json({"error": "invalid_token"}, 401)
            self._send(404, "Not found", "text/plain")

        def do_POST(self) -> None:
            url = urlsplit(self.path)
            form = self._form()
            if url.path == "/auth":
                back = form["redirect_uri"]
                if back != args.redirect_uri:
                    return self._send(400, "Unknown redirect URI", "text/plain")
                if form.get("answer") != "yes":
                    params = {"error": "access_denied", "state": form.get("state", "")}
                else:
                    code = secrets.token_urlsafe(16)
                    codes[code] = form
                    params = {"code": code, "state": form.get("state", "")}
                return self._send(303, "", "text/plain",
                                  {"Location": back + "?" + urlencode(params)})
            if url.path == "/token":
                pair = base64.b64decode(self.headers.get("Authorization", "Basic ")[6:] or b"")
                if pair.decode() != f"{args.client_id}:{args.client_secret}":
                    return self._json({"error": "invalid_client"}, 401)
                grant = codes.pop(form.get("code", ""), None)
                verifier = form.get("code_verifier", "")
                challenge = base64.urlsafe_b64encode(
                    hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
                if (grant is None or challenge != grant.get("code_challenge")
                        or form.get("redirect_uri") != grant["redirect_uri"]):  # fmt: skip
                    return self._json({"error": "invalid_grant"}, 400)
                name = grant["username"].strip()
                user = {"sub": "user-" + name.lower(), "name": name.title(),
                        "email": f"{name.lower()}@example.test", "email_verified": True,
                        "groups": ["band"] if name.lower().startswith("band-") else []}
                t = int(time.time())
                id_token = jwt.encode(
                    {"iss": issuer, "aud": args.client_id, "iat": t, "exp": t + 300,
                     "nonce": grant.get("nonce"), **user},
                    key, algorithm="RS256", headers={"kid": "dev"})
                access = secrets.token_urlsafe(16)
                tokens[access] = user
                return self._json({"access_token": access, "token_type": "Bearer",
                                   "id_token": id_token, "expires_in": 300})
            self._send(404, "Not found", "text/plain")

    print(f"Fake sign-in at {issuer} (testing only)", flush=True)
    ThreadingHTTPServer(("127.0.0.1", args.port), Handler).serve_forever()


if __name__ == "__main__":
    main()
