from __future__ import annotations

import io
import math
from pathlib import Path
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient
from PIL import Image, ImageDraw

from app.config import Settings
from app.db import VinylStore
from app.main import create_app
from app.services.media_art import (
    DETECTOR_VERSION,
    MediaArtService,
    crop_manual_circle,
    parse_source_key,
)
from app.services.media_art_llm import (
    crop_llm_media_image,
    crop_llm_media_image_with_meta,
)
from app.services.showcase_exporter import build_showcase_payload


def _jpeg(im: Image.Image) -> bytes:
    out = io.BytesIO()
    im.save(out, "JPEG", quality=92)
    return out.getvalue()


def _record(label: bool = True, color: str = "#c0392b", size: int = 360) -> bytes:
    im = Image.new("RGB", (size, size), "#d8d4cc")
    draw = ImageDraw.Draw(im)
    c = size / 2
    draw.ellipse((c - size * 0.48, c - size * 0.48, c + size * 0.48, c + size * 0.48), "#111111")
    if label:
        draw.ellipse((c - size * 0.18, c - size * 0.18, c + size * 0.18, c + size * 0.18), color)
    else:
        draw.ellipse((c - size * 0.47, c - size * 0.47, c + size * 0.47, c + size * 0.47), color)
        draw.ellipse((c - 8, c - 8, c + 8, c + 8), "#d8d4cc")
    return _jpeg(im)


def _split_photo(size: int = 400) -> bytes:
    """Left half bright red, right half bright blue — easy to verify crop center & edge pad."""
    im = Image.new("RGB", (size, size), (220, 40, 40))
    draw = ImageDraw.Draw(im)
    draw.rectangle((size // 2, 0, size, size), fill=(30, 90, 220))
    return _jpeg(im)


def _make_settings(tmp_path: Path) -> Settings:
    return Settings(
        data_dir=tmp_path,
        db_path=tmp_path / "test.db",
        static_dir=tmp_path / "nonexistent",
        discogs_token="tok",
        discogs_username="user",
        discogs_env_file=None,
        legacy_vinyl_dir=None,
        enable_scheduler=False,
    )


def _seed_release(
    store: VinylStore,
    release_id: int,
    formats: list[dict[str, Any]],
    *,
    title: str = "Test Pressing",
) -> dict[str, Any]:
    store.upsert_release(
        {
            "instance_id": release_id,
            "release_id": release_id,
            "folder_id": 1,
            "date_added": "2026-10-01T00:00:00Z",
            "rating": 0,
            "title": title,
            "artists": ["Synthetic Artist"],
            "year": 2026,
            "genres": ["Electronic"],
            "styles": ["Ambient"],
            "labels": [{"name": "Demo Label", "catno": "DL-01"}],
            "formats": formats,
            "cover_image": f"https://i.discogs.com/cover_{release_id}.jpg",
            "thumb": f"https://i.discogs.com/thumb_{release_id}.jpg",
            "master_id": None,
            "synced_at": "2026-11-01T00:00:00Z",
        }
    )
    rel = store.get_release_by_id(release_id)
    assert rel is not None
    return rel


class _FakeDiscogs:
    is_configured = True

    def __init__(self, releases: dict[int, dict[str, Any]]) -> None:
        self._releases = releases

    async def get_release(self, release_id: int) -> dict[str, Any]:
        return self._releases[release_id]


class _FakeLLM:
    is_configured = True
    default_model = "google/gemini-3.5-flash-lite"

    def __init__(self, payload: dict[str, Any]) -> None:
        self._payload = payload

    async def chat_json(self, *args: Any, **kwargs: Any) -> tuple[dict[str, Any], dict[str, Any]]:
        return self._payload, {}


def test_crop_manual_circle_centered_and_edge_padding() -> None:
    raw = _split_photo(400)
    centered = crop_manual_circle(raw, 0.5, 0.5, 0.25)
    with Image.open(io.BytesIO(centered)) as im:
        assert im.size == (200, 200)
        left_px = im.getpixel((40, 100))
        right_px = im.getpixel((160, 100))
        assert left_px[0] > 180 and left_px[2] < 80
        assert right_px[2] > 180 and right_px[0] < 80

    # Extending off the left edge pads with #11100e without shifting the center!
    padded = crop_manual_circle(raw, 0.0, 0.5, 0.25)
    with Image.open(io.BytesIO(padded)) as im:
        assert im.size == (200, 200)
        pad_px = im.getpixel((20, 100))
        edge_px = im.getpixel((150, 100))
        # Dark pad near (17, 16, 14)
        assert max(abs(pad_px[i] - (17, 16, 14)[i]) for i in range(3)) <= 6
        # Right half of circle holds the red left edge of the photo
        assert edge_px[0] > 180 and edge_px[2] < 80

    # Large crop is resized down to <= 640px
    huge = _jpeg(Image.new("RGB", (1400, 1400), (40, 120, 180)))
    resized = crop_manual_circle(huge, 0.5, 0.5, 0.5)
    with Image.open(io.BytesIO(resized)) as im:
        assert im.size == (640, 640)


@pytest.mark.parametrize(
    ("cx", "cy", "r"),
    [
        (-0.01, 0.5, 0.3),
        (1.01, 0.5, 0.3),
        (0.5, -0.1, 0.3),
        (0.5, 1.2, 0.3),
        (0.5, 0.5, 0.02),
        (0.5, 0.5, 1.01),
        (math.nan, 0.5, 0.3),
        (0.5, math.inf, 0.3),
        (True, 0.5, 0.3),
    ],
)
def test_crop_manual_circle_rejects_invalid_params(cx: Any, cy: Any, r: Any) -> None:
    raw = _split_photo(200)
    with pytest.raises(ValueError):
        crop_manual_circle(raw, cx, cy, r)


def test_crop_llm_media_image_with_meta_is_backwards_compatible() -> None:
    raw = _record(label=True, size=360)
    legacy = crop_llm_media_image(raw, "round_vinyl_disc")
    new_bytes, meta = crop_llm_media_image_with_meta(raw, "round_vinyl_disc")
    assert legacy == new_bytes
    cx, cy, r = meta
    assert 0.35 <= cx <= 0.65
    assert 0.35 <= cy <= 0.65
    assert 0.03 <= r <= 1.0


def test_parse_source_key_ignores_manual_suffix() -> None:
    key = f"{DETECTOR_VERSION}:llm:google/gemini-3.5-flash-lite:deadbeef1234:manual:a1b2c3d4"
    ver, model, gh = parse_source_key(key)
    assert ver == DETECTOR_VERSION
    assert model == "google/gemini-3.5-flash-lite"
    assert gh == "deadbeef1234"


@pytest.mark.asyncio
async def test_refresh_skips_manual_and_ai_scan_clears_manual(tmp_path: Path) -> None:
    store = VinylStore(tmp_path / "test.db")
    rel = _seed_release(
        store,
        101,
        [{"name": "Vinyl", "qty": "1", "text": "Black", "descriptions": ["LP"]}],
    )
    media_dir = tmp_path / "media"
    img_a = _record(label=False, color="#cc3333", size=320)
    img_b = _record(label=False, color="#3366cc", size=320)
    url_a = "https://i.discogs.com/side_a.jpg"
    url_b = "https://i.discogs.com/side_b.jpg"
    assets = {url_a: img_a, url_b: img_b}

    def handler(req: httpx.Request) -> httpx.Response:
        data = assets.get(str(req.url))
        if data is None:
            return httpx.Response(404)
        return httpx.Response(200, content=data)

    discogs = _FakeDiscogs(
        {
            101: {
                "images": [
                    {
                        "type": "secondary",
                        "uri": url_a,
                        "uri150": url_a,
                        "width": 320,
                        "height": 320,
                    },
                    {
                        "type": "secondary",
                        "uri": url_b,
                        "uri150": url_b,
                        "width": 320,
                        "height": 320,
                    },
                ]
            }
        }
    )
    llm = _FakeLLM(
        {
            "tiles": [
                {"tile": 1, "category": "round_label_closeup"},
                {"tile": 2, "category": "round_label_closeup"},
            ],
            "assignments": {
                "discs": [{"disc": 1, "front": 1, "back": 2}],
                "back_cover": None,
            },
        }
    )

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http:
        svc = MediaArtService(
            store,
            discogs,  # type: ignore[arg-type]
            media_dir=media_dir,
            llm_client=llm,  # type: ignore[arg-type]
            http_client=http,
            photo_pause_seconds=0,
            release_pause_seconds=0,
        )
        changed = await svc.refresh(rel)
        assert changed is True
        row = store.get_media_art(101)
        assert row is not None
        assert row["manual"] is False
        assert len(row["art"]["labels"]) == 2
        for fname in row["art"]["labels"]:
            meta = row["sources"][fname]
            assert meta["url"] in (url_a, url_b)
            assert 0.0 <= meta["cx"] <= 1.0
            assert 0.0 <= meta["cy"] <= 1.0
            assert 0.03 <= meta["r"] <= 1.0

        # Manual edit sets manual=True
        await svc.apply_manual_crop(
            rel, category="labels", slot=0, source_url=url_b, cx=0.45, cy=0.52, r=0.41
        )
        manual_row = store.get_media_art(101)
        assert manual_row is not None and manual_row["manual"] is True
        manual_files = list(manual_row["art"]["labels"])

        # Background refresh skips overwriting manual row
        changed_after = await svc.refresh(rel)
        assert changed_after is False
        still_manual = store.get_media_art(101)
        assert still_manual is not None
        assert still_manual["manual"] is True
        assert still_manual["art"]["labels"] == manual_files

        # Explicit AI scan clears manual flag and records fresh provenance
        await svc.ai_scan_release(rel)
        ai_row = store.get_media_art(101)
        assert ai_row is not None
        assert ai_row["manual"] is False
        assert len(ai_row["sources"]) == 2


def test_slots_crop_order_endpoints_and_ssrf_guard(tmp_path: Path) -> None:
    settings = _make_settings(tmp_path)
    store = VinylStore(settings.db_path)
    media_dir = settings.data_dir / "covers" / "media"
    _seed_release(
        store,
        200,
        [{"name": "Vinyl", "qty": "2", "text": "Black", "descriptions": ["LP"]}],
    )
    _seed_release(
        store,
        201,
        [{"name": "CD", "qty": "2", "text": "", "descriptions": ["Album"]}],
    )
    _seed_release(
        store,
        202,
        [{"name": "Cassette", "qty": "1", "text": "", "descriptions": ["Album"]}],
    )

    url_a = "https://i.discogs.com/vinyl_a.jpg"
    url_b = "https://i.discogs.com/vinyl_b.jpg"
    assets = {url_a: _split_photo(400), url_b: _record(label=False, color="#228844", size=320)}

    def handler(req: httpx.Request) -> httpx.Response:
        url = str(req.url)
        if url.endswith("fail_500.jpg"):
            return httpx.Response(500)
        data = assets.get(url)
        if data is None:
            return httpx.Response(404)
        return httpx.Response(200, content=data)

    export_calls = 0

    def _on_export() -> None:
        nonlocal export_calls
        export_calls += 1

    app = create_app(
        settings=settings,
        store=store,
        discogs_client=_FakeDiscogs({}),  # type: ignore[arg-type]
    )
    app.state.media_art_service._http_client = httpx.AsyncClient(
        transport=httpx.MockTransport(handler)
    )
    app.state.media_art_service._photo_pause = 0
    app.state.media_art_service._on_art_changed = _on_export

    with TestClient(app) as client:
        # 404 for missing release
        assert client.get("/api/covers/99999/media-art/slots").status_code == 404

        # Slot labels match vinyl, optical, cassette
        vinyl_slots = client.get("/api/covers/200/media-art/slots")
        assert vinyl_slots.status_code == 200
        vdata = vinyl_slots.json()
        assert [s["label"] for s in vdata["slots"]] == [
            "LP 1 · Side A",
            "LP 1 · Side B",
            "LP 2 · Side C",
            "LP 2 · Side D",
        ]
        assert vdata["manual"] is False

        cd_slots = client.get("/api/covers/201/media-art/slots").json()
        assert [s["label"] for s in cd_slots["slots"]] == ["Disc 1", "Disc 2"]
        assert all(s["category"] == "discs" for s in cd_slots["slots"])

        tape_slots = client.get("/api/covers/202/media-art/slots").json()
        assert [s["label"] for s in tape_slots["slots"]] == [
            "Tape 1 · Side A",
            "Tape 1 · Side B",
        ]
        assert all(s["category"] == "shells" for s in tape_slots["slots"])

        # SSRF protection rejects non-Discogs URLs with HTTP 400
        for bad_url in (
            "https://evil.example/photo.jpg",
            "http://127.0.0.1/secret.jpg",
            "https://i.discogs.com@evil.example/photo.jpg",
            "file:///etc/passwd",
        ):
            res = client.post(
                "/api/covers/200/media-art/crop",
                json={
                    "category": "labels",
                    "slot": 0,
                    "source_url": bad_url,
                    "cx": 0.5,
                    "cy": 0.5,
                    "r": 0.4,
                },
            )
            assert res.status_code == 400, f"Expected 400 for {bad_url}, got {res.status_code}"

        # Invalid crop params return 400
        bad_r = client.post(
            "/api/covers/200/media-art/crop",
            json={
                "category": "labels",
                "slot": 0,
                "source_url": url_a,
                "cx": 0.5,
                "cy": 0.5,
                "r": 0.01,
            },
        )
        assert bad_r.status_code == 400

        # Upstream 500 returns 502
        up_err = client.post(
            "/api/covers/200/media-art/crop",
            json={
                "category": "labels",
                "slot": 0,
                "source_url": "https://i.discogs.com/fail_500.jpg",
                "cx": 0.5,
                "cy": 0.5,
                "r": 0.4,
            },
        )
        assert up_err.status_code == 502

        # Crop slot 0 and slot 2 (sparse padding!)
        c0 = client.post(
            "/api/covers/200/media-art/crop",
            json={
                "category": "labels",
                "slot": 0,
                "source_url": url_a,
                "cx": 0.1,
                "cy": 0.5,
                "r": 0.35,
            },
        )
        assert c0.status_code == 200
        d0 = c0.json()
        assert d0["manual"] is True
        assert d0["slots"][0]["source_url"] == url_a
        assert d0["slots"][0]["cx"] == 0.1
        assert d0["slots"][0]["r"] == 0.35
        first_url = d0["slots"][0]["url"]
        first_file = d0["slots"][0]["filename"]
        assert first_url is not None and (media_dir / first_file).is_file()
        assert export_calls == 1

        c2 = client.post(
            "/api/covers/200/media-art/crop",
            json={
                "category": "labels",
                "slot": 2,
                "source_url": url_b,
                "cx": 0.5,
                "cy": 0.5,
                "r": 0.45,
            },
        )
        assert c2.status_code == 200
        d2 = c2.json()
        assert d2["media_art"]["labels"][1] == ""
        third_file = d2["slots"][2]["filename"]
        assert third_file is not None

        # Re-crop slot 0 deletes old file and busts ?v= cache hash
        c0_recrop = client.post(
            "/api/covers/200/media-art/crop",
            json={
                "category": "labels",
                "slot": 0,
                "source_url": url_a,
                "cx": 0.6,
                "cy": 0.5,
                "r": 0.4,
            },
        )
        assert c0_recrop.status_code == 200
        d0_new = c0_recrop.json()
        assert d0_new["slots"][0]["url"] != first_url
        assert not (media_dir / first_file).exists()
        new_first_file = d0_new["slots"][0]["filename"]

        # Swap slot 0 <-> slot 2 via PUT /order
        swapped = client.put(
            "/api/covers/200/media-art/order",
            json={"category": "labels", "order": [2, 1, 0, 3]},
        )
        assert swapped.status_code == 200
        sw = swapped.json()
        assert sw["slots"][0]["filename"] == third_file
        assert sw["slots"][0]["source_url"] == url_b
        assert sw["slots"][2]["filename"] == new_first_file
        assert sw["slots"][2]["source_url"] == url_a

        # Validation rejects duplicates and out-of-bounds
        dup = client.put(
            "/api/covers/200/media-art/order",
            json={"category": "labels", "order": [0, 0, 2, 3]},
        )
        assert dup.status_code == 400
        oob = client.put(
            "/api/covers/200/media-art/order",
            json={"category": "labels", "order": [9, 1, 2, 3]},
        )
        assert oob.status_code == 400

        # Clearing slot 2 removes its file from disk and drops its provenance
        cleared = client.put(
            "/api/covers/200/media-art/order",
            json={"category": "labels", "order": [0, 1, None, 3]},
        )
        assert cleared.status_code == 200
        cl = cleared.json()
        assert cl["slots"][2]["filename"] is None
        assert not (media_dir / new_first_file).exists()
        assert (media_dir / third_file).is_file()

        # Static showcase payload includes manual art cleanly
        payload, _covers = build_showcase_payload(store, covers_dir=settings.data_dir / "covers")
        item = next(x for x in payload["items"] if x["release_id"] == 200)
        assert item["media_art"]["labels"][0].startswith(f"./covers/media/{third_file}?v=")
