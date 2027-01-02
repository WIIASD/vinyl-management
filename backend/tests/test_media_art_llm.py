from __future__ import annotations

import io
from pathlib import Path
from typing import Any

import httpx
from fastapi.testclient import TestClient
from PIL import Image, ImageDraw

from app.config import Settings
from app.db import VinylStore
from app.main import create_app
from app.services.media_art import (
    DETECTOR_VERSION,
    EffectiveGatefold,
    MediaArtService,
    effective_gatefold,
    effective_inner_sleeves,
)
from app.services.media_art_llm import (
    ALL_CATEGORIES,
    build_media_art_prompt,
    extract_format_descriptions,
    extract_tracklist_side_headers,
    trim_notes_excerpt,
    validate_llm_assignments,
)
from app.services.showcase_exporter import build_showcase_payload


def _jpeg(im: Image.Image) -> bytes:
    buf = io.BytesIO()
    im.save(buf, "JPEG", quality=90)
    return buf.getvalue()


def _square_record(size: int = 300) -> bytes:
    im = Image.new("RGB", (size, size), "#d8d4cc")
    draw = ImageDraw.Draw(im)
    c = size / 2
    draw.ellipse((c - size * 0.46, c - size * 0.46, c + size * 0.46, c + size * 0.46), "#111111")
    draw.ellipse((c - size * 0.17, c - size * 0.17, c + size * 0.17, c + size * 0.17), "#c0392b")
    return _jpeg(im)


def _rect_image(w: int, h: int, color: str = "#335577") -> bytes:
    return _jpeg(Image.new("RGB", (w, h), color))


def _photo(name: str, w: int = 600, h: int = 600, kind: str = "secondary") -> dict[str, Any]:
    url = f"https://i.discogs.com/{name}.jpg"
    return {"type": kind, "uri": url, "uri150": url, "width": w, "height": h}


class _Gallery:
    is_configured = True

    def __init__(self, releases: dict[int, dict[str, Any]]) -> None:
        self.releases = releases

    async def get_release(self, release_id: int) -> dict[str, Any]:
        return self.releases[release_id]


class _FakeLLM:
    default_model = "google/gemini-3.5-flash-lite"

    def __init__(self, responses: list[dict[str, Any]]) -> None:
        self._responses = list(responses)
        self.calls: list[dict[str, Any]] = []

    @property
    def is_configured(self) -> bool:
        return True

    async def chat_json(
        self,
        messages: list[dict[str, Any]],
        *,
        max_tokens: int = 1200,
        temperature: float = 0.0,
        model: str | None = None,
        json_schema: dict[str, Any] | None = None,
        plugins: list[dict[str, Any]] | None = None,
    ) -> tuple[dict[str, Any], dict[str, Any]]:
        self.calls.append(
            {
                "messages": messages,
                "max_tokens": max_tokens,
                "temperature": temperature,
                "model": model or self.default_model,
            }
        )
        return self._responses.pop(0), {"model": model or self.default_model, "total_tokens": 120}


def _transport(files: dict[str, bytes]) -> httpx.MockTransport:
    def handler(request: httpx.Request) -> httpx.Response:
        name = str(request.url).rsplit("/", 1)[-1].removesuffix(".jpg")
        return httpx.Response(200, content=files[name])

    return httpx.MockTransport(handler)


def _store_with_vinyl(
    tmp_path: Path,
    release_id: int = 9001,
    *,
    qty: str = "2",
    descriptions: list[str] | None = None,
    notes_text: str | None = None,
) -> VinylStore:
    store = VinylStore(tmp_path / "vinyl.db")
    store.upsert_release(
        {
            "instance_id": 1,
            "release_id": release_id,
            "folder_id": 1,
            "title": "Sample Gatefold Album",
            "artists": ["Demo Quartet"],
            "genres": ["Electronic"],
            "styles": ["Ambient"],
            "labels": [{"name": "Demo Label", "catno": "DL-01"}],
            "formats": [
                {
                    "name": "Vinyl",
                    "qty": qty,
                    "text": "180g",
                    "descriptions": descriptions or ["LP", "Album", "Gatefold"],
                }
            ],
            "notes_text": notes_text,
            "synced_at": "2026-12-01T00:00:00Z",
        }
    )
    return store


def test_prompt_metadata_helpers_and_new_categories():
    formats = [
        {"name": "Vinyl", "qty": "2", "text": "Gatefold", "descriptions": ["LP", "Album"]},
        {"name": "Vinyl", "qty": "1", "text": "gatefold", "descriptions": ["LP", "Box Set"]},
    ]
    assert extract_format_descriptions(formats) == ["Gatefold", "LP", "Album", "Box Set"]

    long_notes = "  Issued in a heavy gatefold jacket with printed inner sleeves. " * 20
    excerpt = trim_notes_excerpt(long_notes, max_chars=500)
    assert len(excerpt) <= 500
    assert excerpt.endswith("...")
    assert "  " not in excerpt
    assert trim_notes_excerpt("   ") == ""
    assert trim_notes_excerpt(None) == ""

    tracklist = [
        {"type_": "heading", "title": "LP 1 - Side A"},
        {"position": "A1", "title": "Opening"},
        {"position": "A2", "title": "Drift"},
        {"type": "heading", "title": "LP 1 - Side B"},
        {"position": "B1", "title": "Echo"},
        {"position": "AA1", "title": "Bonus"},
        {"position": "1", "title": "CD Track"},
    ]
    headers = extract_tracklist_side_headers(tracklist)
    assert "LP 1 - Side A" in headers
    assert "LP 1 - Side B" in headers
    assert "Side A" in headers
    assert "Side B" in headers
    assert "Side AA" in headers
    assert "Side 1" not in headers

    prompt = build_media_art_prompt(
        title="Sample Gatefold Album",
        artists=["Demo Quartet"],
        discs=[{"label": "Disc 1: Vinyl (Sides A/B)"}],
        tiles_meta=[{"tile": 1, "aspect_desc": "2.00 very wide"}],
        num_sheets=1,
        format_descriptions=["Gatefold", "Box Set"],
        notes=long_notes,
        tracklist=tracklist,
    )
    for cat in ALL_CATEGORIES:
        assert cat in prompt
    assert "inner_sleeve_or_insert" not in prompt
    assert "Gatefold, Box Set" in prompt
    assert "LP 1 - Side A" in prompt
    assert '"gatefold": {"spread":' in prompt
    assert '"inner_sleeves": [' in prompt
    assert "Discogs notes excerpt:" in prompt
    excerpt_line = next(
        line for line in prompt.splitlines() if line.startswith("Discogs notes excerpt: ")
    )
    assert len(excerpt_line.removeprefix("Discogs notes excerpt: ")) <= 500


def test_validate_llm_assignments_gatefold_spread_vs_split_and_bounds():
    discs = [{"disc": 1, "medium": "vinyl", "sides": ["A", "B"], "is_picture_disc": False}]
    tiles_meta = [
        {"tile": 1, "aspect": 1.50},  # spread lower bound ok
        {"tile": 2, "aspect": 2.54},  # spread upper bound ok (< 2.55)
        {"tile": 3, "aspect": 1.49},  # spread too narrow
        {"tile": 4, "aspect": 2.55},  # spread too wide for 2-panel gatefold_spread
        {"tile": 5, "aspect": 0.85},  # panel lower bound ok
        {"tile": 6, "aspect": 1.18},  # panel upper bound ok
        {"tile": 7, "aspect": 0.84},  # panel too narrow
        {"tile": 8, "aspect": 1.19},  # panel too wide
        {"tile": 9, "aspect": 1.00},  # insert_or_booklet decoy
    ]
    tiles = [
        {"tile": 1, "category": "gatefold_spread"},
        {"tile": 2, "category": "gatefold_spread"},
        {"tile": 3, "category": "gatefold_spread"},
        {"tile": 4, "category": "gatefold_spread"},
        {"tile": 5, "category": "gatefold_panel"},
        {"tile": 6, "category": "gatefold_panel"},
        {"tile": 7, "category": "gatefold_panel"},
        {"tile": 8, "category": "gatefold_panel"},
        {"tile": 9, "category": "insert_or_booklet"},
    ]

    # Valid spread suppresses left/right (mutually exclusive)
    res_spread = validate_llm_assignments(
        {
            "tiles": tiles,
            "assignments": {
                "discs": [],
                "back_cover": None,
                "gatefold": {"spread": 1, "left": 5, "right": 6},
            },
        },
        kind="vinyl",
        discs=discs,
        tiles_meta=tiles_meta,
    )
    assert res_spread["gatefold"] == {
        "spread": 1,
        "left": None,
        "center": None,
        "right": None,
        "panels": 2,
    }
    assert any(d["reason"] == "mutually_exclusive_with_spread" for d in res_spread["dropped"])

    # Upper spread bound 2.54 passes
    res_upper = validate_llm_assignments(
        {
            "tiles": tiles,
            "assignments": {"gatefold": {"spread": 2, "left": None, "right": None}},
        },
        kind="vinyl",
        discs=discs,
        tiles_meta=tiles_meta,
    )
    assert res_upper["gatefold"] == {
        "spread": 2,
        "left": None,
        "center": None,
        "right": None,
        "panels": 2,
    }

    # Invalid spread (1.49) falls away cleanly so valid split panels (0.85, 1.18) succeed
    res_split = validate_llm_assignments(
        {
            "tiles": tiles,
            "assignments": {"gatefold": {"spread": 3, "left": 5, "right": 6}},
        },
        kind="vinyl",
        discs=discs,
        tiles_meta=tiles_meta,
    )
    assert res_split["gatefold"] == {
        "spread": None,
        "left": 5,
        "center": None,
        "right": 6,
        "panels": 2,
    }
    assert any("aspect_gate(gatefold_spread" in d["reason"] for d in res_split["dropped"])

    # Out-of-bounds spread & panels and wrong category are dropped cleanly
    res_bad = validate_llm_assignments(
        {
            "tiles": tiles,
            "assignments": {"gatefold": {"spread": 4, "left": 7, "right": 8}},
        },
        kind="vinyl",
        discs=discs,
        tiles_meta=tiles_meta,
    )
    assert res_bad["gatefold"] == {
        "spread": None,
        "left": None,
        "center": None,
        "right": None,
        "panels": 2,
    }
    assert len(res_bad["dropped"]) == 3

    # Orphan right panel without left is dropped cleanly
    res_orphan = validate_llm_assignments(
        {
            "tiles": tiles,
            "assignments": {"gatefold": {"spread": None, "left": 9, "right": 6}},
        },
        kind="vinyl",
        discs=discs,
        tiles_meta=tiles_meta,
    )
    assert res_orphan["gatefold"] == {
        "spread": None,
        "left": None,
        "center": None,
        "right": None,
        "panels": 2,
    }
    assert any(d["reason"] == "right_without_left" for d in res_orphan["dropped"])

    # Same tile for left and right drops duplicate right AND rejects the remaining orphaned left
    res_dup_panel = validate_llm_assignments(
        {
            "tiles": tiles,
            "assignments": {"gatefold": {"spread": None, "left": 5, "right": 5}},
        },
        kind="vinyl",
        discs=discs,
        tiles_meta=tiles_meta,
    )
    assert res_dup_panel["gatefold"] == {
        "spread": None,
        "left": None,
        "center": None,
        "right": None,
        "panels": 2,
    }
    assert any(d["reason"] == "duplicate_of_gatefold.left" for d in res_dup_panel["dropped"])
    assert any(d["reason"] == "incomplete_gatefold_panels" for d in res_dup_panel["dropped"])


def test_validate_llm_assignments_inner_sleeves_and_disjointness():
    discs = [
        {"disc": 1, "medium": "vinyl", "sides": ["A", "B"], "is_picture_disc": False},
        {"disc": 2, "medium": "vinyl", "sides": ["C", "D"], "is_picture_disc": False},
    ]
    tiles_meta = [
        {"tile": 1, "aspect": 1.00},  # back cover
        {"tile": 2, "aspect": 1.00},  # disc 1 front
        {"tile": 3, "aspect": 1.98},  # gatefold spread
        {"tile": 4, "aspect": 0.88},  # inner sleeve lower bound ok
        {"tile": 5, "aspect": 1.14},  # inner sleeve upper bound ok
        {"tile": 6, "aspect": 0.87},  # inner sleeve too tall
        {"tile": 7, "aspect": 1.15},  # inner sleeve too wide
        {"tile": 8, "aspect": 1.00},  # insert_or_booklet decoy
        {"tile": 9, "aspect": 1.00},  # valid sleeve for disc 2
    ]
    tiles = [
        {"tile": 1, "category": "outer_back_cover"},
        {"tile": 2, "category": "round_vinyl_disc"},
        {"tile": 3, "category": "gatefold_spread"},
        {"tile": 4, "category": "inner_sleeve"},
        {"tile": 5, "category": "inner_sleeve"},
        {"tile": 6, "category": "inner_sleeve"},
        {"tile": 7, "category": "inner_sleeve"},
        {"tile": 8, "category": "insert_or_booklet"},
        {"tile": 9, "category": "inner_sleeve"},
    ]
    res = validate_llm_assignments(
        {
            "tiles": tiles,
            "assignments": {
                "discs": [{"disc": 1, "front": 2, "back": None}],
                "back_cover": 1,
                "gatefold": {"spread": 3, "left": None, "right": None},
                "inner_sleeves": [
                    {"disc": 2, "front": 9, "back": 8},  # back decoy dropped
                    {"disc": 1, "front": 4, "back": 5},  # exact bounds ok
                    {"disc": 1, "front": 9, "back": None},  # duplicate disc entry
                    {"disc": 3, "front": 4, "back": None},  # disc out of range
                ],
            },
        },
        kind="vinyl",
        discs=discs,
        tiles_meta=tiles_meta,
    )
    assert res["inner_sleeves"] == [
        {"disc": 1, "front": 4, "back": 5},
        {"disc": 2, "front": 9, "back": None},
    ]
    reasons = [d["reason"] for d in res["dropped"]]
    assert "incompatible_category:insert_or_booklet" in reasons
    assert "duplicate_disc_entry" in reasons
    assert "disc_out_of_range" in reasons

    # Aspect bounds and cross-role disjointness with back_cover, discs, gatefold
    res2 = validate_llm_assignments(
        {
            "tiles": tiles,
            "assignments": {
                "discs": [{"disc": 1, "front": 2, "back": None}],
                "back_cover": 1,
                "gatefold": {"spread": 1, "left": 2, "right": None},
                "inner_sleeves": [
                    {"disc": 1, "front": 6, "back": 7},
                    {"disc": 2, "front": 1, "back": 2},
                ],
            },
        },
        kind="vinyl",
        discs=discs,
        tiles_meta=tiles_meta,
    )
    assert res2["gatefold"] == {
        "spread": None,
        "left": None,
        "center": None,
        "right": None,
        "panels": 2,
    }
    assert res2["inner_sleeves"] == []
    r2 = [d["reason"] for d in res2["dropped"]]
    assert "duplicate_of_back_cover" in r2
    assert "duplicate_of_d1.front" in r2
    assert any("aspect_gate(inner_sleeve" in r for r in r2)

    # Non-vinyl rejects inner_sleeves cleanly
    opt_res = validate_llm_assignments(
        {
            "tiles": [{"tile": 1, "category": "inner_sleeve"}],
            "assignments": {
                "discs": [],
                "back_cover": None,
                "gatefold": "bad",
                "inner_sleeves": [{"disc": 1, "front": 1, "back": None}],
            },
        },
        kind="optical",
        discs=[{"disc": 1, "medium": "optical", "sides": ["face"], "is_picture_disc": False}],
        tiles_meta=[{"tile": 1, "aspect": 1.0}],
    )
    assert opt_res["inner_sleeves"] == []
    assert opt_res["gatefold"] == {
        "spread": None,
        "left": None,
        "center": None,
        "right": None,
        "panels": 2,
    }
    assert any(d["reason"] == "vinyl_only" for d in opt_res["dropped"])


def test_effective_gatefold_and_inner_sleeve_empty_normalization():
    left = "https://i.discogs.com/demo/left.jpg"
    center = "https://i.discogs.com/demo/center.jpg"
    right = "https://i.discogs.com/demo/right.jpg"
    spread = "https://i.discogs.com/demo/spread.jpg"
    ai_row = {"gatefold": spread, "gatefold_right": None, "inner_sleeves": ["", right]}

    assert effective_gatefold(None, None) == EffectiveGatefold()
    assert effective_gatefold(None, ai_row) == EffectiveGatefold(
        image=spread, center_image=None, right_image=None, panel_count=2, automatic=True
    )
    assert effective_gatefold(
        None, {"gatefold": left, "gatefold_right": right}
    ) == EffectiveGatefold(
        image=left, center_image=None, right_image=right, panel_count=2, automatic=True
    )
    assert effective_gatefold(
        None, {"gatefold": left, "gatefold_center": center, "gatefold_right": right}
    ) == EffectiveGatefold(
        image=left, center_image=center, right_image=right, panel_count=3, automatic=True
    )
    assert effective_gatefold(
        None, {"gatefold": "https://evil.example/x.jpg"}
    ) == EffectiveGatefold()
    assert effective_gatefold(
        None, {"gatefold": left, "gatefold_right": "https://evil.example/x.jpg"}
    ) == EffectiveGatefold()
    assert effective_gatefold((left, None, right, 2), ai_row) == EffectiveGatefold(
        image=left, center_image=None, right_image=right, panel_count=2, automatic=False
    )
    assert effective_gatefold(("", None, None, 2), ai_row) == EffectiveGatefold()

    sleeves = effective_inner_sleeves(
        1, {}, ai_row, jacket_back=None, gatefold=spread, gatefold_right=None
    )
    assert sleeves[0].front is None
    assert sleeves[0].back == right
    assert not sleeves[0].front_override and not sleeves[0].back_override


async def test_ai_scan_persists_gatefold_and_inner_sleeves_with_manual_wins_and_suppression(
    tmp_path: Path,
):
    private_note = "PRIVATE_OWNER_PURCHASE_NOTE"
    store = _store_with_vinyl(tmp_path, 9001, qty="2", notes_text=private_note)
    images = [
        _photo("front", kind="primary"),
        _photo("back"),
        _photo("spread", 1200, 600),
        _photo("is1f"),
        _photo("is2b"),
        _photo("side-a"),
    ]
    details = {
        "formats": [
            {"name": "Vinyl", "qty": "2", "text": "Gatefold", "descriptions": ["LP", "Album"]}
        ],
        "notes": "Public Discogs note: heavyweight gatefold with printed inner sleeves.",
        "tracklist": [{"type_": "heading", "title": "Side A"}],
        "images": images,
    }
    files = {
        "back": _rect_image(300, 300),
        "spread": _rect_image(600, 300),
        "is1f": _rect_image(300, 300),
        "is2b": _rect_image(300, 300),
        "side-a": _square_record(),
    }
    llm = _FakeLLM(
        [
            {
                "tiles": [
                    {"tile": 1, "category": "outer_back_cover"},
                    {"tile": 2, "category": "gatefold_spread"},
                    {"tile": 3, "category": "inner_sleeve"},
                    {"tile": 4, "category": "inner_sleeve"},
                    {"tile": 5, "category": "round_vinyl_disc"},
                ],
                "assignments": {
                    "discs": [{"disc": 1, "front": 5, "back": None}],
                    "back_cover": 1,
                    "gatefold": {"spread": 2, "left": None, "right": None},
                    "inner_sleeves": [
                        {"disc": 1, "front": 3, "back": None},
                        {"disc": 2, "front": None, "back": 4},
                    ],
                },
            },
            # Second scan: split left/right gatefold, no inner sleeves
            {
                "tiles": [
                    {"tile": 1, "category": "outer_back_cover"},
                    {"tile": 2, "category": "gatefold_spread"},
                    {"tile": 3, "category": "gatefold_panel"},
                    {"tile": 4, "category": "gatefold_panel"},
                    {"tile": 5, "category": "round_vinyl_disc"},
                ],
                "assignments": {
                    "discs": [{"disc": 1, "front": 5, "back": None}],
                    "back_cover": 1,
                    "gatefold": {"spread": None, "left": 3, "right": 4},
                    "inner_sleeves": [],
                },
            },
        ]
    )
    settings = Settings(
        data_dir=tmp_path,
        db_path=tmp_path / "vinyl.db",
        static_dir=tmp_path / "nonexistent",
        discogs_token="tok",
        discogs_username="demo",
        discogs_env_file=None,
        legacy_vinyl_dir=None,
        enable_scheduler=False,
    )
    app = create_app(
        settings=settings, store=store, discogs_client=_Gallery({9001: details}), llm_client=llm
    )
    service: MediaArtService = app.state.media_art_service
    service._http_client = httpx.AsyncClient(transport=_transport(files))

    async def no_sleep(_s: float) -> None:
        return None

    service._sleep = no_sleep
    client = TestClient(app)

    # First AI scan detects wide gatefold spread and sparse 4-slot inner sleeves
    res = client.post("/api/covers/9001/media-art/ai-scan", json={})
    assert res.status_code == 200
    body = res.json()
    assert body["gatefold_image"] == images[2]["uri"]
    assert body["gatefold_right_image"] is None
    assert body["gatefold_automatic"] is True
    assert body["gatefold_found"] is True
    assert body["inner_sleeves_found"] == 2
    assert body["inner_sleeves"] == [
        {
            "front": images[3]["uri"],
            "back": None,
            "front_override": False,
            "back_override": False,
        },
        {
            "front": None,
            "back": images[4]["uri"],
            "front_override": False,
            "back_override": False,
        },
    ]

    # Public Discogs notes sent; owner's private notes_text never sent
    prompt_text = llm.calls[0]["messages"][0]["content"][0]["text"]
    assert "Public Discogs note" in prompt_text
    assert private_note not in prompt_text

    # Persisted in media_art.art_json and surfaced in detail + showcase
    row = store.get_media_art(9001)
    assert row["gatefold"] == images[2]["uri"]
    assert row["gatefold_right"] is None
    assert row["inner_sleeves"] == [images[3]["uri"], "", "", images[4]["uri"]]

    detail = client.get("/api/collection/9001").json()
    assert detail["gatefold_image"] == images[2]["uri"]
    assert detail["gatefold_right_image"] is None
    assert detail["gatefold_automatic"] is True

    payload, _ = build_showcase_payload(store, covers_dir=tmp_path / "covers")
    exported = payload["items"][0]
    assert exported["gatefold_image"] == images[2]["uri"]
    assert exported["inner_sleeves"] == [
        {"front": images[3]["uri"], "back": None},
        {"front": None, "back": images[4]["uri"]},
    ]

    # Reorder and cache-hit refresh preserve AI gatefold & LLM inner sleeves
    service.reorder_media_art(store.get_release_by_id(9001), category="labels", order=[0, None])
    after_reorder = store.get_media_art(9001)
    assert after_reorder["gatefold"] == images[2]["uri"]
    assert after_reorder["inner_sleeves"] == [images[3]["uri"], "", "", images[4]["uri"]]

    # Clear gatefold via PUT suppresses AI gatefold cleanly
    cleared = client.put("/api/covers/9001/gatefold", json={"image_url": None})
    assert cleared.status_code == 200
    assert cleared.json()["gatefold_image"] is None
    assert cleared.json()["gatefold_right_image"] is None
    assert cleared.json()["gatefold_automatic"] is False
    assert store.get_gatefold_interior(9001) == ("", None, None, 2)
    assert client.get("/api/collection/9001").json()["gatefold_image"] is None
    payload_sup, _ = build_showcase_payload(store, covers_dir=tmp_path / "covers")
    assert payload_sup["items"][0]["gatefold_image"] is None

    # Re-scanning while suppressed keeps gatefold suppressed and reports gatefold_automatic=False
    res2 = client.post("/api/covers/9001/media-art/ai-scan", json={})
    assert res2.status_code == 200
    b2 = res2.json()
    assert b2["gatefold_found"] is True
    assert b2["gatefold_image"] is None
    assert b2["gatefold_right_image"] is None
    assert b2["gatefold_automatic"] is False
    # Stored AI row reflects the new split pair even though owner suppressed it
    assert store.get_media_art(9001)["gatefold"] == images[3]["uri"]
    assert store.get_media_art(9001)["gatefold_right"] == images[4]["uri"]

    # Manual gatefold pick wins over AI gatefold and reports gatefold_automatic=False
    manual_gf = "https://i.discogs.com/manual-gf.jpg"
    picked = client.put("/api/covers/9001/gatefold", json={"image_url": manual_gf}).json()
    assert picked["gatefold_image"] == manual_gf
    assert picked["gatefold_automatic"] is False
    assert client.get("/api/collection/9001").json()["gatefold_image"] == manual_gf
    assert client.get("/api/collection/9001").json()["gatefold_automatic"] is False

    # media_art_enabled=False hides AI data while keeping manual gatefold
    store.update_settings({"media_art_enabled": False})
    assert client.get("/api/collection/9001").json()["gatefold_image"] == manual_gf


async def test_refresh_fallback_and_cache_hit_preserve_llm_gatefold_and_sleeves(tmp_path: Path):
    store = _store_with_vinyl(tmp_path, 9002, qty="1")
    images = [
        _photo("front", kind="primary"),
        _photo("back"),
        _photo("is-front"),
        _photo("is-back"),
        _photo("gf-left"),
        _photo("gf-right"),
        _photo("side-a"),
    ]
    details = {"images": images, "formats": [{"name": "Vinyl", "qty": "1"}]}
    files = {name: _rect_image(300, 300) for name in ("back", "is-front", "is-back", "gf-left")}
    files["gf-right"] = _rect_image(300, 300)
    files["side-a"] = _square_record()

    llm = _FakeLLM(
        [
            {
                "tiles": [
                    {"tile": 1, "category": "outer_back_cover"},
                    {"tile": 2, "category": "inner_sleeve"},
                    {"tile": 3, "category": "inner_sleeve"},
                    {"tile": 4, "category": "gatefold_panel"},
                    {"tile": 5, "category": "gatefold_panel"},
                    {"tile": 6, "category": "round_vinyl_disc"},
                ],
                "assignments": {
                    "discs": [{"disc": 1, "front": 6, "back": None}],
                    "back_cover": 1,
                    "gatefold": {"spread": None, "left": 4, "right": 5},
                    "inner_sleeves": [{"disc": 1, "front": 2, "back": 3}],
                },
            }
        ]
    )
    store.update_settings({"media_art_ai_fallback": True})

    async def no_sleep(_s: float) -> None:
        return None

    async with httpx.AsyncClient(transport=_transport(files)) as client:
        service = MediaArtService(
            store,
            _Gallery({9002: details}),
            media_dir=tmp_path / "media",
            llm_client=llm,
            http_client=client,
            sleep_fn=no_sleep,
        )
        rel = store.get_release_by_id(9002)
        assert await service.refresh(rel) is True
        row = store.get_media_art(9002)
        assert row["gatefold"] == images[4]["uri"]
        assert row["gatefold_right"] == images[5]["uri"]
        assert row["inner_sleeves"] == [images[2]["uri"], images[3]["uri"]]

        # Cache-hit refresh keeps LLM gatefold and LLM inner sleeves untouched
        assert await service.refresh(rel) is False
        row_after = store.get_media_art(9002)
        assert row_after["gatefold"] == images[4]["uri"]
        assert row_after["gatefold_right"] == images[5]["uri"]
        assert row_after["inner_sleeves"] == [images[2]["uri"], images[3]["uri"]]
        assert len(llm.calls) == 1

        # Verify manual inner sleeve pick still overrides AI inner sleeve
        manual_front = "https://i.discogs.com/manual-inner.jpg"
        store.set_inner_sleeve_pick(9002, 1, "front", manual_front)
        sleeves = effective_inner_sleeves(
            1,
            store.list_inner_sleeve_picks(9002).get(9002, {}),
            row_after,
            jacket_back=row_after["back_cover"],
            gatefold=row_after["gatefold"],
            gatefold_right=row_after["gatefold_right"],
        )
        assert sleeves[0].front == manual_front and sleeves[0].front_override is True
        assert sleeves[0].back == images[3]["uri"] and sleeves[0].back_override is False

        # Sanity: the gatefold/sleeve work leaves the CV detector version alone
        assert DETECTOR_VERSION == "10"


async def test_ai_scan_inner_sleeves_fallback_to_heuristic_when_llm_finds_none(tmp_path: Path):
    store = _store_with_vinyl(tmp_path, 9003, qty="1")
    images = [
        _photo("front", kind="primary"),
        _photo("back"),
        _photo("side-a"),
        _photo("side-b"),
        _photo("is-front"),
        _photo("is-back"),
    ]
    details = {
        "images": images,
        "formats": [{"name": "Vinyl", "qty": "1"}],
        "notes": "Includes printed inner sleeve.",
    }
    files = {
        "back": _rect_image(300, 300),
        "side-a": _square_record(),
        "side-b": _square_record(),
        "is-front": _rect_image(300, 300),
        "is-back": _rect_image(300, 300),
    }
    llm = _FakeLLM(
        [
            {
                "tiles": [
                    {"tile": 1, "category": "outer_back_cover"},
                    {"tile": 2, "category": "round_vinyl_disc"},
                    {"tile": 3, "category": "round_vinyl_disc"},
                    {"tile": 4, "category": "other"},
                    {"tile": 5, "category": "other"},
                ],
                "assignments": {
                    "discs": [{"disc": 1, "front": 2, "back": 3}],
                    "back_cover": 1,
                    "gatefold": {"spread": None, "left": None, "right": None},
                    "inner_sleeves": [],
                },
            }
        ]
    )

    async def no_sleep(_s: float) -> None:
        return None

    async with httpx.AsyncClient(transport=_transport(files)) as client:
        service = MediaArtService(
            store,
            _Gallery({9003: details}),
            media_dir=tmp_path / "media",
            llm_client=llm,
            http_client=client,
            sleep_fn=no_sleep,
        )
        res = await service.ai_scan_release(store.get_release_by_id(9003))
        assert res["inner_sleeves_found"] == 2
        assert store.get_media_art(9003)["inner_sleeves"] == [
            images[4]["uri"],
            images[5]["uri"],
        ]


def test_describe_release_discs_honors_pressing_override():
    from app.services.media_art_llm import describe_release_discs

    # Untagged vinyl toggled to picture disc via override -> is_picture_disc=True + label tag
    untagged = [{"name": "Vinyl", "qty": "2", "text": "Black", "descriptions": ["LP"]}]
    ov_pic = {
        "packaging": "2lp",
        "discs": [
            {"label": "LP 1", "finish": "standard", "base": "#151619", "secondary": "#2a2d33"},
            {"label": "LP 2", "finish": "picture", "base": "#151619", "secondary": "#2a2d33"},
        ],
    }
    res_on = describe_release_discs(untagged, "vinyl", pressing_override=ov_pic)
    assert len(res_on) == 2
    assert res_on[0]["is_picture_disc"] is False
    assert "picture disc" not in res_on[0]["label"].lower()
    assert res_on[1]["is_picture_disc"] is True
    assert "Picture Disc" in res_on[1]["label"]

    # Discogs-tagged picture disc overridden to standard -> is_picture_disc=False + tag stripped
    tagged_pic = [
        {"name": "Vinyl", "qty": "1", "text": "Red", "descriptions": ["LP", "Picture Disc"]}
    ]
    ov_std = {
        "packaging": "1lp",
        "discs": [
            {"label": "LP 1", "finish": "standard", "base": "#aa2222", "secondary": "#220000"},
        ],
    }
    res_off = describe_release_discs(tagged_pic, "vinyl", pressing_override=ov_std)
    assert len(res_off) == 1
    assert res_off[0]["is_picture_disc"] is False
    assert "picture disc" not in res_off[0]["label"].lower()
    assert "Red" in res_off[0]["desc"]

    # Overridden disc count takes precedence
    ov_3lp = {
        "packaging": "3lp",
        "discs": [
            {"label": f"LP {i}", "finish": "picture" if i == 3 else "standard"}
            for i in (1, 2, 3)
        ],
    }
    res_3 = describe_release_discs(tagged_pic, "vinyl", pressing_override=ov_3lp)
    assert len(res_3) == 3
    assert [d["is_picture_disc"] for d in res_3] == [False, False, True]
    assert res_3[2]["sides"] == ["E", "F"]


async def test_ai_scan_release_honors_pressing_override_and_clears_legacy_side_urls(
    tmp_path: Path,
):
    formats = [{"name": "Vinyl", "qty": "1", "text": "180g", "descriptions": ["LP"]}]
    store = _store_with_vinyl(tmp_path, 9010, qty="1", descriptions=["LP"])
    images = [
        _photo("front", kind="primary"),
        _photo("side-a"),
    ]
    store.upsert_pressing_override(
        9010,
        "1lp",
        [
            {
                "label": "LP 1",
                "finish": "picture",
                "base": "#151619",
                "secondary": "#2a2d33",
                "front_image": _photo("legacy-a")["uri"],
                "back_image": _photo("legacy-b")["uri"],
            }
        ],
    )
    details = {"id": 9010, "images": images, "formats": formats, "tracklist": []}
    files = {"side-a": _square_record()}
    captured_prompts: list[str] = []

    class _CapturingLLM(_FakeLLM):
        async def chat_json(self, messages, **_kwargs):
            captured_prompts.append(messages[0]["content"][0]["text"])
            return await super().chat_json(messages, **_kwargs)

    llm = _CapturingLLM(
        [
            {
                "tiles": [{"tile": 1, "category": "round_vinyl_disc"}],
                "assignments": {
                    "discs": [{"disc": 1, "front": 1, "back": None}],
                    "back_cover": None,
                    "gatefold": {"spread": None, "left": None, "right": None},
                    "inner_sleeves": [],
                },
            }
        ]
    )

    async def no_sleep(_s: float) -> None:
        return None

    async with httpx.AsyncClient(transport=_transport(files)) as client:
        service = MediaArtService(
            store,
            _Gallery({9010: details}),
            media_dir=tmp_path / "media",
            llm_client=llm,
            http_client=client,
            sleep_fn=no_sleep,
        )
        await service.ai_scan_release(
            store.get_release_by_id(9010), targets=["media"]
        )

    assert captured_prompts
    assert "Picture Disc" in captured_prompts[0]
    art = store.get_media_art(9010)["art"]
    assert art["discs"] and art["discs"][0].startswith("rel_9010_face_0_")
    ov = store.get_pressing_override(9010)
    assert ov["discs"][0]["front_image"] is None
    assert ov["discs"][0]["back_image"] is None
