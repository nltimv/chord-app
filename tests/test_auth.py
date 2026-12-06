import pytest

from chordlark.auth import RateLimiter, check_bind, is_loopback
from chordlark.config import ConfigError, Settings
from tests.conftest import PASSWORD, do_login


def test_login_required(make_client):
    c = make_client(login=False)
    assert c.get("/api/songs").status_code == 401
    assert c.get("/api/session").json()["authenticated"] is False
    assert c.get("/api/health").status_code == 200


def test_login_logout(make_client):
    c = make_client(login=False)
    assert do_login(c).status_code == 200
    assert c.get("/api/songs").status_code == 200
    s = c.get("/api/session").json()
    assert s["authenticated"] and s["config"]["max_upload_mb"] == 5
    assert c.post("/api/logout").status_code == 200
    assert c.get("/api/songs").status_code == 401


def test_session_cookie_flags(make_client):
    c = make_client(login=False)
    csrf = c.get("/api/session").json()["csrf_token"]
    r = c.post("/api/login", json={"password": PASSWORD}, headers={"x-csrf-token": csrf})
    cookie = r.headers["set-cookie"].lower()
    assert "chordlark_session=" in cookie
    assert "httponly" in cookie and "samesite=lax" in cookie


def test_secure_cookie_over_https(make_client):
    c = make_client(login=False)  # SECURE_COOKIES=auto: Secure when the request is https
    c.base_url = "https://testserver"
    csrf = c.get("/api/session").json()["csrf_token"]
    r = c.post("/api/login", json={"password": PASSWORD}, headers={"x-csrf-token": csrf})
    assert "secure" in r.headers["set-cookie"].lower()


def test_wrong_password_and_rate_limit(make_client):
    c = make_client(login=False)
    csrf = c.get("/api/session").json()["csrf_token"]
    codes = [
        c.post("/api/login", json={"password": "nope"}, headers={"x-csrf-token": csrf}).status_code
        for _ in range(7)
    ]
    assert codes[:5] == [401] * 5
    assert codes[5:] == [429, 429]
    # Even the right password is refused while blocked.
    r = c.post("/api/login", json={"password": PASSWORD}, headers={"x-csrf-token": csrf})
    assert r.status_code == 429


def test_csrf_required_for_changes(client):
    token = client.headers.pop("x-csrf-token")
    assert client.patch("/api/songs/x", json={"title": "a"}).status_code == 403
    assert client.patch("/api/songs/x", json={"title": "a"},
                        headers={"x-csrf-token": "wrong" * 5}).status_code == 403
    # With the token the request goes through (and 404s, the song doesn't exist).
    assert client.patch("/api/songs/x", json={"title": "a"},
                        headers={"x-csrf-token": token}).status_code == 404


def test_login_needs_csrf(make_client):
    c = make_client(login=False)
    c.get("/api/session")
    assert c.post("/api/login", json={"password": PASSWORD}).status_code == 403


def test_auth_none(make_client):
    c = make_client(login=False, auth="none")
    assert c.get("/api/songs").status_code == 200
    # CSRF still applies.
    assert c.patch("/api/songs/x", json={"title": "a"}).status_code == 403
    csrf = c.get("/api/session").json()["csrf_token"]
    assert c.patch("/api/songs/x", json={"title": "a"},
                   headers={"x-csrf-token": csrf}).status_code == 404


def test_auth_none_refused_on_public_bind(tmp_path):
    s = Settings(data_dir=tmp_path, auth="none", analyzer="mock")
    with pytest.raises(ConfigError, match="I_HAVE_A_PROXY"):
        check_bind(s, "0.0.0.0")
    check_bind(s, "127.0.0.1")
    check_bind(s, "::1")
    s.i_have_a_proxy = True
    check_bind(s, "0.0.0.0")


def test_password_required(tmp_path):
    from chordlark.api.app import create_app

    s = Settings(data_dir=tmp_path, auth="password", analyzer="mock", app_password=None)
    with pytest.raises(ConfigError, match="APP_PASSWORD"):
        create_app(s, host="127.0.0.1", start_jobs=False)
    s.app_password = "short"
    with pytest.raises(ConfigError, match="8 characters"):
        create_app(s, host="127.0.0.1", start_jobs=False)


def test_password_is_hashed_and_survives_unset(tmp_path):
    from chordlark.api.app import create_app

    s = Settings(data_dir=tmp_path, auth="password", analyzer="mock", app_password=PASSWORD)
    app = create_app(s, host="127.0.0.1", start_jobs=False)
    stored = app.state.db.get_setting("password_hash")
    assert stored.startswith("$argon2") and PASSWORD not in stored
    s.app_password = None  # the hash from the first start is used
    create_app(s, host="127.0.0.1", start_jobs=False)


def test_rate_limiter_unit():
    rl = RateLimiter(per_minute=2, per_hour=3)
    assert not rl.blocked("a")
    rl.fail("a")
    rl.fail("a")
    assert rl.blocked("a")
    assert not rl.blocked("b")
    rl.reset("a")
    assert not rl.blocked("a")


def test_is_loopback():
    assert is_loopback("127.0.0.1") and is_loopback("localhost") and is_loopback("::1")
    assert not is_loopback("0.0.0.0") and not is_loopback("192.168.1.2")
