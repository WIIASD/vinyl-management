from __future__ import annotations

import io
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient
from PIL import Image, ImageDraw

from app.config import Settings
from app.db import VinylStore
from app.main import create_app
from app.services.llm_client import LLMError
from app.services.media_art_llm import (
    build_circle_autofit_prompt,
    encode_autofit_jpeg,
    parse_circle_autofit_box,
    snap_circle_to_edge,
)


def _jpeg(im: Image.Image) -> bytes:
    buf = io.BytesIO()
    im.save(buf, "JPEG", quality=92)
    return buf.getvalue()


def _vinyl_photo(
    *,
    size: tuple[int, int] = (800, 1000),
    center: tuple[float, float] = (0.52, 0.48),
    label_r_frac: float = 0.24,
) -> bytes:
    """Crisp synthetic portrait vinyl photo for normalization & edge-snap verification."""
    w, h = size
    m = min(w, h)
    im = Image.new("RGB", (w, h), "#1b1917")
    draw = ImageDraw.Draw(im)
    cx, cy = center[0] * w, center[1] * h
    outer_r = m * 0.46
    label_r = m * label_r_frac
    draw.ellipse((cx - outer_r, cy - outer_r, cx + outer_r, cy + outer_r), fill="#121214")
    draw.ellipse((cx - label_r, cy - label_r, cx + label_r, cy + label_r), fill="#d9c6a3")
    draw.ellipse((cx - 10, cy - 10, cx + 10, cy + 10), fill="#1b1917")
    return _jpeg(im)


def _flat_photo(size: tuple[int, int] = (600, 600)) -> bytes:
    """Low-contrast uniform image where constrained edge snap should report cov < 0.55."""
    return _jpeg(Image.new("RGB", size, "#2a2725"))


def _make_settings(tmp_path: PathLike) -> Settings:
    from pathlib import Path

    root = Path(tmp_path)
    return Settings(
        data_dir=root,
        db_path=root / "test.db",
        static_dir=root / "nonexistent",
        discogs_token="tok",
        discogs_username="demo",
        discogs_env_file=None,
        legacy_vinyl_dir=None,
        enable_scheduler=False,
    )


PathLike = Any


def _seed_release(store: VinylStore, release_id: int) -> None:
    store.upsert_release(
        {
            "instance_id": release_id,
            "release_id": release_id,
            "folder_id": 1,
            "title": "Synthetic Box",
            "artists": ["Demo Quartet"],
            "genres": [],
            "styles": [],
            "labels": [],
            "formats": [{"name": "Vinyl", "qty": "1", "descriptions": ["LP"]}],
            "synced_at": "2026-12-01T00:00:00Z",
        }
    )


class _StubLLM:
    def __init__(self, responses: list[Any], *, configured: bool = True) -> None:
        self._responses = list(responses)
        self.configured = configured
        self.default_model = "google/gemini-3.5-flash-lite"
        self.calls: list[dict[str, Any]] = []

    @property
    def is_configured(self) -> bool:
        return self.configured

    async def chat_json(
        self,
        messages: list[dict[str, Any]],
        *,
        max_tokens: int = 300,
        temperature: float = 0.0,
        model: str | None = None,
    ) -> tuple[dict[str, Any], dict[str, Any]]:
        self.calls.append(
            {
                "messages": messages,
                "max_tokens": max_tokens,
                "temperature": temperature,
                "model": model,
            }
        )
        item = self._responses.pop(0)
        if isinstance(item, Exception):
            raise item
        return item, {"total_tokens": 50}


def test_build_circle_autofit_prompt_and_encode_jpeg() -> None:
    lp_prompt = build_circle_autofit_prompt("label")
    assert "CENTER LABEL" in lp_prompt
    assert "box_2d" in lp_prompt

    disc_prompt = build_circle_autofit_prompt("disc")
    assert "FULL circular picture disc" in disc_prompt

    with pytest.raises(ValueError):
        build_circle_autofit_prompt("sleeve")

    raw = _vinyl_photo(size=(800, 1000))
    thumb, orig_w, orig_h = encode_autofit_jpeg(raw, max_px=512, quality=85)
    assert (orig_w, orig_h) == (800, 1000)
    with Image.open(io.BytesIO(thumb)) as im:
        assert max(im.size) == 512


def test_parse_circle_autofit_box_flat_nested_and_portrait_normalization() -> None:
    # Portrait 800x1000: label centered at (0.52, 0.48), radius = 0.24 * 800 = 192px
    # xmin/xmax: (416 +- 192) / 800 * 1000 = [280, 760]
    # ymin/ymax: (480 +- 192) / 1000 * 1000 = [288, 672]
    cx, cy, r, conf, note = parse_circle_autofit_box(
        {"box_2d": [288, 280, 672, 760], "confidence": 0.92, "note": "clear rim"},
        800,
        1000,
    )
    assert abs(cx - 0.52) < 0.002
    assert abs(cy - 0.48) < 0.002
    assert abs(r - 0.24) < 0.002
    assert conf == 0.92
    assert note == "clear rim"

    # Single-nested [[ymin, xmin, ymax, xmax]] unwraps cleanly + reversed coords sorted + note cap
    cx2, cy2, r2, conf2, note2 = parse_circle_autofit_box(
        {"box_2d": [[672, 760, 288, 280]], "confidence": 1.8, "note": "x" * 250},
        800,
        1000,
    )
    assert (cx2, cy2, r2) == (cx, cy, r)
    assert conf2 == 1.0
    assert len(note2) == 200


@pytest.mark.parametrize(
    "payload",
    [
        {},
        {"box_2d": [100, 100, 100, 300]},  # zero height
        {"box_2d": [100, 100, 110, 110]},  # r < 0.03
        {"box_2d": [0, 0, 1000, 1000]},  # on square 800x800 -> ok, tested on extreme below
        {"box_2d": [100, 100, 250, 900]},  # aspect > 1.75
        {"box_2d": [True, 100, 500, 500]},
        {"box_2d": [[[100, 100, 500, 500]]]},  # double-nested rejected
    ],
)
def test_parse_circle_autofit_box_rejects_degenerate(payload: dict[str, Any]) -> None:
    # For the full-frame case, use 1000x500 so r = (1000+500)/4 / 500 = 0.75; test r>0.95 explicitly
    if payload.get("box_2d") == [0, 0, 1000, 1000]:
        with pytest.raises(ValueError, match="unusable crop box"):
            parse_circle_autofit_box({"box_2d": [0, 0, 1000, 1000]}, 1000, 400)
        return
    with pytest.raises(ValueError, match="unusable crop box"):
        parse_circle_autofit_box(payload, 800, 800)


def test_snap_circle_to_edge_high_and_low_contrast() -> None:
    sharp = _vinyl_photo(size=(800, 1000), center=(0.52, 0.48), label_r_frac=0.24)
    # Slightly perturbed initial circle snaps tightly to the true label edge!
    snapped = snap_circle_to_edge(sharp, 0.50, 0.49, 0.23, min_cov=0.55)
    assert snapped["snapped"] is True
    assert snapped["cov"] >= 0.55
    assert abs(snapped["cx"] - 0.52) < 0.03
    assert abs(snapped["cy"] - 0.48) < 0.03
    assert abs(snapped["r"] - 0.24) < 0.03

    flat = _flat_photo()
    low = snap_circle_to_edge(flat, 0.5, 0.5, 0.3, min_cov=0.55)
    assert low["snapped"] is False
    assert low["cov"] < 0.55


def test_ai_autofit_endpoint_modes_guards_and_non_destructive(tmp_path: Any) -> None:
    settings = _make_settings(tmp_path)
    store = VinylStore(settings.db_path)
    _seed_release(store, 300)

    sharp_url = "https://i.discogs.com/sharp.jpg"
    flat_url = "https://i.discogs.com/flat.jpg"
    assets = {
        sharp_url: _vinyl_photo(size=(800, 1000), center=(0.52, 0.48), label_r_frac=0.24),
        flat_url: _flat_photo(),
    }

    def handler(req: httpx.Request) -> httpx.Response:
        data = assets.get(str(req.url))
        if data is None:
            return httpx.Response(404)
        return httpx.Response(200, content=data)

    llm = _StubLLM(
        [
            {"box_2d": [[300, 270, 680, 730]], "confidence": 0.91, "note": "centered label"},
            {"box_2d": [200, 200, 800, 800], "confidence": 0.6, "note": "low contrast"},
            LLMError("upstream boom"),
        ]
    )
    app = create_app(settings=settings, store=store, llm_client=llm)  # type: ignore[arg-type]
    app.state.media_art_service._http_client = httpx.AsyncClient(
        transport=httpx.MockTransport(handler)
    )
    app.state.media_art_service._photo_pause = 0

    with TestClient(app) as client:
        # 404 unknown release
        assert (
            client.post(
                "/api/covers/99999/media-art/ai-autofit",
                json={"source_url": sharp_url, "target": "label"},
            ).status_code
            == 404
        )
        # 400 SSRF guard
        assert (
            client.post(
                "/api/covers/300/media-art/ai-autofit",
                json={"source_url": "https://evil.example/x.jpg", "target": "label"},
            ).status_code
            == 400
        )
        # 400 invalid target
        assert (
            client.post(
                "/api/covers/300/media-art/ai-autofit",
                json={"source_url": sharp_url, "target": "jacket"},
            ).status_code
            == 400
        )
        # 200 high-contrast -> snapped recommended & non-destructive (no DB write / no files)
        r1 = client.post(
            "/api/covers/300/media-art/ai-autofit",
            json={"source_url": sharp_url, "target": "label"},
        )
        assert r1.status_code == 200
        b1 = r1.json()
        assert b1["recommended"] == "snapped"
        assert b1["snapped"] is not None
        assert b1["edge_coverage"] >= 0.55
        assert b1["model_short_label"] == "3.5 Flash-Lite"
        assert b1["note"] == "centered label"
        assert llm.calls[0]["max_tokens"] == 300
        assert store.get_media_art(300) is None

        # 200 low-contrast -> snapped is None & recommended == "raw"
        r2 = client.post(
            "/api/covers/300/media-art/ai-autofit",
            json={"source_url": flat_url, "target": "disc"},
        )
        assert r2.status_code == 200
        b2 = r2.json()
        assert b2["snapped"] is None
        assert b2["recommended"] == "raw"

        # 502 on LLMError
        r3 = client.post(
            "/api/covers/300/media-art/ai-autofit",
            json={"source_url": sharp_url, "target": "label"},
        )
        assert r3.status_code == 502

        # 503 when LLM unconfigured
        llm.configured = False
        r4 = client.post(
            "/api/covers/300/media-art/ai-autofit",
            json={"source_url": sharp_url, "target": "label"},
        )
        assert r4.status_code == 503


def test_non_pic_vinyl_slot_category_incomplete_and_cv_rescan(tmp_path: Any) -> None:
    from pathlib import Path

    from app.services.media_art import is_media_art_incomplete

    settings = _make_settings(tmp_path)
    store = VinylStore(settings.db_path)
    media_dir = Path(settings.data_dir) / "covers" / "media"
    media_dir.mkdir(parents=True, exist_ok=True)

    # 6LP colored-vinyl box set with 8 labels + 12 whole discs (like pre-PR-#220 state)
    store.upsert_release(
        {
            "instance_id": 600,
            "release_id": 600,
            "folder_id": 1,
            "title": "Six LP Colored Box",
            "artists": ["Synthetic Ensemble"],
            "genres": [],
            "styles": [],
            "labels": [],
            "formats": [{"name": "Vinyl", "qty": "6", "text": "Blue", "descriptions": ["LP"]}],
            "synced_at": "2026-12-01T00:00:00Z",
        }
    )
    rel = store.get_release_by_id(600)
    assert rel is not None

    label_names = [f"rel_600_label_{i}_aaaaaaaa.jpg" for i in range(8)]
    disc_names = [f"rel_600_face_{i}_bbbbbbbb.jpg" for i in range(12)]
    for name in [*label_names, *disc_names]:
        (media_dir / name).write_bytes(_flat_photo((64, 64)))

    store.upsert_media_art(
        600,
        source_key="4:oldhash",
        art={"labels": label_names, "discs": disc_names, "shells": []},
        manual=True,
    )

    # Incomplete check must NOT treat 12 whole discs as complete for non-picture vinyl!
    assert (
        is_media_art_incomplete(
            rel,
            {"labels": label_names, "discs": disc_names, "shells": []},
            media_dir=media_dir,
        )
        is True
    )

    photo_a = _vinyl_photo(size=(400, 400), center=(0.5, 0.5), label_r_frac=0.18)
    photo_b = _vinyl_photo(size=(400, 400), center=(0.5, 0.5), label_r_frac=0.18)
    url_a = "https://i.discogs.com/rescan_a.jpg"
    url_b = "https://i.discogs.com/rescan_b.jpg"

    class _StubDiscogs:
        is_configured = True

        async def get_release(self, release_id: int) -> dict[str, Any]:
            assert release_id == 600
            return {
                "images": [
                    {
                        "type": "secondary",
                        "uri": url_a,
                        "uri150": url_a,
                        "width": 400,
                        "height": 400,
                    },
                    {
                        "type": "secondary",
                        "uri": url_b,
                        "uri150": url_b,
                        "width": 400,
                        "height": 400,
                    },
                ]
            }

    def handler(req: httpx.Request) -> httpx.Response:
        if str(req.url) in (url_a, url_b):
            return httpx.Response(200, content=photo_a if str(req.url) == url_a else photo_b)
        return httpx.Response(404)

    app = create_app(
        settings=settings,
        store=store,
        discogs_client=_StubDiscogs(),  # type: ignore[arg-type]
    )
    app.state.media_art_service._http_client = httpx.AsyncClient(
        transport=httpx.MockTransport(handler)
    )
    app.state.media_art_service._photo_pause = 0

    with TestClient(app) as client:
        # Even slots 8..11 (missing labels, present discs) must stay category == "labels"!
        slots_before = client.get("/api/covers/600/media-art/slots").json()
        assert len(slots_before["slots"]) == 12
        assert all(s["category"] == "labels" for s in slots_before["slots"])
        assert slots_before["slots"][8]["filename"] is None
        assert slots_before["slots"][8]["url"] is None
        assert slots_before["manual"] is True

        # POST /rescan forces fresh CV detection, clears manual lock, records sources, cleans files
        rescan = client.post("/api/covers/600/media-art/rescan")
        assert rescan.status_code == 200
        data = rescan.json()
        assert data["manual"] is False
        assert data["slots"][0]["source_url"] in (url_a, url_b)
        assert data["slots"][1]["source_url"] in (url_a, url_b)
        assert not (media_dir / label_names[0]).exists()
        assert not (media_dir / disc_names[0]).exists()

        # Unknown release -> 404
        assert client.post("/api/covers/99999/media-art/rescan").status_code == 404


def test_ai_autofit_all_parallel_partial_failure_legacy_recovery_and_empty(tmp_path: Any) -> None:
    from pathlib import Path

    settings = _make_settings(tmp_path)
    store = VinylStore(settings.db_path)
    media_dir = Path(settings.data_dir) / "covers" / "media"
    media_dir.mkdir(parents=True, exist_ok=True)
    _seed_release(store, 400)
    _seed_release(store, 401)
    _seed_release(store, 402)
    _seed_release(store, 403)

    url_a = "https://i.discogs.com/all_a.jpg"
    url_b = "https://i.discogs.com/all_b.jpg"
    photo_a = _vinyl_photo(size=(400, 400), center=(0.5, 0.5), label_r_frac=0.20)
    photo_b = _vinyl_photo(size=(400, 400), center=(0.5, 0.5), label_r_frac=0.20)
    fetch_counts: dict[str, int] = {}

    class _StubDiscogs:
        is_configured = True

        async def get_release(self, release_id: int) -> dict[str, Any]:
            if release_id == 403:
                return {"images": []}
            return {
                "images": [
                    {
                        "type": "secondary",
                        "uri": url_a,
                        "uri150": url_a,
                        "width": 400,
                        "height": 400,
                    },
                    {
                        "type": "secondary",
                        "uri": url_b,
                        "uri150": url_b,
                        "width": 400,
                        "height": 400,
                    },
                ]
            }

    def handler(req: httpx.Request) -> httpx.Response:
        u = str(req.url)
        fetch_counts[u] = fetch_counts.get(u, 0) + 1
        if u == url_a:
            return httpx.Response(200, content=photo_a)
        if u == url_b:
            return httpx.Response(200, content=photo_b)
        return httpx.Response(404)

    # Seed release 400 with 2 slots sharing url_a (tests fetch dedup) + 1 bad box partial failure
    f0 = "rel_400_label_0_11111111.jpg"
    f1 = "rel_400_label_1_22222222.jpg"
    extra = "rel_400_label_2_33333333.jpg"
    (media_dir / f0).write_bytes(photo_a)
    (media_dir / f1).write_bytes(photo_b)
    (media_dir / extra).write_bytes(photo_b)
    store.upsert_media_art(
        400,
        source_key="4:hash400",
        art={"labels": [f0, f1, extra], "discs": [], "shells": []},
        sources={
            f0: {"url": url_a, "cx": 0.5, "cy": 0.5, "r": 0.4, "kind": "round_label_closeup"},
            f1: {"url": url_a, "cx": 0.5, "cy": 0.5, "r": 0.4, "kind": "round_label_closeup"},
            extra: {"url": url_b, "cx": 0.5, "cy": 0.5, "r": 0.4, "kind": "round_label_closeup"},
        },
    )

    # Release 401: legacy CV row with empty sources -> recovers via free rescan
    fl = "rel_401_label_0_33333333.jpg"
    (media_dir / fl).write_bytes(photo_a)
    store.upsert_media_art(
        401,
        source_key="4:legacycv",
        art={"labels": [fl], "discs": [], "shells": []},
    )

    # Release 402: legacy AI row with empty sources -> recovers via ai_scan_release
    fai = "rel_402_label_0_44444444.jpg"
    (media_dir / fai).write_bytes(photo_a)
    store.upsert_media_art(
        402,
        source_key="4:llm:google/gemini-3.5-flash-lite:legacyai",
        art={"labels": [fai], "discs": [], "shells": []},
    )

    class _SmartLLM:
        configured = True
        default_model = "google/gemini-3.5-flash-lite"

        def __init__(self) -> None:
            self.calls = 0

        @property
        def is_configured(self) -> bool:
            return self.configured

        async def chat_json(
            self,
            messages: list[dict[str, Any]],
            *,
            max_tokens: int = 300,
            temperature: float = 0.0,
            model: str | None = None,
        ) -> tuple[dict[str, Any], dict[str, Any]]:
            self.calls += 1
            text = messages[0]["content"][0]["text"]
            if "TWO-STEP classification" in text:
                return (
                    {
                        "tiles": [
                            {"tile": 1, "category": "round_vinyl_disc"},
                            {"tile": 2, "category": "round_vinyl_disc"},
                        ],
                        "assignments": {
                            "discs": [{"disc": 1, "front": 1, "back": 2}],
                            "back_cover": None,
                        },
                    },
                    {},
                )
            # First autofit call on release 400 succeeds, second returns degenerate box (skipped!)
            if self.calls == 2:
                return {"box_2d": [100, 100, 100, 100]}, {}
            return {"box_2d": [290, 290, 710, 710], "confidence": 0.9, "note": "ok"}, {}

    llm = _SmartLLM()
    app = create_app(
        settings=settings,
        store=store,
        discogs_client=_StubDiscogs(),  # type: ignore[arg-type]
        llm_client=llm,  # type: ignore[arg-type]
    )
    app.state.media_art_service._http_client = httpx.AsyncClient(
        transport=httpx.MockTransport(handler)
    )
    app.state.media_art_service._photo_pause = 0

    with TestClient(app) as client:
        # 400: 1 recalibrated, 1 skipped (preserving its existing file!), url_a fetched only ONCE.
        # Slots 0 and 1 run concurrently, so either slot may receive the 2nd (degenerate) LLM call.
        res400 = client.post("/api/covers/400/media-art/ai-autofit-all", json={})
        assert res400.status_code == 200
        d400 = res400.json()
        assert d400["recalibrated"] == 1
        assert d400["skipped"] == 1
        assert d400["manual"] is True
        slot0_fn = d400["slots"][0]["filename"]
        slot1_fn = d400["slots"][1]["filename"]
        preserved = [orig for orig, actual in ((f0, slot0_fn), (f1, slot1_fn)) if actual == orig]
        replaced = [orig for orig, actual in ((f0, slot0_fn), (f1, slot1_fn)) if actual != orig]
        assert len(preserved) == 1
        assert len(replaced) == 1
        assert (media_dir / preserved[0]).is_file()
        assert not (media_dir / replaced[0]).exists()
        assert d400["slots"][2]["filename"] == extra
        assert url_b not in fetch_counts
        assert fetch_counts[url_a] == 1

        # 401: legacy CV recovery -> rescans via CV then autofits both sides
        res401 = client.post("/api/covers/401/media-art/ai-autofit-all", json={})
        assert res401.status_code == 200
        d401 = res401.json()
        assert d401["recalibrated"] == 2
        assert d401["skipped"] == 0
        assert d401["manual"] is True

        # 402: legacy AI recovery -> calls ai_scan_release then autofits both sides
        res402 = client.post("/api/covers/402/media-art/ai-autofit-all", json={})
        assert res402.status_code == 200
        d402 = res402.json()
        assert d402["recalibrated"] == 2
        assert d402["skipped"] == 0

        # 403: empty release -> 200 with recalibrated=0, skipped=0
        res403 = client.post("/api/covers/403/media-art/ai-autofit-all", json={})
        assert res403.status_code == 200
        d403 = res403.json()
        assert d403["recalibrated"] == 0
        assert d403["skipped"] == 0

        # 503 when LLM unconfigured
        llm.configured = False
        assert (
            client.post("/api/covers/400/media-art/ai-autofit-all", json={}).status_code == 503
        )
