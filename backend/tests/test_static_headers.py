from __future__ import annotations

from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.db import VinylStore
from app.main import create_app


class DummyDiscogs:
    is_configured = False


def _build_client(tmp_path: Path) -> TestClient:
    static_dir = tmp_path / "static"
    assets_dir = static_dir / "assets"
    assets_dir.mkdir(parents=True)
    (static_dir / "index.html").write_text(
        "<!doctype html><html><head><title>Vinyl</title></head>"
        "<body><div id='root'></div></body></html>",
        encoding="utf-8",
    )
    js_payload = "export const message = " + repr("vinyl-cache-test-" * 80) + ";\n"
    assert len(js_payload.encode("utf-8")) > 1024
    (assets_dir / "app-abc123.js").write_text(js_payload, encoding="utf-8")

    store = VinylStore(tmp_path / "vinyl.db")
    for idx in range(5):
        store.upsert_release(
            {
                "instance_id": 1000 + idx,
                "release_id": 2000 + idx,
                "folder_id": 1,
                "date_added": "2026-10-01T00:00:00Z",
                "rating": 0,
                "title": f"Test Album {idx} — Long Edition Title For Compression Check",
                "artists": [f"Test Artist {idx}"],
                "year": 2020 + idx,
                "genres": ["Electronic"],
                "styles": ["Ambient"],
                "labels": [{"name": "Test Label", "catno": f"TL-{idx}"}],
                "formats": [{"name": "Vinyl", "qty": "2", "descriptions": ["LP", "Album"]}],
                "notes": [
                    {
                        "field_id": 3,
                        "value": "Repeated payload text for gzip threshold coverage. " * 4,
                    }
                ],
                "synced_at": "2026-10-01T00:00:00Z",
            }
        )

    settings = Settings(
        data_dir=tmp_path,
        db_path=tmp_path / "vinyl.db",
        static_dir=static_dir,
        discogs_token=None,
        discogs_username="demo",
        discogs_env_file=None,
        legacy_vinyl_dir=None,
        enable_scheduler=False,
    )
    app = create_app(
        settings=settings,
        store=store,
        discogs_client=DummyDiscogs(),
    )
    return TestClient(app)


def test_assets_are_gzipped_and_immutable(tmp_path: Path) -> None:
    client = _build_client(tmp_path)

    resp = client.get("/assets/app-abc123.js", headers={"Accept-Encoding": "gzip"})

    assert resp.status_code == 200
    assert resp.headers.get("content-encoding") == "gzip"
    assert resp.headers.get("cache-control") == "public, max-age=31536000, immutable"
    assert len(resp.content) > 1024


def test_large_api_json_response_is_gzipped(tmp_path: Path) -> None:
    client = _build_client(tmp_path)

    resp = client.get("/api/collection", headers={"Accept-Encoding": "gzip"})

    assert resp.status_code == 200
    assert len(resp.content) > 500
    assert resp.headers.get("content-encoding") == "gzip"


def test_index_html_keeps_no_cache_headers(tmp_path: Path) -> None:
    client = _build_client(tmp_path)

    resp = client.get("/", headers={"Accept-Encoding": "gzip"})

    assert resp.status_code == 200
    assert resp.headers.get("cache-control") == "no-cache, no-store, must-revalidate"


def test_showcase_nginx_config_and_compose_mount() -> None:
    repo_root = Path(__file__).resolve().parents[2]
    nginx_conf = repo_root / "deploy" / "showcase-nginx.conf"
    compose_file = repo_root / "docker-compose.yml"
    if not nginx_conf.is_file() and not compose_file.is_file():
        pytest.skip("deploy/ and docker-compose.yml absent inside backend-test image")

    assert nginx_conf.is_file()
    nginx_text = nginx_conf.read_text(encoding="utf-8")
    assert "gzip on;" in nginx_text
    assert "max-age=31536000, immutable" in nginx_text
    assert "X-Content-Type-Options" in nginx_text
    assert "no-cache" in nginx_text

    compose_text = compose_file.read_text(encoding="utf-8")
    assert "./deploy/showcase-nginx.conf:/etc/nginx/conf.d/default.conf:ro" in compose_text
