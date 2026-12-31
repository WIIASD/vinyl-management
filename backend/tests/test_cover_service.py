from __future__ import annotations

import base64
import io
import json
import struct
from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient
from PIL import Image

from app.config import Settings
from app.db import VinylStore
from app.main import create_app
from app.services.cover_service import (
    CoverError,
    CoverService,
    _select_shopify_stores,
    audit_release_cover,
    inspect_image_bytes,
    upgrade_cdn_image_url,
    validate_image_url,
)
from app.services.discogs_client import DiscogsClient


def _make_png_bytes(width: int = 16, height: int = 16) -> bytes:
    ihdr = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    return (
        b"\x89PNG\r\n\x1a\n" + struct.pack(">I", len(ihdr)) + b"IHDR" + ihdr + b"\x00\x00\x00\x00"
    )


def _make_jpeg_bytes(width: int = 600, height: int = 600) -> bytes:
    # Minimal SOI + SOF0 frame header + EOI
    sof_body = struct.pack(">BHHB", 8, height, width, 3) + (b"\x01\x11\x00" * 3)
    sof = b"\xff\xc0" + struct.pack(">H", len(sof_body) + 2) + sof_body
    return b"\xff\xd8\xff\xe0\x00\x02" + sof + b"\xff\xd9"


def test_audit_release_cover_flags_and_exclusive_clues():
    missing = audit_release_cover({"title": "Missing Art", "cover_image": None})
    assert missing["status"] == "flagged"
    assert missing["issues"] == ["no_cover"]

    non_sq = audit_release_cover(
        {
            "title": "LiSA 15th Anniversary",
            "cover_image": "https://i.discogs.com/x/h:600/w:450/foo.jpeg",
            "master_id": None,
            "labels": [{"name": "Black Screen Records"}],
            "formats": [{"name": "Vinyl", "descriptions": ["Box Set"]}],
        }
    )
    assert non_sq["status"] == "flagged"
    assert "non_square" in non_sq["issues"]
    assert non_sq["discogs_width"] == 450
    assert non_sq["discogs_height"] == 600
    assert non_sq["likely_vinyl_exclusive"] is True
    assert len(non_sq["vinyl_exclusive_reasons"]) >= 2

    low_res = audit_release_cover(
        {"title": "Tiny", "cover_image": "https://i.discogs.com/x/h:300/w:300/foo.jpeg"}
    )
    assert low_res["status"] == "flagged"
    assert "low_res" in low_res["issues"]

    clean = audit_release_cover(
        {"title": "Clean LP", "cover_image": "https://i.discogs.com/x/h:600/w:600/foo.jpeg"}
    )
    assert clean["status"] == "ok"
    assert clean["issues"] == []

    upgraded = audit_release_cover(
        {"title": "Tiny", "cover_image": "https://i.discogs.com/x/h:300/w:300/foo.jpeg"},
        override={"source": "itunes", "source_url": "https://example.com/1.jpg"},
    )
    assert upgraded["status"] == "upgraded"


def test_inspect_image_bytes_valid_and_invalid():
    ext, ct, w, h = inspect_image_bytes(_make_png_bytes(120, 80))
    assert (ext, ct, w, h) == ("png", "image/png", 120, 80)

    ext2, ct2, w2, h2 = inspect_image_bytes(_make_jpeg_bytes(1000, 1000))
    assert (ext2, ct2, w2, h2) == ("jpg", "image/jpeg", 1000, 1000)

    with pytest.raises(CoverError):
        inspect_image_bytes(b"<html>not an image</html>")

    with pytest.raises(CoverError):
        inspect_image_bytes(b"\x89PNG\r\n\x1a\n" + b"\x00" * (10 * 1024 * 1024 + 10))


def test_validate_image_url_blocks_private_and_non_http():
    assert (
        validate_image_url("https://is1-ssl.mzstatic.com/image/test.jpg", check_dns=False)
        == "https://is1-ssl.mzstatic.com/image/test.jpg"
    )
    for bad in (
        "file:///etc/passwd",
        "http://localhost/img.png",
        "http://127.0.0.1/img.png",
        "http://172.16.0.5/img.png",
        "http://10.0.0.2/img.png",
        "http://service.local/img.png",
        "ftp://example.com/img.png",
    ):
        with pytest.raises(CoverError):
            validate_image_url(bad, check_dns=False)


def test_upgrade_cdn_image_url_variants():
    assert (
        upgrade_cdn_image_url("https://i.ebayimg.com/images/g/abc/s-l400.jpg")
        == "https://i.ebayimg.com/images/g/abc/s-l1600.jpg"
    )
    assert upgrade_cdn_image_url("https://i.ebayimg.com/images/g/abc/s-l1600.jpg") is None
    assert (
        upgrade_cdn_image_url("https://cdn.shopify.com/s/files/1/2/cover_345x.jpg?v=1&width=475")
        == "https://cdn.shopify.com/s/files/1/2/cover.jpg?v=1&width=1200"
    )
    assert (
        upgrade_cdn_image_url("https://example.com/cdn/shop/files/art.jpg?v=9&width=500")
        == "https://example.com/cdn/shop/files/art.jpg?v=9&width=1200"
    )
    assert (
        upgrade_cdn_image_url("https://image-cdn-fa.spotifycdn.com/image/ab67616d00001e02abc")
        == "https://image-cdn-fa.spotifycdn.com/image/ab67616d0000b273abc"
    )
    assert (
        upgrade_cdn_image_url("https://m.media-amazon.com/images/I/abc._AC_US300_.jpg")
        == "https://m.media-amazon.com/images/I/abc._SL1500_.jpg"
    )
    assert upgrade_cdn_image_url("https://example.org/plain.jpg") is None


def test_select_shopify_stores_routes_publisher_first_and_caps_at_four():
    stores = _select_shopify_stores(
        {"labels": [{"name": "Laced Records"}]},
        purchase={"retailer": "Black Screen Records"},
    )
    assert len(stores) == 4
    assert stores[0] == ("www.lacedrecords.com", "Laced", True)
    assert stores[1] == ("blackscreenrecords.com", "Black Screen", True)
    assert stores[2][2] is False
    assert stores[3][2] is False


@pytest.mark.asyncio
async def test_cover_service_search_and_routes(tmp_path: Path):
    png_bytes = _make_png_bytes(1000, 1000)

    def handler(request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        if "itunes.apple.com/search" in url:
            country = request.url.params.get("country", "us")
            return httpx.Response(
                200,
                json={
                    "results": [
                        {
                            "collectionName": "Aria OST",
                            "artistName": "Choro Club",
                            "trackCount": 1,
                            "artworkUrl100": (
                                f"https://is1-ssl.mzstatic.com/{country}/100x100bb.jpg"
                            ),
                        },
                        {
                            "collectionName": "Completely Unrelated",
                            "artistName": "Other",
                            "trackCount": 12,
                            "artworkUrl100": (
                                f"https://is1-ssl.mzstatic.com/{country}/other/100x100bb.jpg"
                            ),
                        },
                    ]
                },
            )
        if "api.deezer.com/search/album" in url:
            return httpx.Response(
                200,
                json={
                    "data": [
                        {
                            "title": "Aria OST",
                            "artist": {"name": "Choro Club"},
                            "nb_tracks": 1,
                            "cover_medium": "https://cdn.deezer.example/med.jpg",
                            "cover_xl": "https://cdn.deezer.example/xl.jpg",
                        }
                    ]
                },
            )
        if "/masters/777" in url:
            return httpx.Response(
                200,
                json={
                    "title": "Aria OST",
                    "images": [
                        {
                            "type": "primary",
                            "uri": "https://i.discogs.com/master.jpg",
                            "uri150": "https://i.discogs.com/master150.jpg",
                            "width": 600,
                            "height": 600,
                        }
                    ],
                },
            )
        if url.startswith("https://is1-ssl.mzstatic.com/"):
            return httpx.Response(200, content=png_bytes, headers={"Content-Type": "image/png"})
        return httpx.Response(404, text=f"unexpected {url}")

    transport = httpx.MockTransport(handler)
    store = VinylStore(tmp_path / "vinyl.db")
    store.upsert_releases_bulk(
        [
            {
                "instance_id": 1,
                "release_id": 500,
                "folder_id": 1,
                "date_added": "2026-09-01T00:00:00Z",
                "rating": 5,
                "title": "Aria OST",
                "artists": ["Choro Club (1)"],
                "year": 2025,
                "genres": ["Stage & Screen"],
                "styles": ["Anison"],
                "labels": [{"name": "FlyingDog", "catno": "FD-1"}],
                "formats": [{"name": "Vinyl", "qty": "1", "descriptions": ["LP"]}],
                "cover_image": "https://i.discogs.com/r/h:600/w:450/old.jpeg",
                "thumb": "https://i.discogs.com/r/h:150/w:150/old.jpeg",
                "master_id": 777,
                "tracklist": [{"position": "A1", "title": "Undine", "duration": "4:15"}],
                "identifiers": [],
                "community": {"have": 10, "want": 20, "rating": 4.9},
                "videos": [],
                "notes": [],
                "media_condition": None,
                "sleeve_condition": None,
                "notes_text": None,
                "lowest_price": 60.0,
                "num_for_sale": 3,
                "price_updated_at": None,
                "details_fetched_at": None,
                "synced_at": None,
            }
        ],
        delete_missing=True,
    )

    discogs_client = DiscogsClient(
        "mock-token",
        base_url="https://api.discogs.test",
        transport=transport,
        min_interval_seconds=0.0,
    )
    settings = Settings(
        data_dir=tmp_path,
        db_path=tmp_path / "vinyl.db",
        static_dir=tmp_path / "nonexistent",
        discogs_token="mock-token",
        discogs_username="tester",
        discogs_env_file=None,
        legacy_vinyl_dir=None,
        enable_scheduler=False,
    )
    app = create_app(settings, store=store, discogs_client=discogs_client)
    async with httpx.AsyncClient(transport=transport, follow_redirects=True) as mock_http:
        app.state.cover_service = CoverService(
            store,
            discogs_client,
            covers_dir=tmp_path / "covers",
            itunes_min_interval=0.0,
            http_client=mock_http,
            check_dns=False,
        )

        with TestClient(app) as client:
            res = client.get("/api/covers/500/candidates")
            assert res.status_code == 200
            data = res.json()
            assert data["audit"]["status"] == "flagged"
            assert "non_square" in data["audit"]["issues"]
            sources = {c["source"] for c in data["candidates"]}
            assert {"itunes", "deezer", "discogs_master"} <= sources
            # US and JP storefronts both searched because style is Anison
            storefronts = {c["storefront"] for c in data["candidates"] if c["source"] == "itunes"}
            assert {"US", "JP"} <= storefronts
            assert data["candidates"][0]["source_url"].endswith("1000x1000bb.jpg")
            assert data["candidates"][0]["score"] > data["candidates"][-1]["score"]

            # Apply cover
            chosen_url = data["candidates"][0]["source_url"]
            put_res = client.put(
                "/api/covers/500",
                content=json.dumps({"source": "itunes", "source_url": chosen_url}),
                headers={"Content-Type": "application/json"},
            )
            assert put_res.status_code == 200
            put_data = put_res.json()
            assert put_data["source"] == "itunes"
            assert put_data["cover_image"].startswith("/api/covers/500/image?v=")
            assert put_data["width"] == 1000
            assert put_data["height"] == 1000
            assert put_data["audit"]["status"] == "upgraded"

            # Serve cached image
            img_res = client.get(put_data["cover_image"])
            assert img_res.status_code == 200
            assert img_res.headers["content-type"] == "image/png"
            assert img_res.content == png_bytes

            # Collection reflects effective cover while preserving original Discogs cover URL
            col_res = client.get("/api/collection")
            assert col_res.status_code == 200
            item = col_res.json()["items"][0]
            assert item["cover_image"] == put_data["cover_image"]
            assert item["cover_source"] == "itunes"
            assert item["discogs_cover_image"] == "https://i.discogs.com/r/h:600/w:450/old.jpeg"
            assert item["cover_audit"]["status"] == "upgraded"

            # Reset removes file and reverts to Discogs
            del_res = client.delete("/api/covers/500")
            assert del_res.status_code == 200
            assert del_res.json()["source"] == "discogs"
            assert del_res.json()["cover_image"] == "https://i.discogs.com/r/h:600/w:450/old.jpeg"
            assert client.get("/api/covers/500/image").status_code == 404
            assert list((tmp_path / "covers").glob("rel_500.*")) == []


@pytest.mark.asyncio
async def test_shopify_siblings_and_ebay_hd_upgrade_fallback(tmp_path: Path):
    hd_png = _make_png_bytes(1600, 1600)
    fallback_png = _make_png_bytes(400, 400)

    def handler(request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        if "/search/suggest.json" in url:
            if "www.lacedrecords.com" in url:
                return httpx.Response(
                    200,
                    json={
                        "resources": {
                            "results": {
                                "products": [
                                    {
                                        "title": "Cool Vinyl Box Set",
                                        "vendor": "Laced Records",
                                        "type": "Vinyl",
                                        "featured_image": {
                                            "url": "https://cdn.shopify.com/s/files/1/cool.jpg?v=1",
                                            "width": 2000,
                                            "height": 2000,
                                            "aspect_ratio": 1.0,
                                        },
                                    },
                                    {
                                        "title": "Cool Vinyl T-Shirt",
                                        "vendor": "Laced Records",
                                        "type": "Apparel",
                                        "featured_image": {
                                            "url": "https://cdn.shopify.com/s/files/1/shirt.jpg",
                                            "width": 1000,
                                            "height": 1000,
                                            "aspect_ratio": 1.0,
                                        },
                                    },
                                    {
                                        "title": "Cool Vinyl Wide Banner",
                                        "vendor": "Laced Records",
                                        "type": "Vinyl",
                                        "featured_image": {
                                            "url": "https://cdn.shopify.com/s/files/1/wide.jpg",
                                            "width": 1600,
                                            "height": 800,
                                            "aspect_ratio": 2.0,
                                        },
                                    },
                                ]
                            }
                        }
                    },
                )
            return httpx.Response(200, json={"resources": {"results": {"products": []}}})
        if "itunes.apple.com" in url:
            return httpx.Response(200, json={"results": []})
        if "api.deezer.com" in url:
            return httpx.Response(200, json={"data": []})
        if "/masters/888/versions" in url:
            return httpx.Response(
                200,
                json={
                    "versions": [
                        {
                            "title": "Cool Vinyl Box Set",
                            "label": "Laced Records",
                            "thumb": "https://i.discogs.com/r/h:600/w:600/sibling.jpg",
                        },
                        {
                            "title": "Placeholder",
                            "thumb": "https://st.discogs.com/spacer.gif",
                        },
                    ]
                },
            )
        if "/masters/888" in url:
            return httpx.Response(
                200,
                json={
                    "title": "Cool Vinyl Box Set",
                    "images": [
                        {
                            "type": "primary",
                            "uri": "https://i.discogs.com/master1.jpg",
                            "uri150": "https://i.discogs.com/master1_150.jpg",
                            "width": 600,
                            "height": 600,
                        }
                    ],
                },
            )
        if url == "https://i.ebayimg.com/images/g/ok/s-l1600.jpg":
            return httpx.Response(200, content=hd_png, headers={"Content-Type": "image/png"})
        if url == "https://i.ebayimg.com/images/g/miss/s-l1600.jpg":
            return httpx.Response(404)
        if url == "https://i.ebayimg.com/images/g/miss/s-l400.jpg":
            return httpx.Response(200, content=fallback_png, headers={"Content-Type": "image/png"})
        return httpx.Response(404, text=url)

    transport = httpx.MockTransport(handler)
    store = VinylStore(tmp_path / "vinyl2.db")
    discogs_client = DiscogsClient(
        "mock-token",
        base_url="https://api.discogs.test",
        transport=transport,
        min_interval_seconds=0.0,
    )
    release = {
        "release_id": 900,
        "title": "Cool Vinyl Box Set",
        "artists": ["Various"],
        "labels": [{"name": "Laced Records"}],
        "formats": [{"name": "Vinyl", "descriptions": ["Box Set"]}],
        "styles": ["Video Game Music"],
        "master_id": 888,
        "cover_image": "https://i.discogs.com/r/h:600/w:600/current.jpg",
        "tracklist": [],
    }
    async with httpx.AsyncClient(transport=transport, follow_redirects=True) as mock_http:
        service = CoverService(
            store,
            discogs_client,
            covers_dir=tmp_path / "covers",
            itunes_min_interval=0.0,
            http_client=mock_http,
            check_dns=False,
        )
        _, candidates = await service.search_candidates(release)
        shopify = [c for c in candidates if c["source"] == "shopify"]
        assert len(shopify) == 1
        assert shopify[0]["title"] == "Cool Vinyl Box Set"
        assert shopify[0]["storefront"] == "Laced"
        assert "width=1200" in shopify[0]["source_url"]
        assert "width=400" in shopify[0]["preview_url"]
        siblings = [c for c in candidates if c.get("storefront") == "SIBLING"]
        assert len(siblings) == 1
        assert siblings[0]["source_url"] == "https://i.discogs.com/r/h:600/w:600/sibling.jpg"

        # Auto-upgrades s-l400 -> s-l1600 when available
        ov_hd = await service.apply_cover(
            900, source="custom_url", source_url="https://i.ebayimg.com/images/g/ok/s-l400.jpg"
        )
        assert ov_hd["source_url"] == "https://i.ebayimg.com/images/g/ok/s-l1600.jpg"
        assert ov_hd["width"] == 1600

        # Falls back cleanly when upgraded URL returns 404
        ov_fb = await service.apply_cover(
            900, source="custom_url", source_url="https://i.ebayimg.com/images/g/miss/s-l400.jpg"
        )
        assert ov_fb["source_url"] == "https://i.ebayimg.com/images/g/miss/s-l400.jpg"
        assert ov_fb["width"] == 400


def _make_real_image_bytes(fmt: str, width: int = 64, height: int = 48) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (width, height), color=(32, 118, 196)).save(buf, format=fmt)
    return buf.getvalue()


def test_cover_upload_route_and_validation(tmp_path: Path):
    store = VinylStore(tmp_path / "vinyl.db")
    store.upsert_releases_bulk(
        [
            {
                "instance_id": 1,
                "release_id": 600,
                "folder_id": 1,
                "date_added": "2026-09-01T00:00:00Z",
                "rating": 5,
                "title": "Local Upload LP",
                "artists": ["Studio Band"],
                "year": 2024,
                "genres": ["Rock"],
                "styles": ["Indie Rock"],
                "labels": [{"name": "Self", "catno": "S-1"}],
                "formats": [{"name": "Vinyl", "qty": "1", "descriptions": ["LP"]}],
                "cover_image": "https://i.discogs.com/r/h:300/w:300/old.jpeg",
                "thumb": "https://i.discogs.com/r/h:150/w:150/old.jpeg",
                "master_id": None,
                "tracklist": [],
                "identifiers": [],
                "community": {"have": 1, "want": 1, "rating": 5.0},
                "videos": [],
                "notes": [],
                "media_condition": None,
                "sleeve_condition": None,
                "notes_text": None,
                "lowest_price": 40.0,
                "num_for_sale": 1,
                "price_updated_at": None,
                "details_fetched_at": None,
                "synced_at": None,
            }
        ],
        delete_missing=True,
    )
    discogs_client = DiscogsClient("mock-token", base_url="https://api.discogs.test")
    settings = Settings(
        data_dir=tmp_path,
        db_path=tmp_path / "vinyl.db",
        static_dir=tmp_path / "nonexistent",
        discogs_token="mock-token",
        discogs_username="tester",
        discogs_env_file=None,
        legacy_vinyl_dir=None,
        enable_scheduler=False,
    )
    app = create_app(settings, store=store, discogs_client=discogs_client)
    app.state.cover_service = CoverService(
        store,
        discogs_client,
        covers_dir=tmp_path / "covers",
        itunes_min_interval=0.0,
        check_dns=False,
    )

    png_bytes = _make_real_image_bytes("PNG", 120, 120)
    png_data_url = f"data:image/png;base64,{base64.b64encode(png_bytes).decode()}"
    jpeg_bytes = _make_real_image_bytes("JPEG", 96, 80)
    jpeg_data_url = f"data:image/jpeg;base64,{base64.b64encode(jpeg_bytes).decode()}"

    with TestClient(app) as client:
        # Unknown release -> 404
        not_found = client.post(
            "/api/covers/9999/upload",
            json={"image_data_url": png_data_url, "filename": "cover.png"},
        )
        assert not_found.status_code == 404

        # Malformed data URL -> 400
        bad_url = client.post(
            "/api/covers/600/upload",
            json={"image_data_url": "not-a-data-url-at-all-123456", "filename": "bad.png"},
        )
        assert bad_url.status_code == 400

        # Invalid base64 -> 400
        bad_b64 = client.post(
            "/api/covers/600/upload",
            json={"image_data_url": "data:image/png;base64,not!valid!base64!"},
        )
        assert bad_b64.status_code == 400

        # Valid base64 but non-image bytes -> 400
        non_image_b64 = base64.b64encode(b"<html>not an image</html>").decode()
        bad_img = client.post(
            "/api/covers/600/upload",
            json={"image_data_url": f"data:image/png;base64,{non_image_b64}"},
        )
        assert bad_img.status_code == 400

        # Valid PNG upload (sanitizes path traversal / unsafe characters)
        res = client.post(
            "/api/covers/600/upload",
            json={
                "image_data_url": png_data_url,
                "filename": "/secret/path/my cover (1).png",
            },
        )
        assert res.status_code == 200
        data = res.json()
        assert data["source"] == "custom_upload"
        assert data["source_url"] == "upload://my_cover_1_.png"
        assert data["width"] == 120
        assert data["height"] == 120
        assert data["cover_image"].startswith("/api/covers/600/image?v=")
        assert data["audit"]["status"] == "upgraded"
        assert (tmp_path / "covers" / "rel_600.png").is_file()

        # Palette extracted & cached under effective cover URL
        palette = store.get_cover_palette(600)
        assert palette is not None
        assert palette["source_key"] == data["cover_image"]
        assert palette["primary"].startswith("#")

        # Image served via GET /api/covers/{id}/image
        img_res = client.get(data["cover_image"])
        assert img_res.status_code == 200
        assert img_res.headers["content-type"] == "image/png"
        assert img_res.content == png_bytes

        # Valid JPEG upload replaces previous file and falls back filename when empty
        res_jpg = client.post(
            "/api/covers/600/upload",
            json={"image_data_url": jpeg_data_url, "filename": "..."},
        )
        assert res_jpg.status_code == 200
        jpg_data = res_jpg.json()
        assert jpg_data["source"] == "custom_upload"
        assert jpg_data["source_url"] == "upload://local"
        assert jpg_data["width"] == 96
        assert jpg_data["height"] == 80
        assert not (tmp_path / "covers" / "rel_600.png").exists()
        assert (tmp_path / "covers" / "rel_600.jpg").is_file()
        img_jpg = client.get(jpg_data["cover_image"])
        assert img_jpg.status_code == 200
        assert img_jpg.headers["content-type"] == "image/jpeg"
        assert img_jpg.content == jpeg_bytes


def _make_real_rgba_png_bytes(width: int = 900, height: int = 700) -> bytes:
    buf = io.BytesIO()
    img = Image.new("RGBA", (width, height), color=(180, 72, 92, 190))
    img.save(buf, format="PNG")
    return buf.getvalue()


def test_cover_thumbnails_resize_cache_reject_invalid_no_upscale_and_invalidate(tmp_path: Path):
    store = VinylStore(tmp_path / "vinyl.db")
    store.upsert_releases_bulk(
        [
            {
                "instance_id": 1,
                "release_id": 700,
                "folder_id": 1,
                "date_added": "2026-09-01T00:00:00Z",
                "rating": 5,
                "title": "Thumb Test LP",
                "artists": ["Band"],
                "year": 2025,
                "genres": ["Rock"],
                "styles": [],
                "labels": [],
                "formats": [{"name": "Vinyl", "qty": "1", "descriptions": ["LP"]}],
                "cover_image": "https://i.discogs.com/r/h:1000/w:1000/orig.jpeg",
                "thumb": "https://i.discogs.com/r/h:150/w:150/orig.jpeg",
                "master_id": None,
                "tracklist": [],
                "identifiers": [],
                "community": {"have": 1, "want": 1, "rating": 5.0},
                "videos": [],
                "notes": [],
                "media_condition": None,
                "sleeve_condition": None,
                "notes_text": None,
                "lowest_price": 40.0,
                "num_for_sale": 1,
                "price_updated_at": None,
                "details_fetched_at": None,
                "synced_at": None,
            }
        ],
        delete_missing=True,
    )
    discogs_client = DiscogsClient("mock-token", base_url="https://api.discogs.test")
    settings = Settings(
        data_dir=tmp_path,
        db_path=tmp_path / "vinyl.db",
        static_dir=tmp_path / "nonexistent",
        discogs_token="mock-token",
        discogs_username="tester",
        discogs_env_file=None,
        legacy_vinyl_dir=None,
        enable_scheduler=False,
    )
    app = create_app(settings, store=store, discogs_client=discogs_client)
    covers_dir = tmp_path / "covers"
    thumbs_dir = covers_dir / "thumbs"
    app.state.cover_service = CoverService(
        store,
        discogs_client,
        covers_dir=covers_dir,
        itunes_min_interval=0.0,
        check_dns=False,
    )

    large_jpg = _make_real_image_bytes("JPEG", 1000, 800)
    large_jpg_url = f"data:image/jpeg;base64,{base64.b64encode(large_jpg).decode()}"
    rgba_png = _make_real_rgba_png_bytes(900, 700)
    rgba_png_url = f"data:image/png;base64,{base64.b64encode(rgba_png).decode()}"
    small_png = _make_real_image_bytes("PNG", 120, 100)
    small_png_url = f"data:image/png;base64,{base64.b64encode(small_png).decode()}"

    with TestClient(app) as client:
        # Unsupported width rejected with 400
        bad_w = client.get("/api/covers/700/image?w=999")
        assert bad_w.status_code == 400
        assert "160" in bad_w.json()["detail"] and "512" in bad_w.json()["detail"]

        # Upload large JPEG and request ?w=512 and ?w=160
        up_jpg = client.post(
            "/api/covers/700/upload",
            json={"image_data_url": large_jpg_url, "filename": "large.jpg"},
        )
        assert up_jpg.status_code == 200
        base_url = up_jpg.json()["cover_image"]

        r512 = client.get(f"{base_url}&w=512")
        assert r512.status_code == 200
        assert r512.headers["content-type"] == "image/jpeg"
        assert "immutable" in r512.headers["cache-control"]
        with Image.open(io.BytesIO(r512.content)) as im512:
            assert im512.size == (512, 410)
        thumb_512 = thumbs_dir / "rel_700_w512.jpg"
        assert thumb_512.is_file()
        mtime_512 = thumb_512.stat().st_mtime_ns

        # Repeat request serves cached thumbnail directly
        r512_again = client.get(f"{base_url}&w=512")
        assert r512_again.status_code == 200
        assert thumb_512.stat().st_mtime_ns == mtime_512

        r160 = client.get(f"{base_url}&w=160")
        assert r160.status_code == 200
        assert r160.headers["content-type"] == "image/jpeg"
        with Image.open(io.BytesIO(r160.content)) as im160:
            assert im160.size == (160, 128)
        assert (thumbs_dir / "rel_700_w160.jpg").is_file()

        # Replace with RGBA PNG -> invalidates stale JPEG thumbs & preserves alpha as PNG
        up_rgba = client.post(
            "/api/covers/700/upload",
            json={"image_data_url": rgba_png_url, "filename": "alpha.png"},
        )
        assert up_rgba.status_code == 200
        assert list(thumbs_dir.glob("rel_700_*")) == []
        rgba_url = up_rgba.json()["cover_image"]

        r_alpha = client.get(f"{rgba_url}&w=160")
        assert r_alpha.status_code == 200
        assert r_alpha.headers["content-type"] == "image/png"
        with Image.open(io.BytesIO(r_alpha.content)) as im_alpha:
            assert im_alpha.mode == "RGBA"
            assert im_alpha.size == (160, 124)
            assert im_alpha.getpixel((0, 0))[3] == 190
        assert (thumbs_dir / "rel_700_w160.png").is_file()

        # Replace with small PNG -> invalidates old thumbs and does NOT upscale
        up_small = client.post(
            "/api/covers/700/upload",
            json={"image_data_url": small_png_url, "filename": "small.png"},
        )
        assert up_small.status_code == 200
        assert list(thumbs_dir.glob("rel_700_*")) == []
        small_url = up_small.json()["cover_image"]
        for width in (160, 512):
            r_small = client.get(f"{small_url}&w={width}")
            assert r_small.status_code == 200
            assert r_small.content == small_png
            assert list(thumbs_dir.glob("rel_700_*")) == []

        # Re-upload large JPEG, generate thumb, then revert via DELETE -> removes thumbs too
        up_jpg2 = client.post(
            "/api/covers/700/upload",
            json={"image_data_url": large_jpg_url, "filename": "large2.jpg"},
        )
        assert up_jpg2.status_code == 200
        assert client.get(f"{up_jpg2.json()['cover_image']}&w=160").status_code == 200
        assert (thumbs_dir / "rel_700_w160.jpg").is_file()

        del_res = client.delete("/api/covers/700")
        assert del_res.status_code == 200
        assert list(covers_dir.glob("rel_700.*")) == []
        assert list(thumbs_dir.glob("rel_700_*")) == []


def test_cover_1200_webp_and_jpeg_serving_preserves_full_res(tmp_path: Path):
    store = VinylStore(tmp_path / "vinyl.db")
    store.upsert_releases_bulk(
        [
            {
                "instance_id": 1,
                "release_id": 701,
                "folder_id": 1,
                "date_added": "2026-09-01T00:00:00Z",
                "rating": 5,
                "title": "HiRes Cover LP",
                "artists": ["Band"],
                "year": 2025,
                "genres": ["Rock"],
                "styles": [],
                "labels": [],
                "formats": [{"name": "Vinyl", "qty": "1", "descriptions": ["LP"]}],
                "cover_image": "https://i.discogs.com/r/h:2048/w:2048/orig.jpeg",
                "thumb": "https://i.discogs.com/r/h:150/w:150/orig.jpeg",
                "master_id": None,
                "tracklist": [],
                "identifiers": [],
                "community": {"have": 1, "want": 1, "rating": 5.0},
                "videos": [],
                "notes": [],
                "media_condition": None,
                "sleeve_condition": None,
                "notes_text": None,
                "lowest_price": 40.0,
                "num_for_sale": 1,
                "price_updated_at": None,
                "details_fetched_at": None,
                "synced_at": None,
            }
        ],
        delete_missing=True,
    )
    discogs_client = DiscogsClient("mock-token", base_url="https://api.discogs.test")
    settings = Settings(
        data_dir=tmp_path,
        db_path=tmp_path / "vinyl.db",
        static_dir=tmp_path / "nonexistent",
        discogs_token="mock-token",
        discogs_username="tester",
        discogs_env_file=None,
        legacy_vinyl_dir=None,
        enable_scheduler=False,
    )
    app = create_app(settings, store=store, discogs_client=discogs_client)
    covers_dir = tmp_path / "covers"
    thumbs_dir = covers_dir / "thumbs"
    app.state.cover_service = CoverService(
        store,
        discogs_client,
        covers_dir=covers_dir,
        itunes_min_interval=0.0,
        check_dns=False,
    )

    hires_jpg = _make_real_image_bytes("JPEG", 2048, 1600)
    hires_url = f"data:image/jpeg;base64,{base64.b64encode(hires_jpg).decode()}"
    medium_jpg = _make_real_image_bytes("JPEG", 1000, 1000)
    medium_url = f"data:image/jpeg;base64,{base64.b64encode(medium_jpg).decode()}"

    with TestClient(app) as client:
        up = client.post(
            "/api/covers/701/upload",
            json={"image_data_url": hires_url, "filename": "hires.jpg"},
        )
        assert up.status_code == 200
        base_url = up.json()["cover_image"]

        # Full-res download without ?w stays untouched at 2048x1600
        r_full = client.get(base_url)
        assert r_full.status_code == 200
        assert r_full.content == hires_jpg

        # ?w=1200 without image/webp serves progressive JPEG at 1200x938
        r_jpg = client.get(f"{base_url}&w=1200", headers={"Accept": "image/jpeg"})
        assert r_jpg.status_code == 200
        assert r_jpg.headers["content-type"] == "image/jpeg"
        assert "immutable" in r_jpg.headers["cache-control"]
        assert r_jpg.headers.get("vary") == "Accept"
        with Image.open(io.BytesIO(r_jpg.content)) as im_jpg:
            assert im_jpg.size == (1200, 938)
            assert im_jpg.info.get("progressive") == 1
        assert (thumbs_dir / "rel_701_w1200.jpg").is_file()

        # ?w=1200 with Accept: image/webp serves WebP at 1200x938
        r_webp = client.get(f"{base_url}&w=1200", headers={"Accept": "image/webp,*/*"})
        assert r_webp.status_code == 200
        assert r_webp.headers["content-type"] == "image/webp"
        assert r_webp.headers.get("vary") == "Accept"
        with Image.open(io.BytesIO(r_webp.content)) as im_webp:
            assert im_webp.size == (1200, 938)
        assert (thumbs_dir / "rel_701_w1200.webp").is_file()

        # Replacing with <=1200px image invalidates all w1200 thumbs and does not upscale
        up_med = client.post(
            "/api/covers/701/upload",
            json={"image_data_url": medium_url, "filename": "med.jpg"},
        )
        assert up_med.status_code == 200
        assert list(thumbs_dir.glob("rel_701_*")) == []
        r_no_upscale = client.get(
            f"{up_med.json()['cover_image']}&w=1200",
            headers={"Accept": "image/webp,*/*"},
        )
        assert r_no_upscale.status_code == 200
        assert r_no_upscale.content == medium_jpg
        assert list(thumbs_dir.glob("rel_701_*")) == []
