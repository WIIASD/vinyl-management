"""Tests for 3-panel Trifold support across DB, API, Vision AI, and static showcase."""

from __future__ import annotations

import io
import json
from pathlib import Path
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient
from PIL import Image

from app.config import Settings
from app.db import VinylStore
from app.main import create_app
from app.services.media_art import (
    LLM_VERSION,
    EffectiveGatefold,
    MediaArtService,
    effective_gatefold,
    effective_inner_sleeves,
    is_gatefold_candidate,
)
from app.services.media_art_llm import (
    ALL_CATEGORIES,
    GATEFOLD_SPREAD_ASPECT,
    MEDIA_ART_AI_DEFAULT_MODEL,
    TRIFOLD_SPREAD_ASPECT,
    _aspect_label,
    build_media_art_prompt,
    validate_llm_assignments,
)
from app.services.showcase_exporter import ShowcaseExporter, build_showcase_payload


def _jpeg_rect(w: int, h: int, color: str = "#8a7f72") -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (w, h), color).save(buf, "JPEG", quality=85)
    return buf.getvalue()


def _photo(name: str, w: int = 600, h: int = 600, kind: str = "secondary") -> dict[str, Any]:
    return {
        "type": kind,
        "uri": f"https://i.discogs.com/h:{h}/w:{w}/{name}.jpg",
        "uri150": f"https://i.discogs.com/t/{name}.jpg",
        "width": w,
        "height": h,
    }


def _seed_vinyl(
    store: VinylStore,
    release_id: int = 9101,
    *,
    qty: str = "3",
    text: str = "Trifold",
    descriptions: list[str] | None = None,
) -> dict[str, Any]:
    store.upsert_releases_bulk(
        [
            {
                "instance_id": release_id * 10,
                "release_id": release_id,
                "folder_id": 1,
                "title": f"Trifold Release {release_id}",
                "artists": ["Synthetic Ensemble"],
                "year": 2025,
                "genres": ["Electronic"],
                "styles": ["Ambient"],
                "labels": [{"name": "Demo Records", "catno": "DEMO-3LP"}],
                "formats": [
                    {
                        "name": "Vinyl",
                        "qty": qty,
                        "text": text,
                        "descriptions": descriptions or ["LP", "Album"],
                    }
                ],
                "cover_image": f"https://i.discogs.com/{release_id}-front.jpg",
                "thumb": f"https://i.discogs.com/{release_id}-thumb.jpg",
            }
        ]
    )
    rel = store.get_release_by_id(release_id)
    assert rel is not None
    return rel


class _FakeDiscogs:
    is_configured = True

    def __init__(self, details_by_id: dict[int, dict[str, Any]]) -> None:
        self._details = details_by_id

    async def get_release(self, release_id: int) -> dict[str, Any]:
        return self._details[release_id]


class _FakeLLM:
    def __init__(self, responses: list[dict[str, Any]]) -> None:
        self._responses = list(responses)
        self.calls: list[dict[str, Any]] = []

    @property
    def is_configured(self) -> bool:
        return True

    @property
    def default_model(self) -> str:
        return MEDIA_ART_AI_DEFAULT_MODEL

    async def chat_json(
        self,
        messages: list[dict[str, Any]],
        *,
        model: str | None = None,
        max_tokens: int = 2048,
        temperature: float = 0.0,
    ) -> tuple[dict[str, Any], dict[str, Any]]:
        self.calls.append({"messages": messages, "model": model})
        return self._responses.pop(0), {}


def _build_client(tmp_path: Path, store: VinylStore, service: MediaArtService | None = None):
    settings = Settings(
        data_dir=tmp_path,
        db_path=tmp_path / "vinyl.db",
        static_dir=tmp_path / "nonexistent",
        discogs_token="",
        discogs_username="",
        discogs_env_file=None,
        legacy_vinyl_dir=None,
        enable_scheduler=False,
    )
    app = create_app(
        settings=settings,
        store=store,
        discogs_client=service.discogs_client if service is not None else None,
        llm_client=service.llm_client if service is not None else None,
    )
    if service is not None:
        app.state.media_art_service = service
    return TestClient(app)


# ── 1. Legacy DB migration & media_art.art_json normalization ────────────────


def test_gatefold_interiors_legacy_migrations_and_suppression(tmp_path: Path) -> None:
    store = VinylStore(tmp_path / "vinyl.db")
    spread = "https://i.discogs.com/legacy/spread.jpg"
    left = "https://i.discogs.com/legacy/left.jpg"
    right = "https://i.discogs.com/legacy/right.jpg"

    # Simulate mid-generation table (has right_image_url, missing center_image_url & panel_count)
    with store.connect() as conn:
        conn.execute("DROP TABLE gatefold_interiors")
        conn.execute(
            "CREATE TABLE gatefold_interiors ("
            "release_id INTEGER PRIMARY KEY, "
            "image_url TEXT NOT NULL, "
            "right_image_url TEXT, "
            "updated_at TEXT NOT NULL)"
        )
        conn.execute(
            "INSERT INTO gatefold_interiors VALUES (101, ?, NULL, '2026-01-01')",
            (spread,),
        )
        conn.execute(
            "INSERT INTO gatefold_interiors VALUES (102, ?, ?, '2026-01-01')",
            (left, right),
        )
        conn.execute(
            "INSERT INTO gatefold_interiors VALUES (103, '', NULL, '2026-01-01')",
        )

    # Idempotent init_db migration
    store.init_db()
    store.init_db()

    assert store.get_gatefold_interior(101) == (spread, None, None, 2)
    assert store.get_gatefold_interior(102) == (left, None, right, 2)
    assert store.get_gatefold_interior(103) == ("", None, None, 2)
    listed = store.list_gatefold_interiors()
    assert listed == {
        101: (spread, None, None, 2),
        102: (left, None, right, 2),
        103: ("", None, None, 2),
    }

    # Clearing stores exact suppression sentinel ("", None, None, 2)
    store.set_gatefold_interior(101, None, center_image_url=None, panel_count=3)
    assert store.get_gatefold_interior(101) == ("", None, None, 2)


def test_media_art_json_gatefold_center_and_panels_round_trip(tmp_path: Path) -> None:
    store = VinylStore(tmp_path / "vinyl.db")
    left = "https://i.discogs.com/t/left.jpg"
    center = "https://i.discogs.com/t/center.jpg"
    right = "https://i.discogs.com/t/right.jpg"
    pano = "https://i.discogs.com/t/pano.jpg"

    # 2-panel spread omits gatefold_panels from art_json
    store.upsert_media_art(1, source_key="k1", art={}, gatefold=pano, gatefold_panels=2)
    with store.connect() as conn:
        raw_1 = json.loads(
            conn.execute("SELECT art_json FROM media_art WHERE release_id = 1").fetchone()[0]
        )
    assert "gatefold_panels" not in raw_1
    assert "gatefold_center" not in raw_1
    row_1 = store.get_media_art(1)
    assert row_1 is not None
    assert row_1["gatefold"] == pano
    assert row_1["gatefold_center"] is None
    assert row_1["gatefold_right"] is None
    assert row_1["gatefold_panels"] == 2

    # 3-panel panoramic spread persists gatefold_panels=3
    store.upsert_media_art(2, source_key="k2", art={}, gatefold=pano, gatefold_panels=3)
    row_2 = store.get_media_art(2)
    assert row_2 is not None
    assert row_2["gatefold"] == pano
    assert row_2["gatefold_center"] is None
    assert row_2["gatefold_right"] is None
    assert row_2["gatefold_panels"] == 3

    # 3-panel triptych persists center + right + panels=3 (even if gatefold_panels default=2)
    store.upsert_media_art(
        3,
        source_key="k3",
        art={},
        gatefold=left,
        gatefold_center=center,
        gatefold_right=right,
    )
    row_3 = store.get_media_art(3)
    assert row_3 is not None
    assert (
        row_3["gatefold"],
        row_3["gatefold_center"],
        row_3["gatefold_right"],
        row_3["gatefold_panels"],
    ) == (left, center, right, 3)

    # Corrupted raw art_json with gatefold_center but no gatefold_right clears gatefold_center
    with store.connect() as conn:
        conn.execute(
            "INSERT INTO media_art (release_id, source_key, art_json, updated_at) "
            "VALUES (4, 'k4', ?, '2026-01-01')",
            (json.dumps({"gatefold": left, "gatefold_center": center}),),
        )
    row_4 = store.get_media_art(4)
    assert row_4 is not None
    assert row_4["gatefold"] == left
    assert row_4["gatefold_center"] is None
    assert row_4["gatefold_right"] is None
    assert row_4["gatefold_panels"] == 2


# ── 2. All 4 layouts & GatefoldInput validation ──────────────────────────────


def test_gatefold_api_all_four_layouts_and_invalid_payloads(tmp_path: Path) -> None:
    store = VinylStore(tmp_path / "vinyl.db")
    _seed_vinyl(store, 9101, qty="3")
    client = _build_client(tmp_path, store)
    path = "/api/covers/9101/gatefold"

    u1 = "https://i.discogs.com/demo/p1.jpg"
    u2 = "https://i.discogs.com/demo/p2.jpg"
    u3 = "https://i.discogs.com/demo/p3.jpg"

    # Layout 1: 2-panel spread (legacy payload without panel_count -> infers 2)
    r1 = client.put(path, json={"image_url": u1})
    assert r1.status_code == 200
    assert r1.json()["gatefold_image"] == u1
    assert r1.json()["gatefold_center_image"] is None
    assert r1.json()["gatefold_right_image"] is None
    assert r1.json()["gatefold_panels"] == 2

    # Layout 2: 2-panel paired (legacy payload -> infers 2)
    r2 = client.put(path, json={"image_url": u1, "right_image_url": u2})
    assert r2.status_code == 200
    assert r2.json()["gatefold_image"] == u1
    assert r2.json()["gatefold_center_image"] is None
    assert r2.json()["gatefold_right_image"] == u2
    assert r2.json()["gatefold_panels"] == 2

    # Layout 3: 3-panel panoramic spread
    r3 = client.put(path, json={"image_url": u1, "panel_count": 3})
    assert r3.status_code == 200
    assert r3.json()["gatefold_image"] == u1
    assert r3.json()["gatefold_center_image"] is None
    assert r3.json()["gatefold_right_image"] is None
    assert r3.json()["gatefold_panels"] == 3
    detail_3 = client.get("/api/collection/9101").json()
    assert detail_3["gatefold_image"] == u1
    assert detail_3["gatefold_center_image"] is None
    assert detail_3["gatefold_right_image"] is None
    assert detail_3["gatefold_panels"] == 3

    # Layout 4: 3-panel triptych (panel_count auto-inferred as 3 when omitted)
    r4 = client.put(path, json={"image_url": u1, "center_image_url": u2, "right_image_url": u3})
    assert r4.status_code == 200
    b4 = r4.json()
    assert (
        b4["gatefold_image"],
        b4["gatefold_center_image"],
        b4["gatefold_right_image"],
        b4["gatefold_panels"],
    ) == (u1, u2, u3, 3)
    assert store.get_gatefold_interior(9101) == (u1, u2, u3, 3)

    # Invalid payloads all rejected with 422
    bad_payloads = [
        {"image_url": u1, "center_image_url": u2},  # partial triple (no right)
        {"image_url": u1, "right_image_url": u2, "panel_count": 3},  # 3-panel missing center
        {
            "image_url": u1,
            "center_image_url": u2,
            "right_image_url": u3,
            "panel_count": 2,
        },  # 2-panel with center
        {"image_url": None, "center_image_url": u2},  # center without left
        {"image_url": None, "right_image_url": u3},  # right without left
        {"image_url": u1, "center_image_url": u1, "right_image_url": u3},  # dup left==center
        {"image_url": u1, "center_image_url": u2, "right_image_url": u2},  # dup center==right
        {"image_url": u1, "center_image_url": u2, "right_image_url": u1},  # dup left==right
        {"image_url": u1, "panel_count": 4},  # unsupported quadfold
        {"image_url": u1, "panel_count": 1},  # invalid panel count
        {
            "image_url": u1,
            "center_image_url": "https://evil.example/center.jpg",
            "right_image_url": u3,
        },  # non-Discogs URL
    ]
    for payload in bad_payloads:
        resp = client.put(path, json=payload)
        assert resp.status_code == 422, f"Expected 422 for {payload}, got {resp.status_code}"

    # Clear resets cleanly to suppression sentinel ("", None, None, 2)
    cleared = client.put(path, json={"image_url": None})
    assert cleared.status_code == 200
    assert cleared.json()["gatefold_image"] is None
    assert cleared.json()["gatefold_center_image"] is None
    assert cleared.json()["gatefold_right_image"] is None
    assert cleared.json()["gatefold_panels"] == 2
    assert store.get_gatefold_interior(9101) == ("", None, None, 2)


# ── 3. VLM aspect gates, auto-upgrade, 3-panel & orphan-panel guards ─────────


def test_aspect_label_prompt_and_vlm_trifold_gates() -> None:
    assert "trifold_spread" in ALL_CATEGORIES
    assert GATEFOLD_SPREAD_ASPECT == (1.50, 2.55)
    assert TRIFOLD_SPREAD_ASPECT == (2.55, 3.85)

    assert _aspect_label(2.0) == "2.00 very wide"
    assert _aspect_label(2.54) == "2.54 very wide"
    assert _aspect_label(2.55) == "2.55 panoramic (3-panel)"
    assert _aspect_label(3.0) == "3.00 panoramic (3-panel)"

    prompt = build_media_art_prompt(
        title="Panoramic 3LP",
        artists=["Synthetic Ensemble"],
        discs=[{"label": "Disc 1: Vinyl (Sides A/B)"}],
        tiles_meta=[{"tile": 1, "aspect_desc": "3.00 panoramic (3-panel)"}],
        num_sheets=1,
    )
    assert '"trifold_spread"' in prompt
    assert '"center":' in prompt

    discs_1lp = [{"disc": 1, "medium": "vinyl", "sides": ["A", "B"], "is_picture_disc": False}]
    discs_3lp = [
        {"disc": 1, "medium": "vinyl", "sides": ["A", "B"], "is_picture_disc": False},
        {"disc": 2, "medium": "vinyl", "sides": ["C", "D"], "is_picture_disc": False},
        {"disc": 3, "medium": "vinyl", "sides": ["E", "F"], "is_picture_disc": False},
    ]

    tiles_meta = [
        {"tile": 1, "aspect": 2.00},  # 2-panel spread
        {"tile": 2, "aspect": 3.00},  # 3-panel panoramic spread
        {"tile": 3, "aspect": 4.50},  # spine / obi too wide
        {"tile": 4, "aspect": 2.55},  # trifold lower boundary
        {"tile": 5, "aspect": 3.85},  # trifold upper boundary
        {"tile": 6, "aspect": 2.54},  # too narrow for trifold_spread
    ]

    # 2.0 gatefold_spread -> panels=2
    r_2 = validate_llm_assignments(
        {
            "tiles": [{"tile": 1, "category": "gatefold_spread"}],
            "assignments": {"gatefold": {"spread": 1}},
        },
        kind="vinyl",
        discs=discs_1lp,
        tiles_meta=tiles_meta,
    )
    assert r_2["gatefold"] == {
        "spread": 1,
        "left": None,
        "center": None,
        "right": None,
        "panels": 2,
    }

    # 3.0 trifold_spread -> panels=3
    r_3 = validate_llm_assignments(
        {
            "tiles": [{"tile": 2, "category": "trifold_spread"}],
            "assignments": {"gatefold": {"spread": 2}},
        },
        kind="vinyl",
        discs=discs_3lp,
        tiles_meta=tiles_meta,
    )
    assert r_3["gatefold"] == {
        "spread": 2,
        "left": None,
        "center": None,
        "right": None,
        "panels": 3,
    }

    # Boundaries: 2.55 and 3.85 accepted; 2.54 and 4.50 rejected for trifold_spread
    for ok_tile in (4, 5):
        r_ok = validate_llm_assignments(
            {
                "tiles": [{"tile": ok_tile, "category": "trifold_spread"}],
                "assignments": {"gatefold": {"spread": ok_tile}},
            },
            kind="vinyl",
            discs=discs_3lp,
            tiles_meta=tiles_meta,
        )
        assert r_ok["gatefold"]["spread"] == ok_tile
        assert r_ok["gatefold"]["panels"] == 3

    for bad_tile in (3, 6):
        r_bad = validate_llm_assignments(
            {
                "tiles": [{"tile": bad_tile, "category": "trifold_spread"}],
                "assignments": {"gatefold": {"spread": bad_tile}},
            },
            kind="vinyl",
            discs=discs_3lp,
            tiles_meta=tiles_meta,
        )
        assert r_bad["gatefold"]["spread"] is None
        assert any("aspect_gate(trifold_spread" in d["reason"] for d in r_bad["dropped"])

    # Auto-upgrade gatefold_spread with ar=3.0 (>=2.65) on 3LP+ -> trifold_spread & logged
    r_up_3lp = validate_llm_assignments(
        {
            "tiles": [{"tile": 2, "category": "gatefold_spread"}],
            "assignments": {"gatefold": {"spread": 2}},
        },
        kind="vinyl",
        discs=discs_3lp,
        tiles_meta=tiles_meta,
    )
    assert r_up_3lp["gatefold"]["spread"] == 2
    assert r_up_3lp["gatefold"]["panels"] == 3
    assert r_up_3lp["overridden"] == [
        {
            "where": "gatefold.spread",
            "tile": 2,
            "from": "gatefold_spread",
            "to": "trifold_spread",
        }
    ]

    # Auto-upgrade also triggers on 1LP when format_descriptions contains "Tri-fold"
    r_up_tag = validate_llm_assignments(
        {
            "tiles": [{"tile": 2, "category": "gatefold_spread"}],
            "assignments": {"gatefold": {"spread": 2}},
        },
        kind="vinyl",
        discs=discs_1lp,
        tiles_meta=tiles_meta,
        format_descriptions=["LP", "Tri-fold"],
    )
    assert r_up_tag["gatefold"]["spread"] == 2
    assert r_up_tag["gatefold"]["panels"] == 3
    assert len(r_up_tag["overridden"]) == 1

    # Plain 1LP without trifold tag does NOT auto-upgrade ar=3.0; spine ar=4.5 never upgrades
    r_no_up = validate_llm_assignments(
        {
            "tiles": [{"tile": 2, "category": "gatefold_spread"}],
            "assignments": {"gatefold": {"spread": 2}},
        },
        kind="vinyl",
        discs=discs_1lp,
        tiles_meta=tiles_meta,
    )
    assert r_no_up["gatefold"]["spread"] is None
    assert r_no_up["overridden"] == []

    r_spine = validate_llm_assignments(
        {
            "tiles": [{"tile": 3, "category": "gatefold_spread"}],
            "assignments": {"gatefold": {"spread": 3}},
        },
        kind="vinyl",
        discs=discs_3lp,
        tiles_meta=tiles_meta,
    )
    assert r_spine["gatefold"]["spread"] is None
    assert r_spine["overridden"] == []


def test_validate_llm_assignments_triptych_and_orphan_panel_rejection() -> None:
    discs = [{"disc": 1, "medium": "vinyl", "sides": ["A", "B"], "is_picture_disc": False}]
    tiles_meta = [
        {"tile": 1, "aspect": 1.00},
        {"tile": 2, "aspect": 1.02},
        {"tile": 3, "aspect": 0.98},
    ]
    tiles = [
        {"tile": 1, "category": "gatefold_panel"},
        {"tile": 2, "category": "gatefold_panel"},
        {"tile": 3, "category": "gatefold_panel"},
    ]

    # Complete 3-panel triptych -> accepted with panels=3
    r_triptych = validate_llm_assignments(
        {
            "tiles": tiles,
            "assignments": {"gatefold": {"spread": None, "left": 1, "center": 2, "right": 3}},
        },
        kind="vinyl",
        discs=discs,
        tiles_meta=tiles_meta,
    )
    assert r_triptych["gatefold"] == {
        "spread": None,
        "left": 1,
        "center": 2,
        "right": 3,
        "panels": 3,
    }
    assert r_triptych["dropped"] == []

    # All incomplete / orphaned panel combinations are dropped cleanly
    incomplete_cases = [
        {"spread": None, "left": 1, "center": None, "right": None},  # lone left
        {"spread": None, "left": None, "center": 2, "right": None},  # lone center
        {"spread": None, "left": None, "center": None, "right": 3},  # lone right
        {"spread": None, "left": 1, "center": 2, "right": None},  # left + center without right
        {"spread": None, "left": None, "center": 2, "right": 3},  # center + right without left
        {"spread": None, "left": 1, "center": 2, "right": 2},  # dup center==right -> left+center
    ]
    for gf_payload in incomplete_cases:
        res = validate_llm_assignments(
            {"tiles": tiles, "assignments": {"gatefold": gf_payload}},
            kind="vinyl",
            discs=discs,
            tiles_meta=tiles_meta,
        )
        assert res["gatefold"] == {
            "spread": None,
            "left": None,
            "center": None,
            "right": None,
            "panels": 2,
        }, f"Expected orphan rejection for {gf_payload}, got {res['gatefold']}"
        assert res["dropped"]


# ── 4. EffectiveGatefold, tri-fold regex, & inner-sleeve center exclusion ────


def test_is_gatefold_candidate_trifold_regex_and_inner_sleeve_center_exclusion() -> None:
    for text in ("Tri-fold", "tri fold", "Trifold"):
        rel = {
            "formats": [{"name": "Vinyl", "qty": "1", "text": text, "descriptions": ["LP"]}]
        }
        assert is_gatefold_candidate(rel) is True

    left = "https://i.discogs.com/t/left.jpg"
    center = "https://i.discogs.com/t/center.jpg"
    right = "https://i.discogs.com/t/right.jpg"
    other = "https://i.discogs.com/t/other.jpg"

    eff = effective_gatefold((left, center, right, 3), None)
    assert eff == EffectiveGatefold(
        image=left,
        center_image=center,
        right_image=right,
        panel_count=3,
        automatic=False,
    )
    assert eff.urls() == frozenset({left, center, right})

    # Partial triple in DB fails closed
    assert effective_gatefold((left, center, None, 3), None) == EffectiveGatefold()
    assert effective_gatefold(
        None, {"gatefold": left, "gatefold_center": center, "gatefold_right": None}
    ) == EffectiveGatefold()

    # Automatic inner sleeve matching center panel is excluded; explicit manual pick still wins
    media_row = {"inner_sleeves": [left, center, right, other]}
    sleeves = effective_inner_sleeves(
        2,
        {},
        media_row,
        jacket_back=None,
        gatefold_urls=eff.urls(),
    )
    assert sleeves[0].front is None
    assert sleeves[0].back is None
    assert sleeves[1].front is None
    assert sleeves[1].back == other

    # Explicit manual inner sleeve pick for center URL still wins
    sleeves_manual = effective_inner_sleeves(
        2,
        {(1, "back"): center},
        media_row,
        jacket_back=None,
        gatefold_urls=eff.urls(),
    )
    assert sleeves_manual[0].back == center
    assert sleeves_manual[0].back_override is True


# ── 5. End-to-end AI scan, ai-review, preservation, and ShowcaseExporter ─────


@pytest.mark.asyncio
async def test_trifold_ai_scan_review_preservation_and_showcase_export(tmp_path: Path) -> None:
    store = VinylStore(tmp_path / "vinyl.db")
    rel = _seed_vinyl(store, 9201, qty="3", text="Tri-fold", descriptions=["LP", "Album"])
    media_dir = tmp_path / "media"
    media_dir.mkdir()
    covers_dir = tmp_path / "covers"
    covers_dir.mkdir()

    images = [
        _photo("front", 600, 600, kind="primary"),
        _photo("pano", 1800, 600),  # tile 1: 3:1 panoramic trifold spread
        _photo("left", 600, 600),  # tile 2: panel left
        _photo("center", 600, 600),  # tile 3: panel center
        _photo("right", 600, 600),  # tile 4: panel right
        _photo("inner1", 600, 600),  # tile 5: inner sleeve
    ]
    details = {
        9201: {
            "images": images,
            "formats": rel["formats"],
            "tracklist": [{"position": "A1", "title": "Opening", "type_": "track"}],
        }
    }
    llm = _FakeLLM(
        [
            # Scan 1: 3:1 panoramic trifold spread
            {
                "tiles": [
                    {"tile": 1, "category": "trifold_spread"},
                    {"tile": 5, "category": "inner_sleeve"},
                ],
                "assignments": {
                    "discs": [],
                    "back_cover": None,
                    "gatefold": {"spread": 1, "left": None, "center": None, "right": None},
                    "inner_sleeves": [{"disc": 1, "front": 5, "back": None}],
                },
            },
            # Scan 2: 3-panel triptych
            {
                "tiles": [
                    {"tile": 2, "category": "gatefold_panel"},
                    {"tile": 3, "category": "gatefold_panel"},
                    {"tile": 4, "category": "gatefold_panel"},
                    {"tile": 5, "category": "inner_sleeve"},
                ],
                "assignments": {
                    "discs": [],
                    "back_cover": None,
                    "gatefold": {"spread": None, "left": 2, "center": 3, "right": 4},
                    "inner_sleeves": [{"disc": 1, "front": 5, "back": None}],
                },
            },
            # Scan 3: selective inner_sleeves-only scan trying to steal center panel (tile 3)
            {
                "tiles": [
                    {"tile": 3, "category": "inner_sleeve"},
                    {"tile": 5, "category": "inner_sleeve"},
                ],
                "assignments": {
                    "discs": [],
                    "back_cover": None,
                    "gatefold": {"spread": None, "left": None, "center": None, "right": None},
                    "inner_sleeves": [{"disc": 1, "front": 3, "back": 5}],
                },
            },
        ]
    )

    def _handler(request: httpx.Request) -> httpx.Response:
        if "pano" in str(request.url):
            return httpx.Response(200, content=_jpeg_rect(300, 100))
        return httpx.Response(200, content=_jpeg_rect(200, 200))

    async with httpx.AsyncClient(transport=httpx.MockTransport(_handler)) as http:
        service = MediaArtService(
            store,
            _FakeDiscogs(details),  # type: ignore[arg-type]
            media_dir=media_dir,
            llm_client=llm,  # type: ignore[arg-type]
            http_client=http,
            photo_pause_seconds=0,
        )
        client = _build_client(tmp_path, store, service)

        # Scan 1: panoramic trifold spread
        s1 = client.post("/api/covers/9201/media-art/ai-scan", json={"targets": ["gatefold"]})
        assert s1.status_code == 200
        b1 = s1.json()
        assert b1["gatefold_found"] is True
        assert b1["gatefold_image"] == images[1]["uri"]
        assert b1["gatefold_center_image"] is None
        assert b1["gatefold_right_image"] is None
        assert b1["gatefold_panels"] == 3
        assert b1["gatefold_automatic"] is True

        # Scan 2: 3-panel triptych
        s2 = client.post(
            "/api/covers/9201/media-art/ai-scan",
            json={"targets": ["gatefold", "inner_sleeves"]},
        )
        assert s2.status_code == 200
        b2 = s2.json()
        assert b2["gatefold_found"] is True
        assert b2["gatefold_image"] == images[2]["uri"]
        assert b2["gatefold_center_image"] == images[3]["uri"]
        assert b2["gatefold_right_image"] == images[4]["uri"]
        assert b2["gatefold_panels"] == 3
        assert b2["gatefold_automatic"] is True

        # Check ai-review exposes gatefold_center_url & gatefold_panels
        rev = client.get("/api/covers/media-art/ai-review")
        assert rev.status_code == 200
        item = rev.json()["items"][0]
        assert item["gatefold_found"] is True
        assert item["gatefold_url"] == images[2]["uri"]
        assert item["gatefold_center_url"] == images[3]["uri"]
        assert item["gatefold_right_url"] == images[4]["uri"]
        assert item["gatefold_panels"] == 3

        # Scan 3: selective inner_sleeves-only scan locks all 3 trifold URLs (including center)
        s3 = client.post(
            "/api/covers/9201/media-art/ai-scan",
            json={"targets": ["inner_sleeves"]},
        )
        assert s3.status_code == 200
        b3 = s3.json()
        assert b3["gatefold_center_image"] == images[3]["uri"]
        assert b3["gatefold_panels"] == 3
        assert b3["inner_sleeves"][0]["front"] is None  # center tile was locked/excluded
        assert b3["inner_sleeves"][0]["back"] == images[5]["uri"]

        # CV rescan and reorder preserve gatefold_center & gatefold_panels
        await service.rescan_release(rel)
        after_rescan = store.get_media_art(9201)
        assert after_rescan is not None
        assert after_rescan["gatefold"] == images[2]["uri"]
        assert after_rescan["gatefold_center"] == images[3]["uri"]
        assert after_rescan["gatefold_right"] == images[4]["uri"]
        assert after_rescan["gatefold_panels"] == 3

        service.reorder_media_art(rel, category="labels", order=[])
        after_reorder = store.get_media_art(9201)
        assert after_reorder is not None
        assert after_reorder["gatefold_center"] == images[3]["uri"]
        assert after_reorder["gatefold_panels"] == 3

        # Verify LLM_VERSION was not bumped
        assert LLM_VERSION == "4"

    # ShowcaseExporter: detail JSON carries trifold fields, shelf.json omits them
    dist_dir = tmp_path / "dist-showcase"
    dist_dir.mkdir()
    (dist_dir / "index.html").write_text("<html></html>", encoding="utf-8")
    export_dir = tmp_path / "export"
    exporter = ShowcaseExporter(
        store,
        covers_dir=covers_dir,
        dist_dir=dist_dir,
        export_dir=export_dir,
    )
    exporter.export_now()

    shelf = json.loads((export_dir / "data" / "shelf.json").read_text("utf-8"))
    shelf_item = shelf["items"][0]
    for detail_key in (
        "gatefold_image",
        "gatefold_center_image",
        "gatefold_right_image",
        "gatefold_panels",
    ):
        assert detail_key not in shelf_item

    detail = json.loads((export_dir / "data" / "releases" / "9201.json").read_text("utf-8"))
    assert detail["gatefold_image"] == images[2]["uri"]
    assert detail["gatefold_center_image"] == images[3]["uri"]
    assert detail["gatefold_right_image"] == images[4]["uri"]
    assert detail["gatefold_panels"] == 3

    # build_showcase_payload also excludes center panel from automatic inner sleeves
    store.upsert_media_art(
        9201,
        source_key="scan",
        art={},
        gatefold=images[2]["uri"],
        gatefold_center=images[3]["uri"],
        gatefold_right=images[4]["uri"],
        gatefold_panels=3,
        inner_sleeves=[images[3]["uri"], images[5]["uri"]],
    )
    payload, _ = build_showcase_payload(store, covers_dir=covers_dir)
    exported = payload["items"][0]
    assert exported["gatefold_center_image"] == images[3]["uri"]
    assert exported["gatefold_panels"] == 3
    assert exported["inner_sleeves"][0] == {"front": None, "back": images[5]["uri"]}
