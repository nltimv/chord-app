"""Single sign-on (AUTH=oidc) and each user's own songs, with a stand-in provider."""

from __future__ import annotations

import io
import time
from urllib.parse import parse_qs, urlsplit

import jwt
import pytest
from fastapi.testclient import TestClient

from chordlark.api.app import API_ROUTERS
from chordlark.config import ConfigError, OidcSettings
from chordlark.db import now
from tests.conftest import do_login, upload
from tests.fake_idp import CLIENT_ID, CLIENT_SECRET, ISSUER, PUBLIC_URL, FakeProvider, other_key
from tests.test_api import analysed_song

ALICE = {"email": "alice@example.com", "email_verified": True, "name": "Alice",
         "groups": ["musicians"]}  # fmt: skip
BOB = {"email": "bob@example.org", "email_verified": True, "name": "Bob", "groups": []}


@pytest.fixture
def provider():
    return FakeProvider()


@pytest.fixture
def sso(settings, provider, monkeypatch):
    """make(**oidc_settings) -> the app, with clients from ``client(app)``."""
    from chordlark.api.app import create_app

    entered = []

    def make(**over):
        settings.auth = "oidc"
        settings.oidc = OidcSettings(issuer=ISSUER, client_id=CLIENT_ID,
                                     client_secret=CLIENT_SECRET, public_url=PUBLIC_URL,
                                     provider_name="Keycloak", **over)  # fmt: skip
        app = create_app(settings, host="127.0.0.1")
        app.state.auth.oidc.fetch = provider.fetch
        c = TestClient(app)  # runs the app's start-up (job runner); more clients share it
        c.__enter__()
        entered.append(c)
        return app

    yield make
    for c in entered:
        c.__exit__(None, None, None)


def sign_in(app, provider, sub: str, claims: dict, client: TestClient | None = None):
    """Sign in through the provider; returns the client and where the callback sent it."""
    c = client or TestClient(app)
    r = c.get("/api/auth/login", follow_redirects=False)
    assert r.status_code == 303, r.text
    back = provider.approve(r.headers["location"], sub, **claims)
    r = c.get("/api/auth/callback", params=back, follow_redirects=False)
    assert r.status_code == 303
    c.headers["x-csrf-token"] = c.get("/api/session").json()["csrf_token"]
    return c, r.headers["location"]


def test_sign_in_and_out(sso, provider):
    app = sso()
    c = TestClient(app)
    s = c.get("/api/session").json()
    assert s["authenticated"] is False and s["auth"] == "oidc" and s["provider_name"] == "Keycloak"
    assert c.get("/api/songs").status_code == 401

    r = c.get("/api/auth/login", follow_redirects=False)
    q = {k: v[0] for k, v in parse_qs(urlsplit(r.headers["location"]).query).items()}
    assert q["redirect_uri"] == PUBLIC_URL + "/api/auth/callback"
    assert q["scope"] == "openid email profile" and len(q["state"]) >= 20
    cookie = r.headers["set-cookie"]
    assert "chordlark_sign_in=" in cookie and "HttpOnly" in cookie and "Path=/api/auth" in cookie

    c, where = sign_in(app, provider, "alice-1", ALICE, c)
    assert where == "/"
    s = c.get("/api/session").json()
    assert s["authenticated"] is True
    assert s["user"] == {"name": "Alice", "email": "alice@example.com"}
    assert c.get("/api/songs").json()["songs"] == []
    # The code went to the token endpoint with the PKCE verifier and the client secret.
    form, headers = provider.token_requests[-1]
    assert form["code_verifier"] and "client_secret" not in form and "Authorization" in headers

    # A password can't be used.
    r = c.post("/api/login", json={"password": "whatever123"})
    assert r.status_code == 409

    assert c.post("/api/logout").status_code == 200
    assert c.get("/api/songs").status_code == 401
    assert c.get("/api/session").json()["user"] is None


def test_a_code_can_only_be_used_once_and_by_the_browser_that_asked(sso, provider):
    app = sso()
    victim = TestClient(app)
    attacker = TestClient(app)
    r = attacker.get("/api/auth/login", follow_redirects=False)
    back = provider.approve(r.headers["location"], "mallory", email="m@evil.test")
    # The attacker's code and state, opened in someone else's browser, sign nobody in.
    r = victim.get("/api/auth/callback", params=back, follow_redirects=False)
    assert r.headers["location"] == "/?signin=expired"
    assert victim.get("/api/session").json()["authenticated"] is False
    # Nor in a browser that started a sign-in of its own.
    victim.get("/api/auth/login", follow_redirects=False)
    r = victim.get("/api/auth/callback", params=back, follow_redirects=False)
    assert r.headers["location"] == "/?signin=expired"
    # The sign-in cookie is gone after the callback.
    assert "chordlark_sign_in=\"\"" in r.headers["set-cookie"] or "Max-Age=0" in r.headers[
        "set-cookie"]


@pytest.mark.parametrize(("change", "reason"), [
    ({"tamper": {"nonce": "something else"}}, "failed"),
    ({"tamper": {"aud": "another-app"}}, "failed"),
    ({"tamper": {"aud": [CLIENT_ID, "another-app"]}}, "failed"),  # no azp
    ({"tamper": {"iss": "https://evil.example.test"}}, "failed"),
    ({"tamper": {"exp": int(time.time()) - 3600}}, "failed"),
    ({"tamper": {"sub": None}}, "failed"),
    ({"sign_with": "unknown key"}, "failed"),
    ({"sign_with": "client secret"}, "failed"),  # HS256 with the secret: never accepted
    ({"error": "access_denied"}, "denied"),
    ({"error": "server_error"}, "failed"),
    ({"code": "made-up"}, "failed"),
])
def test_sign_in_problems(sso, provider, change, reason):
    app = sso()
    c = TestClient(app)
    if "tamper" in change:
        provider.tamper = change["tamper"]
    if change.get("sign_with") == "unknown key":
        provider.sign_with = (other_key(), "k9", "RS256")
    if change.get("sign_with") == "client secret":
        provider.sign_with = (CLIENT_SECRET.encode() * 2, "k1", "HS256")
    r = c.get("/api/auth/login", follow_redirects=False)
    back = provider.approve(r.headers["location"], "alice-1", **ALICE)
    if "error" in change:
        back = {"error": change["error"], "state": back["state"]}
    if "code" in change:
        back["code"] = change["code"]
    r = c.get("/api/auth/callback", params=back, follow_redirects=False)
    assert r.headers["location"] == f"/?signin={reason}"
    assert c.get("/api/session").json()["authenticated"] is False


def test_the_provider_being_down_is_a_plain_failure(sso, provider):
    from chordlark.oidc import SignInError

    app = sso()

    def down(url, form, headers):
        raise SignInError("failed", "could not reach the provider")

    app.state.auth.oidc.fetch = down
    r = TestClient(app).get("/api/auth/login", follow_redirects=False)
    assert r.status_code == 303 and r.headers["location"] == "/?signin=failed"


def test_requests_to_the_provider_say_they_come_from_chordlark(monkeypatch):
    # Cloudflare's Browser Integrity Check turns away urllib's own "Python-urllib/3.x".
    from chordlark import oidc

    sent = []

    def urlopen(req, timeout):
        sent.append(req)
        return io.BytesIO(b'{"issuer": "https://id.example.test/"}')

    monkeypatch.setattr(oidc.urllib.request, "urlopen", urlopen)
    out = oidc.http_fetch("https://id.example.test/token", {"code": "x"},
                          {"Authorization": "Basic abc"})  # fmt: skip
    assert out == {"issuer": "https://id.example.test/"}
    assert sent[0].get_header("User-agent").startswith("Chordlark/")
    assert sent[0].get_header("Authorization") == "Basic abc"
    assert sent[0].get_header("Accept") == "application/json"


@pytest.mark.parametrize(("allow", "claims", "ok"), [
    ({"allowed_emails": ("alice@example.com",)}, ALICE, True),
    ({"allowed_emails": ("ALICE@example.com",)}, ALICE | {"email": "Alice@Example.com"}, True),
    ({"allowed_emails": ("@example.com",)}, ALICE, True),
    ({"allowed_emails": ("@example.com",)}, BOB, False),
    ({"allowed_emails": ("alice@example.com",)}, ALICE | {"email_verified": False}, False),
    ({"allowed_emails": ("alice@example.com",), "trust_unverified_emails": True},
     ALICE | {"email_verified": None}, True),
    ({"allowed_groups": ("musicians",)}, ALICE, True),
    ({"allowed_groups": ("musicians",)}, BOB, False),
    ({"allowed_groups": ("musicians",), "allowed_emails": ("bob@example.org",)}, BOB, True),
])
def test_allowlists(sso, provider, allow, claims, ok):
    # (Settings lower-case the allowed addresses when they are read from the environment.)
    allow = {k: tuple(x.lower() for x in v) if k == "allowed_emails" else v
             for k, v in allow.items()}  # fmt: skip
    app = sso(**allow)
    c, where = sign_in(app, provider, "someone", claims)
    if ok:
        assert where == "/" and c.get("/api/session").json()["authenticated"]
    else:
        assert where == "/?signin=denied" and not c.get("/api/session").json()["authenticated"]
        assert app.state.db.one("SELECT COUNT(*) AS n FROM users")["n"] == 1  # only 'local'


def test_details_missing_from_the_id_token_come_from_the_user_info(sso, provider):
    app = sso(allowed_groups=("musicians",))
    provider.userinfo = {"sub": "alice-1", "email": "alice@example.com", "name": "Alice",
                         "groups": ["musicians"]}  # fmt: skip
    c, where = sign_in(app, provider, "alice-1", {})
    assert where == "/"
    assert c.get("/api/session").json()["user"]["name"] == "Alice"
    # User info for somebody else is ignored.
    provider.userinfo = {"sub": "bob-1", "groups": ["musicians"]}
    _, where = sign_in(app, provider, "carol-1", {})
    assert where == "/?signin=denied"


def test_signing_in_again_is_the_same_user(sso, provider, media_files):
    app = sso()
    a1, _ = sign_in(app, provider, "alice-1", ALICE)
    song = upload(a1, media_files["wav"]).json()
    a2, _ = sign_in(app, provider, "alice-1", ALICE | {"name": "Alice B."})
    assert [s["id"] for s in a2.get("/api/songs").json()["songs"]] == [song["id"]]
    assert a2.get("/api/session").json()["user"]["name"] == "Alice B."


# --------------------------------------------------------------------------------------------
# Each user's own songs


@pytest.fixture
def two_users(sso, provider, media_files, monkeypatch):
    app = sso()
    alice, _ = sign_in(app, provider, "alice-1", ALICE)
    bob, _ = sign_in(app, provider, "bob-1", BOB)
    return app, alice, bob


def test_users_only_see_their_own_songs(two_users, media_files):
    app, alice, bob = two_users
    song = analysed_song(alice, media_files)
    assert [s["id"] for s in alice.get("/api/songs").json()["songs"]] == [song["id"]]
    assert bob.get("/api/songs").json()["songs"] == []
    assert bob.get("/api/songs", params={"q": "My"}).json()["songs"] == []
    theirs = upload(bob, media_files["mp3"]).json()
    assert [s["id"] for s in bob.get("/api/songs").json()["songs"]] == [theirs["id"]]
    assert [s["id"] for s in alice.get("/api/songs").json()["songs"]] == [song["id"]]


def test_every_route_hides_other_users_songs(two_users, media_files, monkeypatch):
    """Every route that takes a song, analysis or import id answers 404 for someone else's."""
    import chordlark.youtube as yt

    app, alice, bob = two_users
    song = analysed_song(alice, media_files)
    analysis = alice.get(f"/api/songs/{song['id']}/analyses").json()["analyses"][0]
    app.state.db.execute(
        "INSERT INTO imports (id, url, state, progress, keep_video, created_at, owner_id) "
        "VALUES ('imp1', 'https://www.youtube.com/watch?v=x', 'done', 1, 0, ?, ?)",
        (now(), app.state.db.one("SELECT owner_id FROM songs")["owner_id"]),
    )
    monkeypatch.setattr(yt, "yt_dlp_available", lambda: True)
    app.state.settings.youtube_import = True

    ids = {"song_id": song["id"], "analysis_id": analysis["id"], "import_id": "imp1"}
    bodies = {
        ("POST", "/api/songs/{song_id}/analyses"): {},
        ("PATCH", "/api/songs/{song_id}"): {"title": "Mine now"},
        ("PUT", "/api/songs/{song_id}/chords/checked"): {"checked": True},
        ("PUT", "/api/songs/{song_id}/chords"): {},
    }
    tried = []
    for route in (r for router in API_ROUTERS for r in router.routes):
        path = "/api" + route.path
        if not any("{" + k + "}" in path for k in ids):
            continue
        for method in sorted(route.methods - {"HEAD"}):
            url = path.format(**ids)
            r = bob.request(method, url, json=bodies.get((method, path)),
                            headers={"If-Match": "0"})  # fmt: skip
            assert r.status_code == 404, (method, path, r.status_code, r.text)
            tried.append((method, path))
    assert len(tried) >= 16, tried
    # Nothing of Alice's changed.
    after = alice.get(f"/api/songs/{song['id']}").json()
    assert after["title"] == song["title"]
    assert alice.get(f"/api/songs/{song['id']}/chords").json()["checked"] is False
    assert alice.get(f"/api/songs/{song['id']}/audio").status_code == 200
    assert alice.get("/api/imports/imp1").status_code == 200


# --------------------------------------------------------------------------------------------
# Moving from a password to single sign-on and back


def test_the_first_user_takes_over_the_songs_from_before(make_client, settings, provider,
                                                         media_files):  # fmt: skip
    from chordlark.api.app import create_app

    before = make_client()  # password login
    song = upload(before, media_files["wav"]).json()
    stale_session = dict(before.cookies)

    settings.auth = "oidc"
    settings.oidc = OidcSettings(issuer=ISSUER, client_id=CLIENT_ID, client_secret=CLIENT_SECRET,
                                 public_url=PUBLIC_URL)  # fmt: skip
    app = create_app(settings, host="127.0.0.1", start_jobs=False)
    app.state.auth.oidc.fetch = provider.fetch
    # The password session is no longer valid.
    old = TestClient(app, cookies=stale_session)
    assert old.get("/api/songs").status_code == 401

    alice, _ = sign_in(app, provider, "alice-1", ALICE)
    assert [s["id"] for s in alice.get("/api/songs").json()["songs"]] == [song["id"]]
    bob, _ = sign_in(app, provider, "bob-1", BOB)
    assert bob.get("/api/songs").json()["songs"] == []
    theirs = upload(bob, media_files["mp3"]).json()

    # Back to a password: the one user sees every song again.
    settings.auth = "password"
    settings.oidc = None
    back = TestClient(create_app(settings, host="127.0.0.1", start_jobs=False))
    assert back.get("/api/songs").status_code == 401
    do_login(back)
    ids = {s["id"] for s in back.get("/api/songs").json()["songs"]}
    assert ids == {song["id"], theirs["id"]}


# --------------------------------------------------------------------------------------------
# Settings


def test_oidc_settings_from_the_environment(monkeypatch):
    from chordlark.config import Settings

    for k in ("OIDC_ISSUER", "OIDC_CLIENT_ID", "OIDC_CLIENT_SECRET", "PUBLIC_URL",
              "OIDC_ALLOWED_EMAILS", "OIDC_ALLOWED_GROUPS", "OIDC_SCOPES"):
        monkeypatch.delenv(k, raising=False)
    monkeypatch.setenv("AUTH", "oidc")
    with pytest.raises(ConfigError, match="OIDC_ISSUER, OIDC_CLIENT_ID, PUBLIC_URL"):
        Settings.from_env()
    monkeypatch.setenv("OIDC_ISSUER", "http://id.example.test/")
    monkeypatch.setenv("OIDC_CLIENT_ID", "chordlark")
    monkeypatch.setenv("PUBLIC_URL", "https://chords.example.test/")
    with pytest.raises(ConfigError, match="OIDC_ISSUER must use https"):
        Settings.from_env()
    monkeypatch.setenv("OIDC_ISSUER", "https://id.example.test/")
    monkeypatch.setenv("OIDC_SCOPES", "email profile")
    with pytest.raises(ConfigError, match="openid"):
        Settings.from_env()
    monkeypatch.delenv("OIDC_SCOPES")
    monkeypatch.setenv("OIDC_ALLOWED_EMAILS", " Alice@Example.com, @example.org ")
    monkeypatch.setenv("OIDC_ALLOWED_GROUPS", "musicians,band")
    s = Settings.from_env()
    assert s.oidc.issuer == "https://id.example.test"
    assert s.oidc.redirect_uri == "https://chords.example.test/api/auth/callback"
    assert s.oidc.allowed_emails == ("alice@example.com", "@example.org")
    assert s.oidc.allowed_groups == ("musicians", "band")
    # Plain http is fine on this machine (for trying it out).
    monkeypatch.setenv("PUBLIC_URL", "http://localhost:8080")
    assert Settings.from_env().oidc.public_url == "http://localhost:8080"


def test_id_tokens_are_checked_against_the_issuer_as_the_provider_writes_it(provider):
    """Some providers end their issuer with a slash; the token must say exactly the same."""
    from chordlark.oidc import OidcClient, Pending, SignInError

    meta = provider.fetch(ISSUER + "/.well-known/openid-configuration", None, None)

    def fetch(url, form, headers):
        if url.endswith("/.well-known/openid-configuration"):
            return meta | {"issuer": ISSUER + "/"}
        return provider.fetch(url, form, headers)

    client = OidcClient(OidcSettings(issuer=ISSUER, client_id=CLIENT_ID,
                                     client_secret=CLIENT_SECRET, public_url=PUBLIC_URL),
                        fetch)  # fmt: skip
    pending = Pending.new()
    back = provider.approve(client.authorize_url(pending), "alice-1", **ALICE)
    with pytest.raises(SignInError):  # the fake provider writes the issuer without the slash
        client.finish(pending, back)
    pending = Pending.new()
    back = provider.approve(client.authorize_url(pending), "alice-1", **ALICE)
    provider.tamper = {"iss": ISSUER + "/"}
    assert client.finish(pending, back).subject == "alice-1"


@pytest.mark.parametrize(("endpoint", "ok"), [
    ("https://id.example.test/token", True),
    ("http://127.0.0.1:9000/token", True),
    ("http://id.example.test/token", False),
    ("ftp://id.example.test/token", False),
    ("/token", False),
])
def test_the_provider_must_be_reached_over_https(provider, endpoint, ok):
    from chordlark.oidc import OidcClient, SignInError

    meta = provider.fetch(ISSUER + "/.well-known/openid-configuration", None, None)
    client = OidcClient(OidcSettings(issuer=ISSUER, client_id=CLIENT_ID,
                                     client_secret=CLIENT_SECRET, public_url=PUBLIC_URL),
                        lambda url, form, headers: meta | {"token_endpoint": endpoint})  # fmt: skip
    if ok:
        assert client.metadata()["token_endpoint"] == endpoint
    else:
        with pytest.raises(SignInError):
            client.metadata()


def test_jwt_library_refuses_unsigned_tokens():
    token = jwt.encode({"sub": "x"}, None, algorithm="none")
    with pytest.raises(jwt.InvalidTokenError):
        jwt.decode(token, key="", algorithms=["RS256"])


def test_users_and_moving_songs_on_the_command_line(two_users, media_files, settings,
                                                    monkeypatch, capsys):  # fmt: skip
    from chordlark.cli import main

    app, alice, bob = two_users
    upload(bob, media_files["wav"])
    upload(bob, media_files["mp3"])
    monkeypatch.setenv("DATA_DIR", str(settings.data_dir))
    monkeypatch.setenv("AUTH", "none")

    assert main(["users"]) == 0
    out = capsys.readouterr().out
    assert "alice@example.com" in out and "bob@example.org" in out and "2 songs" in out

    assert main(["move-songs", "BOB@example.org", "--to", "alice@example.com"]) == 0
    assert "Moved 2 songs" in capsys.readouterr().out
    assert len(alice.get("/api/songs").json()["songs"]) == 2
    assert bob.get("/api/songs").json()["songs"] == []

    assert main(["move-songs", "nobody@example.com", "--to", "alice@example.com"]) == 1
    assert "No user" in capsys.readouterr().err
