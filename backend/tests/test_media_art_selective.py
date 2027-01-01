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
    LLM_VERSION,
    MediaArtService,
    describe_release_ai_targets,
    effective_target_scans,
    is_gatefold_candidate,
    normalize_ai_targets,
    release_ai_model,
)
from app.services.media_art_llm import MEDIA_ART_AI_BUDGET_MODEL, MEDIA_ART_AI_DEFAULT_MODEL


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
    return {
        "type": kind,
        "uri": url,
        "uri150": f"https://i.discogs.com/{name}_t.jpg",
        "width": w,
        "height": h,
    }


class _Gallery:
    is_configured = True

    def __init__(self, releases: dict[int, dict[str, Any]]) -> None:
        self.releases = releases

    async def get_release(self, release_id: int) -> dict[str, Any]:
        return self.releases[release_id]


class _FakeLLM:
    default_model = MEDIA_ART_AI_DEFAULT_MODEL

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
        self.calls.append({"model": model or self.default_model})
        return self._responses.pop(0), {"model": model or self.default_model, "total_tokens": 100}


def _seed_release(
    store: VinylStore,
    release_id: int,
    *,
    title: str = "Test Vinyl",
    format_name: str = "Vinyl",
    qty: str = "1",
    descriptions: list[str] | None = None,
) -> dict[str, Any]:
    rel = {
        "instance_id": release_id,
        "release_id": release_id,
        "folder_id": 1,
        "title": title,
        "artists": ["Demo Artist"],
        "genres": ["Rock"],
        "styles": ["Indie"],
        "labels": [{"name": "Demo Label", "catno": f"DL-{release_id}"}],
        "formats": [
            {
                "name": format_name,
                "qty": qty,
                "text": "",
                "descriptions": descriptions if descriptions is not None else ["LP"],
            }
        ],
        "synced_at": "2026-12-01T00:00:00Z",
    }
    store.upsert_release(rel)
    return store.get_release_by_id(release_id) or rel


def _app_client(tmp_path: Path, store: VinylStore, service: MediaArtService) -> TestClient:
    app = create_app(
        settings=Settings(
            data_dir=tmp_path,
            db_path=tmp_path / "vinyl.db",
            static_dir=tmp_path / "nonexistent",
            discogs_token="",
            discogs_username="",
            discogs_env_file=None,
            legacy_vinyl_dir=None,
            enable_scheduler=False,
        ),
        store=store,
    )
    app.state.media_art_service = service
    app.state.discogs_client = service.discogs_client
    return TestClient(app)


async def test_selective_scan_preserves_manual_labels_hidden_and_skips_full_downloads(
    tmp_path: Path,
) -> None:
    store = VinylStore(tmp_path / "vinyl.db")
    rel = _seed_release(store, 7001, qty="1", descriptions=["LP", "Gatefold"])
    media_dir = tmp_path / "media"
    media_dir.mkdir()
    lbl0 = "rel_7001_label_0_aaaaaaaa.jpg"
    lbl1 = "rel_7001_label_1_bbbbbbbb.jpg"
    (media_dir / lbl0).write_bytes(_square_record(180))
    (media_dir / lbl1).write_bytes(_square_record(180))

    store.upsert_media_art(
        7001,
        source_key=f"{DETECTOR_VERSION}:oldhash:manual:12345678",
        art={"labels": [lbl0, lbl1], "discs": [], "shells": []},
        sources={
            lbl0: {
                "url": "https://i.discogs.com/lbl_a.jpg",
                "cx": 0.5,
                "cy": 0.5,
                "r": 0.4,
                "kind": "round_label_closeup",
            },
            lbl1: {
                "url": "https://i.discogs.com/lbl_b.jpg",
                "cx": 0.5,
                "cy": 0.5,
                "r": 0.4,
                "kind": "round_label_closeup",
            },
        },
        manual=True,
    )
    store.set_media_art_hidden(7001, True)

    requested_urls: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        requested_urls.append(url)
        if "spread" in url:
            return httpx.Response(200, content=_rect_image(800, 400))
        return httpx.Response(200, content=_square_record(200))

    details = {
        7001: {
            "images": [
                _photo("front", 600, 600, kind="primary"),
                _photo("lbl_a", 600, 600),
                _photo("lbl_b", 600, 600),
                _photo("back", 600, 600),
                _photo("spread", 1200, 600),
            ],
            "formats": rel["formats"],
        }
    }
    llm = _FakeLLM(
        [
            {
                "tiles": [
                    {"tile": 1, "category": "round_label_closeup"},
                    {"tile": 2, "category": "round_label_closeup"},
                    {"tile": 3, "category": "outer_back_cover"},
                    {"tile": 4, "category": "gatefold_spread"},
                ],
                "assignments": {
                    "discs": [{"disc": 1, "front": 1, "back": 2}],
                    "back_cover": 3,
                    "gatefold": {"spread": 4, "left": None, "right": None},
                    "inner_sleeves": [],
                },
            }
        ]
    )
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http:
        service = MediaArtService(
            store,
            _Gallery(details),  # type: ignore[arg-type]
            media_dir=media_dir,
            llm_client=llm,  # type: ignore[arg-type]
            http_client=http,
            photo_pause_seconds=0,
        )
        res = await service.ai_scan_release(rel, targets=["back_cover", "gatefold"])

    # Only thumbnails fetched — ZERO full-resolution downloads when media is unchecked.
    assert all(u.endswith("_t.jpg") for u in requested_urls)
    assert res["scanned_targets"] == ["back_cover", "gatefold"]
    assert res["back_cover_found"] is True
    assert res["gatefold_found"] is True
    assert res["matched_sides"] == 0
    assert res["media_art_hidden"] is True
    assert res["back_cover_image"] == "https://i.discogs.com/back.jpg"
    assert res["gatefold_image"] == "https://i.discogs.com/spread.jpg"

    # Existing label files, manual lock, and hidden state remain intact.
    assert (media_dir / lbl0).is_file()
    assert (media_dir / lbl1).is_file()
    row = store.get_media_art(7001)
    assert row is not None
    assert row["manual"] is True
    assert row["hidden"] is True
    assert row["art"]["labels"] == [lbl0, lbl1]
    assert row["target_scans"]["back_cover"]["method"] == "llm"
    assert row["target_scans"]["gatefold"]["method"] == "llm"
    assert row["target_scans"]["media"]["method"] == "cv"
    assert release_ai_model(row) == MEDIA_ART_AI_DEFAULT_MODEL


async def test_selective_scan_collision_guard_blocks_label_urls_for_back_cover(
    tmp_path: Path,
) -> None:
    store = VinylStore(tmp_path / "vinyl.db")
    rel = _seed_release(store, 7002, qty="1", descriptions=["LP"])
    media_dir = tmp_path / "media"
    media_dir.mkdir()
    lbl0 = "rel_7002_label_0_cccccccc.jpg"
    (media_dir / lbl0).write_bytes(_square_record(180))
    store.upsert_media_art(
        7002,
        source_key=f"{DETECTOR_VERSION}:h:manual:11111111",
        art={"labels": [lbl0], "discs": [], "shells": []},
        sources={
            lbl0: {
                "url": "https://i.discogs.com/lbl_a.jpg",
                "cx": 0.5,
                "cy": 0.5,
                "r": 0.4,
                "kind": "round_label_closeup",
            }
        },
        manual=True,
    )
    details = {
        7002: {
            "images": [_photo("lbl_a", 600, 600)],
            "formats": rel["formats"],
        }
    }
    llm = _FakeLLM(
        [
            {
                "tiles": [{"tile": 1, "category": "outer_back_cover"}],
                "assignments": {
                    "discs": [],
                    "back_cover": 1,
                    "gatefold": {"spread": None, "left": None, "right": None},
                    "inner_sleeves": [],
                },
            }
        ]
    )
    async with httpx.AsyncClient(
        transport=httpx.MockTransport(lambda _r: httpx.Response(200, content=_square_record(150)))
    ) as http:
        service = MediaArtService(
            store,
            _Gallery(details),  # type: ignore[arg-type]
            media_dir=media_dir,
            llm_client=llm,  # type: ignore[arg-type]
            http_client=http,
            photo_pause_seconds=0,
        )
        res = await service.ai_scan_release(rel, targets=["back_cover"])

    assert res["back_cover_found"] is False
    assert res["back_cover_image"] is None


async def test_target_scans_prevent_repeated_missing_gatefold_and_overwrite_clears_suppression(
    tmp_path: Path,
) -> None:
    store = VinylStore(tmp_path / "vinyl.db")
    rel_1lp = _seed_release(store, 7010, title="Plain 1LP", qty="1", descriptions=["LP"])
    rel_2lp = _seed_release(
        store,
        7011,
        title="Gatefold 2LP",
        qty="2",
        descriptions=["LP", "Gatefold"],
    )
    rel_cd = _seed_release(
        store,
        7012,
        title="Compact Disc",
        format_name="CD",
        qty="1",
        descriptions=["CD"],
    )
    # User previously removed back cover on 7011 (stores "")
    store.set_back_cover(7011, "")

    media_dir = tmp_path / "media"
    media_dir.mkdir()
    details = {
        7010: {"images": [_photo("p1", 600, 600)], "formats": rel_1lp["formats"]},
        7011: {
            "images": [_photo("back7011", 600, 600), _photo("gf7011", 1200, 600)],
            "formats": rel_2lp["formats"],
        },
        7012: {"images": [_photo("cd1", 600, 600)], "formats": rel_cd["formats"]},
    }
    llm = _FakeLLM(
        [
            {
                "tiles": [{"tile": 1, "category": "other"}],
                "assignments": {
                    "discs": [],
                    "back_cover": None,
                    "gatefold": {"spread": None, "left": None, "right": None},
                    "inner_sleeves": [],
                },
            },
            {
                "tiles": [
                    {"tile": 1, "category": "outer_back_cover"},
                    {"tile": 2, "category": "gatefold_spread"},
                ],
                "assignments": {
                    "discs": [],
                    "back_cover": 1,
                    "gatefold": {"spread": 2, "left": None, "right": None},
                    "inner_sleeves": [],
                },
            },
        ]
    )
    async with httpx.AsyncClient(
        transport=httpx.MockTransport(lambda _r: httpx.Response(200, content=_square_record(150)))
    ) as http:
        service = MediaArtService(
            store,
            _Gallery(details),  # type: ignore[arg-type]
            media_dir=media_dir,
            llm_client=llm,  # type: ignore[arg-type]
            http_client=http,
            photo_pause_seconds=0,
        )
        # Before scanning: only_gatefold_tagged excludes plain 1LP (7010) and CD (7012).
        assert is_gatefold_candidate(rel_1lp) is False
        assert is_gatefold_candidate(rel_2lp) is True
        preview_gf = service.preview_ai_assist(
            targets=["gatefold"],
            scope="missing",
            only_gatefold_tagged=True,
        )
        assert preview_gf["matching_count"] == 1
        assert preview_gf["per_target_matching"] == {"gatefold": 1}

        # Scan plain 1LP gatefold -> checked_empty recorded
        r1 = await service.ai_scan_release(rel_1lp, targets=["gatefold"])
        assert r1["gatefold_found"] is False
        assert r1["media_art_targets"]["gatefold"]["status"] == "checked_empty"

        # Subsequent missing gatefold preview skips 7010 (already checked empty with same model)
        preview_after = service.preview_ai_assist(
            targets=["gatefold"],
            scope="missing",
            release_ids=[7010, 7011],
        )
        assert preview_after["matching_count"] == 1
        assert preview_after["skipped_already_scanned"] == 1

        # preserve_manual=True skips manually removed back cover on 7011
        preview_bc_keep = service.preview_ai_assist(
            targets=["back_cover"],
            scope="missing",
            preserve_manual=True,
            release_ids=[7011],
        )
        assert preview_bc_keep["matching_count"] == 0
        assert preview_bc_keep["skipped_manual"] == 1

        # Per-record overwrite_manual=True clears "" suppression row so AI back cover shows
        r2 = await service.ai_scan_release(
            rel_2lp,
            targets=["back_cover", "gatefold"],
            overwrite_manual=True,
        )
        assert store.get_back_cover(7011) is None
        assert r2["back_cover_image"] == "https://i.discogs.com/back7011.jpg"
        assert r2["back_cover_automatic"] is True
        assert r2["gatefold_image"] == "https://i.discogs.com/gf7011.jpg"
        assert r2["gatefold_automatic"] is True


async def test_cv_rescan_preserves_ai_gatefold_and_review_endpoint_exposes_sleeve_targets(
    tmp_path: Path,
) -> None:
    store = VinylStore(tmp_path / "vinyl.db")
    rel = _seed_release(store, 7020, qty="1", descriptions=["LP", "Gatefold"])
    media_dir = tmp_path / "media"
    media_dir.mkdir()
    store.upsert_media_art(
        7020,
        source_key=f"{LLM_VERSION}:llm:{MEDIA_ART_AI_DEFAULT_MODEL}:abc",
        art={"labels": [], "discs": [], "shells": []},
        gatefold="https://i.discogs.com/gf_left.jpg",
        gatefold_right="https://i.discogs.com/gf_right.jpg",
        inner_sleeves=["https://i.discogs.com/inner_1.jpg", ""],
        target_scans={
            "gatefold": {
                "method": "llm",
                "model": MEDIA_ART_AI_DEFAULT_MODEL,
                "version": LLM_VERSION,
                "gallery_hash": "abc",
                "found": True,
                "scanned_at": "2026-12-30T00:00:00+00:00",
            },
            "inner_sleeves": {
                "method": "llm",
                "model": MEDIA_ART_AI_DEFAULT_MODEL,
                "version": LLM_VERSION,
                "gallery_hash": "abc",
                "found": True,
                "scanned_at": "2026-12-30T00:00:00+00:00",
            },
        },
    )

    details = {7020: {"images": [_photo("p1", 600, 600)], "formats": rel["formats"]}}
    async with httpx.AsyncClient(
        transport=httpx.MockTransport(lambda _r: httpx.Response(200, content=_rect_image(300, 300)))
    ) as http:
        service = MediaArtService(
            store,
            _Gallery(details),  # type: ignore[arg-type]
            media_dir=media_dir,
            llm_client=_FakeLLM([]),  # type: ignore[arg-type]
            http_client=http,
            photo_pause_seconds=0,
        )
        # Keyless CV rescan must NOT erase AI gatefold!
        await service.rescan_release(rel)
        after_row = store.get_media_art(7020)
        assert after_row is not None
        assert after_row["gatefold"] == "https://i.discogs.com/gf_left.jpg"
        assert after_row["gatefold_right"] == "https://i.discogs.com/gf_right.jpg"
        assert after_row["target_scans"]["gatefold"]["method"] == "llm"

        client = _app_client(tmp_path, store, service)
        # Preview API returns cost estimate and coverage
        prev = client.post(
            "/api/covers/media-art/ai-assist/preview",
            json={
                "targets": ["back_cover", "gatefold"],
                "scope": "missing",
                "model": MEDIA_ART_AI_BUDGET_MODEL,
            },
        )
        assert prev.status_code == 200
        prev_body = prev.json()
        assert prev_body["matching_count"] == 1
        assert prev_body["estimated_cost_usd"] == 0.0003

        # AI review includes gatefold/inner counts & URLs even with 0 cropped labels
        rev = client.get("/api/covers/media-art/ai-review")
        assert rev.status_code == 200
        rev_body = rev.json()
        assert rev_body["total_ai_scanned"] == 1
        assert rev_body["gatefold_count"] == 1
        item = rev_body["items"][0]
        assert item["category"] == "back_cover_only"
        assert item["gatefold_found"] is True
        assert item["gatefold_url"] == "https://i.discogs.com/gf_left.jpg"
        assert item["gatefold_right_url"] == "https://i.discogs.com/gf_right.jpg"

        # Collection detail exposes media_art_targets
        detail = client.get("/api/collection/7020")
        assert detail.status_code == 200
        dt = detail.json()
        assert dt["media_art_ai_model"] == MEDIA_ART_AI_DEFAULT_MODEL
        assert dt["media_art_targets"]["gatefold"]["status"] == "complete"
        assert dt["media_art_targets"]["gatefold"]["source"] == "ai"
        assert dt["media_art_targets"]["back_cover"]["status"] == "missing"

        # Invalid empty targets rejected with 400
        bad = client.post(
            "/api/covers/media-art/ai-assist/preview",
            json={"targets": []},
        )
        assert bad.status_code == 400

        # Cross-origin write rejected by CSRF middleware
        csrf = client.post(
            "/api/covers/media-art/ai-assist/preview",
            headers={"Origin": "https://evil.example"},
            json={"targets": ["back_cover"]},
        )
        assert csrf.status_code == 403


def test_normalize_and_legacy_source_key_inference() -> None:
    assert normalize_ai_targets(None, kind="vinyl") == (
        "media",
        "back_cover",
        "gatefold",
        "inner_sleeves",
    )
    assert normalize_ai_targets(None, kind="optical") == ("media", "back_cover")
    assert normalize_ai_targets(["gatefold", "back_cover", "back_cover"]) == (
        "back_cover",
        "gatefold",
    )

    legacy_v3 = {
        "source_key": f"3:llm:{MEDIA_ART_AI_DEFAULT_MODEL}:deadbeef",
        "art": {"labels": [], "discs": [], "shells": []},
        "back_cover": None,
        "gatefold": None,
        "inner_sleeves": [],
        "updated_at": "2026-10-01T00:00:00Z",
    }
    scans = effective_target_scans(legacy_v3)
    assert scans["media"]["method"] == "llm"
    assert scans["back_cover"]["method"] == "llm"
    assert "gatefold" not in scans
    assert "inner_sleeves" not in scans

    rel = {
        "release_id": 1,
        "formats": [{"name": "Vinyl", "qty": "1", "descriptions": ["LP"]}],
    }
    statuses = describe_release_ai_targets(
        rel,
        legacy_v3,
        back_pick=None,
        gatefold_pick=None,
        inner_picks={},
        pressing_override=None,
    )
    assert statuses["media"]["status"] == "checked_empty"
    assert statuses["gatefold"]["status"] == "missing"

    # Legacy LLM_VERSION ("4") rows without target_scans keep absent gatefold/inner missing
    # so pre-gatefold scans remain eligible for Missing / Unscanned bulk runs.
    legacy_v4_empty = {
        "source_key": f"{LLM_VERSION}:llm:{MEDIA_ART_AI_DEFAULT_MODEL}:deadbeef",
        "art": {"labels": [], "discs": [], "shells": []},
        "back_cover": None,
        "gatefold": None,
        "inner_sleeves": [],
        "updated_at": "2026-10-01T00:00:00Z",
    }
    v4_empty_scans = effective_target_scans(legacy_v4_empty)
    assert v4_empty_scans["media"]["method"] == "llm"
    assert v4_empty_scans["back_cover"]["method"] == "llm"
    assert "gatefold" not in v4_empty_scans
    assert "inner_sleeves" not in v4_empty_scans
    v4_empty_statuses = describe_release_ai_targets(
        rel,
        legacy_v4_empty,
        back_pick=None,
        gatefold_pick=None,
        inner_picks={},
        pressing_override=None,
    )
    assert v4_empty_statuses["gatefold"]["status"] == "missing"
    assert v4_empty_statuses["inner_sleeves"]["status"] == "missing"

    # Legacy LLM_VERSION ("4") row with a stored gatefold URL infers gatefold as complete (ai).
    legacy_v4_gf = {
        "source_key": f"{LLM_VERSION}:llm:{MEDIA_ART_AI_DEFAULT_MODEL}:deadbeef",
        "art": {"labels": [], "discs": [], "shells": []},
        "back_cover": None,
        "gatefold": "https://i.discogs.com/gf.jpg",
        "inner_sleeves": [],
        "updated_at": "2026-10-01T00:00:00Z",
    }
    v4_gf_scans = effective_target_scans(legacy_v4_gf)
    assert v4_gf_scans["gatefold"]["method"] == "llm"
    assert v4_gf_scans["gatefold"]["found"] is True
    assert "inner_sleeves" not in v4_gf_scans
    v4_gf_statuses = describe_release_ai_targets(
        rel,
        legacy_v4_gf,
        back_pick=None,
        gatefold_pick=None,
        inner_picks={},
        pressing_override=None,
    )
    assert v4_gf_statuses["gatefold"]["status"] == "complete"
    assert v4_gf_statuses["gatefold"]["source"] == "ai"
    assert v4_gf_statuses["inner_sleeves"]["status"] == "missing"


async def test_partial_scan_on_new_release_keeps_unscanned_targets_missing(
    tmp_path: Path,
) -> None:
    store = VinylStore(tmp_path / "vinyl.db")
    rel = _seed_release(store, 7030, title="Fresh Vinyl", qty="1", descriptions=["LP", "Gatefold"])
    media_dir = tmp_path / "media"
    media_dir.mkdir()
    details = {
        7030: {
            "images": [_photo("back7030", 600, 600), _photo("gf7030", 1200, 600)],
            "formats": rel["formats"],
        }
    }
    llm = _FakeLLM(
        [
            {
                "tiles": [{"tile": 1, "category": "outer_back_cover"}],
                "assignments": {
                    "discs": [],
                    "back_cover": 1,
                    "gatefold": {"spread": None, "left": None, "right": None},
                    "inner_sleeves": [],
                },
            }
        ]
    )
    async with httpx.AsyncClient(
        transport=httpx.MockTransport(lambda _r: httpx.Response(200, content=_square_record(150)))
    ) as http:
        service = MediaArtService(
            store,
            _Gallery(details),  # type: ignore[arg-type]
            media_dir=media_dir,
            llm_client=llm,  # type: ignore[arg-type]
            http_client=http,
            photo_pause_seconds=0,
        )
        res = await service.ai_scan_release(rel, targets=["back_cover"])

    assert res["scanned_targets"] == ["back_cover"]
    assert res["back_cover_found"] is True
    assert res["media_art_targets"]["back_cover"]["status"] == "complete"
    assert res["media_art_targets"]["media"]["status"] == "missing"
    assert res["media_art_targets"]["gatefold"]["status"] == "missing"
    assert res["media_art_targets"]["inner_sleeves"]["status"] == "missing"

    preview = service.preview_ai_assist(
        targets=["media", "gatefold", "inner_sleeves"],
        scope="missing",
        release_ids=[7030],
    )
    assert preview["matching_count"] == 1
    assert preview["skipped_already_scanned"] == 0
    assert preview["per_target_matching"] == {
        "media": 1,
        "gatefold": 1,
        "inner_sleeves": 1,
    }
