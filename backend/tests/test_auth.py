from __future__ import annotations

from pathlib import Path

from fastapi.testclient import TestClient

from app.auth import CSRF_COOKIE_NAME, CSRF_HEADER_NAME, SESSION_COOKIE_NAME, hash_password
from app.config import Settings, load_settings
from app.db import VinylStore
from app.main import create_app


class DummyDiscogs:
    is_configured = False

    async def get_collection_folders(self, username):
        return []

    async def get_collection_fields(self, username):
        return []

    async def get_collection_releases(self, username):
        return []

    async def get_wantlist(self, username):
        return []

    async def get_collection_value(self, username):
        return {}


def _build_client(tmp_path: Path, **overrides) -> TestClient:
    settings = Settings(
        data_dir=tmp_path,
        db_path=tmp_path / "vinyl.db",
        static_dir=tmp_path / "static",
        discogs_token=None,
        discogs_username="demo",
        discogs_env_file=None,
        legacy_vinyl_dir=None,
        enable_scheduler=False,
        **overrides,
    )
    app = create_app(
        settings=settings,
        store=VinylStore(settings.db_path),
        discogs_client=DummyDiscogs(),
    )
    return TestClient(app)


def test_hash_and_verify_password() -> None:
    from app.auth import verify_password

    pw_hash = hash_password("s3cr3t-pass", iterations=10_000)
    assert pw_hash.startswith("pbkdf2_sha256$10000$")
    assert verify_password("s3cr3t-pass", password_hash=pw_hash) is True
    assert verify_password("wrong-pass", password_hash=pw_hash) is False
    assert verify_password("malformed", password_hash="not-a-hash") is False
    assert verify_password("plain-ok", plain="plain-ok") is True
    assert verify_password("plain-bad", plain="plain-ok") is False


def test_auth_disabled_allows_reads_and_blocks_cross_origin_writes(tmp_path: Path) -> None:
    client = _build_client(tmp_path)

    status = client.get("/api/auth/status")
    assert status.status_code == 200
    assert status.json()["auth_enabled"] is False
    assert status.json()["authenticated"] is True

    assert client.get("/api/health").status_code == 200
    assert client.get("/api/collection").status_code == 200

    # Cross-origin Origin header rejected on mutating routes
    resp = client.patch(
        "/api/settings",
        json={"price_refresh_mode": "weekly"},
        headers={"Origin": "https://evil.example"},
    )
    assert resp.status_code == 403

    # Sec-Fetch-Site: cross-site rejected on POST/DELETE
    resp_fetch = client.post(
        "/api/preorders",
        json={"title": "Blocked", "price_usd": 10.0, "retailer": "Shop"},
        headers={"Sec-Fetch-Site": "cross-site"},
    )
    assert resp_fetch.status_code == 403

    # Cross-origin Referer rejected
    resp_ref = client.delete(
        "/api/preorders/999",
        headers={"Referer": "https://evil.example/page"},
    )
    assert resp_ref.status_code == 403

    # Same-origin write succeeds when auth is disabled
    ok_resp = client.patch(
        "/api/settings",
        json={"price_refresh_mode": "weekly"},
        headers={"Origin": "http://testserver"},
    )
    assert ok_resp.status_code == 200
    assert ok_resp.json()["price_refresh_mode"] == "weekly"


def test_password_login_csrf_logout_and_rate_limit(tmp_path: Path) -> None:
    pw_hash = hash_password("correct-horse-battery-staple", iterations=10_000)
    client = _build_client(tmp_path, auth_username="collector", auth_password_hash=pw_hash)

    # Public routes stay accessible
    assert client.get("/api/health").status_code == 200
    st = client.get("/api/auth/status")
    assert st.status_code == 200
    assert st.json()["auth_enabled"] is True
    assert st.json()["authenticated"] is False
    assert st.json()["password_login_enabled"] is True

    # Protected read & write routes reject unauthenticated requests
    assert client.get("/api/collection").status_code == 401
    assert client.delete("/api/collection/123").status_code == 401
    assert client.patch("/api/settings", json={"price_refresh_mode": "daily"}).status_code == 401

    # Invalid login returns 401
    bad = client.post(
        "/api/auth/login",
        json={"username": "collector", "password": "wrong"},
    )
    assert bad.status_code == 401

    # Valid login sets HttpOnly session cookie + CSRF cookie
    good = client.post(
        "/api/auth/login",
        json={"username": "collector", "password": "correct-horse-battery-staple"},
    )
    assert good.status_code == 200
    body = good.json()
    assert body["authenticated"] is True
    assert body["username"] == "collector"
    assert body["auth_method"] == "session"
    csrf_token = body["csrf_token"]
    assert csrf_token
    assert SESSION_COOKIE_NAME in client.cookies
    assert CSRF_COOKIE_NAME in client.cookies
    assert "httponly" in good.headers["set-cookie"].lower()

    # Authenticated read works
    assert client.get("/api/collection").status_code == 200

    # Session write without X-CSRF-Token is rejected
    no_csrf = client.patch("/api/settings", json={"price_refresh_mode": "weekly"})
    assert no_csrf.status_code == 403

    # Session write with wrong X-CSRF-Token is rejected
    bad_csrf = client.patch(
        "/api/settings",
        json={"price_refresh_mode": "weekly"},
        headers={CSRF_HEADER_NAME: "wrong-token"},
    )
    assert bad_csrf.status_code == 403

    # Session write with matching X-CSRF-Token succeeds
    ok_csrf = client.patch(
        "/api/settings",
        json={"price_refresh_mode": "weekly"},
        headers={CSRF_HEADER_NAME: csrf_token},
    )
    assert ok_csrf.status_code == 200
    assert ok_csrf.json()["price_refresh_mode"] == "weekly"

    # Logout clears session cookies and locks API again
    out = client.post("/api/auth/logout", headers={CSRF_HEADER_NAME: csrf_token})
    assert out.status_code == 200
    assert client.get("/api/collection").status_code == 401

    # Rate limit after repeated failures
    for _ in range(10):
        r = client.post(
            "/api/auth/login",
            json={"username": "collector", "password": "wrong"},
        )
        assert r.status_code == 401
    limited = client.post(
        "/api/auth/login",
        json={"username": "collector", "password": "wrong"},
    )
    assert limited.status_code == 429


def test_bearer_token_and_trusted_header_auth(tmp_path: Path) -> None:
    client = _build_client(
        tmp_path,
        auth_api_token="super-secret-api-token",
        auth_trusted_header="Remote-User",
    )

    assert client.get("/api/collection").status_code == 401
    assert (
        client.get(
            "/api/collection",
            headers={"Authorization": "Bearer wrong-token"},
        ).status_code
        == 401
    )

    # Bearer token works and bypasses Origin CSRF checks for automation clients
    bearer_resp = client.patch(
        "/api/settings",
        json={"price_refresh_mode": "rolling"},
        headers={
            "Authorization": "Bearer super-secret-api-token",
            "Origin": "https://automation.example",
        },
    )
    assert bearer_resp.status_code == 200
    assert bearer_resp.json()["price_refresh_mode"] == "rolling"

    # Trusted header authenticates reads and same-origin writes
    hdr_read = client.get("/api/collection", headers={"Remote-User": "alice"})
    assert hdr_read.status_code == 200
    hdr_write_bad = client.patch(
        "/api/settings",
        json={"price_refresh_mode": "daily"},
        headers={"Remote-User": "alice", "Origin": "https://evil.example"},
    )
    assert hdr_write_bad.status_code == 403
    hdr_write_ok = client.patch(
        "/api/settings",
        json={"price_refresh_mode": "daily"},
        headers={"Remote-User": "alice", "Origin": "http://testserver"},
    )
    assert hdr_write_ok.status_code == 200


def test_read_only_mode_blocks_writes(tmp_path: Path) -> None:
    client = _build_client(tmp_path, read_only=True)
    assert client.get("/api/collection").status_code == 200
    resp = client.patch("/api/settings", json={"price_refresh_mode": "weekly"})
    assert resp.status_code == 403
    assert "read-only" in resp.json()["detail"].lower()


def test_load_settings_from_auth_env_file(tmp_path: Path, monkeypatch) -> None:
    env_file = tmp_path / "auth.env"
    env_file.write_text(
        "\n".join(
            [
                "VINYL_AUTH_USERNAME=vinyladmin",
                "VINYL_AUTH_TOKEN=tok-123",
                "VINYL_READ_ONLY=true",
                "VINYL_CSRF_TRUSTED_ORIGINS=https://vinyl.example, https://alt.example:8443/",
            ]
        ),
        encoding="utf-8",
    )
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setenv("VINYL_AUTH_ENV_FILE", str(env_file))
    for key in (
        "VINYL_AUTH_USERNAME",
        "VINYL_AUTH_PASSWORD",
        "VINYL_AUTH_PASSWORD_HASH",
        "VINYL_AUTH_TOKEN",
        "VINYL_AUTH_TRUSTED_HEADER",
        "VINYL_READ_ONLY",
        "VINYL_CSRF_TRUSTED_ORIGINS",
    ):
        monkeypatch.delenv(key, raising=False)

    settings = load_settings()
    assert settings.auth_enabled is True
    assert settings.auth_username == "vinyladmin"
    assert settings.auth_api_token == "tok-123"
    assert settings.read_only is True
    assert settings.csrf_trusted_origins == ("https://vinyl.example", "https://alt.example:8443")
