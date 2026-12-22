from __future__ import annotations

import io
import re
from pathlib import Path

import httpx
from fastapi.testclient import TestClient
from PIL import Image

from app.config import Settings
from app.db import VinylStore
from app.main import create_app
from app.services.cover_service import CoverService
from app.services.discogs_client import DiscogsClient
from app.services.palette import extract_cover_palette

_HEX_RE = re.compile(r"^#[0-9a-f]{6}$")


def _make_solid_png(
    size: tuple[int, int] = (64, 64),
    color: tuple[int, int, int] = (220, 45, 70),
    accent: tuple[int, int, int] | None = (20, 140, 230),
) -> bytes:
    img = Image.new("RGB", size, color)
    if accent is not None:
        for x in range(size[0] // 2, size[0]):
            for y in range(size[1]):
                img.putpixel((x, y), accent)
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def test_extract_cover_palette_vibrant_monochrome_and_invalid():
    vibrant = extract_cover_palette(_make_solid_png())
    assert vibrant is not None
    assert _HEX_RE.match(vibrant["primary"])
    assert _HEX_RE.match(vibrant["secondary"])
    assert _HEX_RE.match(vibrant["accent"])
    assert vibrant["is_monochrome"] is False
    assert vibrant["primary"] != vibrant["secondary"]

    mono = extract_cover_palette(_make_solid_png(color=(120, 120, 120), accent=(230, 230, 230)))
    assert mono is not None
    assert mono["is_monochrome"] is True
    assert _HEX_RE.match(mono["primary"])
    assert _HEX_RE.match(mono["secondary"])
    assert _HEX_RE.match(mono["accent"])

    assert extract_cover_palette(b"") is None
    assert extract_cover_palette(b"<html>not an image</html>") is None
    # Header-only stub PNG bytes cannot be decoded by Pillow
    assert extract_cover_palette(b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR") is None


def test_palette_endpoint_caching_apply_and_reset(tmp_path: Path):
    img_bytes = _make_solid_png(color=(210, 60, 50), accent=(30, 150, 220))
    downloads = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal downloads
        downloads += 1
        return httpx.Response(200, content=img_bytes, headers={"Content-Type": "image/png"})

    store = VinylStore(tmp_path / "vinyl.db")
    store.upsert_release(
        {
            "instance_id": 1,
            "release_id": 100,
            "folder_id": 1,
            "title": "Colorful OST",
            "artists": ["Composer"],
            "cover_image": "https://cdn.example/cover.png",
            "thumb": "https://cdn.example/thumb.png",
        }
    )
    store.upsert_release(
        {
            "instance_id": 2,
            "release_id": 200,
            "folder_id": 1,
            "title": "No Cover LP",
            "artists": ["Artist"],
            "cover_image": None,
            "thumb": None,
        }
    )
    settings = Settings(
        data_dir=tmp_path,
        db_path=tmp_path / "vinyl.db",
        static_dir=tmp_path / "nonexistent",
        discogs_token=None,
        discogs_username="demo",
        discogs_env_file=None,
        legacy_vinyl_dir=None,
        enable_scheduler=False,
    )
    mock_http = httpx.AsyncClient(transport=httpx.MockTransport(handler), follow_redirects=True)
    app = create_app(settings=settings, store=store)
    app.state.cover_service = CoverService(
        store,
        DiscogsClient(None),
        covers_dir=tmp_path / "covers",
        http_client=mock_http,
        check_dns=False,
    )
    client = TestClient(app)

    # Unknown release -> 404
    assert client.get("/api/covers/99999/palette").status_code == 404

    # Missing cover -> 200 with null palette
    r_none = client.get("/api/covers/200/palette")
    assert r_none.status_code == 200
    assert r_none.json() == {"release_id": 200, "palette": None}

    # Detail starts with null palette before extraction (no blocking download)
    d0 = client.get("/api/collection/100").json()
    assert d0["cover_palette"] is None
    assert downloads == 0

    # First palette request downloads once, extracts, and caches
    r1 = client.get("/api/covers/100/palette")
    assert r1.status_code == 200
    pal1 = r1.json()["palette"]
    assert pal1 is not None and _HEX_RE.match(pal1["primary"])
    assert downloads == 1

    # Second palette request serves from SQLite cache
    r2 = client.get("/api/covers/100/palette")
    assert r2.status_code == 200
    assert r2.json()["palette"] == pal1
    assert downloads == 1

    # ReleaseDetail now includes cached palette inline
    d1 = client.get("/api/collection/100").json()
    assert d1["cover_palette"] == pal1

    # Applying a cover override eagerly extracts & caches the new palette
    r_put = client.put(
        "/api/covers/100",
        json={"source": "custom_url", "source_url": "https://cdn.example/new-hd.png"},
    )
    assert r_put.status_code == 200
    d2 = client.get("/api/collection/100").json()
    assert d2["cover_palette"] is not None
    assert store.get_cover_palette(100)["source_key"].startswith("/api/covers/100/image")  # type: ignore[index]

    # Resetting cover invalidates palette cache
    r_del = client.delete("/api/covers/100")
    assert r_del.status_code == 200
    assert store.get_cover_palette(100) is None
