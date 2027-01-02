from __future__ import annotations

import asyncio
from pathlib import Path
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.db import VinylStore
from app.main import create_app
from app.services.media_art import MediaArtService
from app.services.media_art_llm import MEDIA_ART_AI_DEFAULT_MODEL
from app.services.preview_service import PreviewService


class _FakeGallery:
    is_configured = True

    def __init__(self, releases: dict[int, dict[str, Any]] | None = None) -> None:
        self.releases = releases or {}
        self.requested_ids: list[int] = []

    async def get_release(self, release_id: int) -> dict[str, Any]:
        self.requested_ids.append(release_id)
        return self.releases.get(release_id, {"images": [], "formats": []})


class _FakeLLM:
    default_model = MEDIA_ART_AI_DEFAULT_MODEL

    def __init__(self) -> None:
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
        return (
            {
                "tiles": [],
                "assignments": {
                    "discs": [],
                    "back_cover": None,
                    "gatefold": {"spread": None, "left": None, "right": None},
                    "inner_sleeves": [],
                },
            },
            {"model": model or self.default_model, "total_tokens": 10},
        )


def _seed_release(
    store: VinylStore,
    release_id: int,
    *,
    instance_id: int | None = None,
    title: str = "Synth LP",
    artist: str = "Demo Artist",
    format_name: str = "Vinyl",
    tracks: list[dict[str, str]] | None = None,
) -> dict[str, Any]:
    iid = instance_id if instance_id is not None else release_id
    rec = {
        "instance_id": iid,
        "release_id": release_id,
        "folder_id": 1,
        "title": title,
        "artists": [artist],
        "genres": ["Electronic"],
        "styles": ["Synth-pop"],
        "labels": [{"name": "Demo Label", "catno": f"DL-{release_id}"}],
        "formats": [
            {
                "name": format_name,
                "qty": "1",
                "text": "",
                "descriptions": ["LP"] if format_name == "Vinyl" else ["File"],
            }
        ],
        "tracklist": tracks
        if tracks is not None
        else [{"position": "A1", "title": f"Opening Track {release_id}", "duration": "3:30"}],
        "synced_at": "2026-12-01T00:00:00Z",
    }
    store.upsert_release(rec)
    return store.get_release_by_id(release_id) or rec


def _make_client(tmp_path: Path, store: VinylStore, service: MediaArtService) -> TestClient:
    app = create_app(
        settings=Settings(
            data_dir=tmp_path,
            db_path=tmp_path / "vinyl.db",
            static_dir=tmp_path / "missing-static",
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


def test_db_triage_dismissals_crud_and_delete_release_cleanup(tmp_path: Path) -> None:
    store = VinylStore(tmp_path / "vinyl.db")
    _seed_release(store, 9101, instance_id=91011, title="First Press Copy A")
    _seed_release(store, 9101, instance_id=91012, title="First Press Copy B")
    _seed_release(store, 9102, instance_id=91021, title="Second Release")

    assert store.list_media_triage_dismissals() == {}
    assert store.get_media_triage_dismissals(9101) == []

    # Add single scope, then multiple out-of-order/duplicate scopes -> canonical order
    assert store.set_media_triage_dismissed(9101, ["cover"], dismissed=True) == ["cover"]
    assert store.set_media_triage_dismissed(
        9101, ["previews", "media", "cover"], dismissed=True, reason="no_photos"
    ) == ["media", "cover", "previews"]
    assert store.get_media_triage_dismissals(9101) == ["media", "cover", "previews"]

    assert store.set_media_triage_dismissed(9102, ["previews"], dismissed=True) == ["previews"]
    assert store.list_media_triage_dismissals() == {
        9101: ["media", "cover", "previews"],
        9102: ["previews"],
    }

    # Remove one scope and keep the rest
    assert store.set_media_triage_dismissed(9101, ["cover"], dismissed=False) == [
        "media",
        "previews",
    ]
    assert store.get_media_triage_dismissals(9101) == ["media", "previews"]

    # Deleting one copy when another instance of the same release_id remains preserves dismissals
    store.delete_release_by_instance(91011)
    assert store.get_media_triage_dismissals(9101) == ["media", "previews"]

    # Deleting the last instance cleans up orphaned dismissals for that release only
    store.delete_release_by_instance(91012)
    assert store.get_media_triage_dismissals(9101) == []
    assert store.list_media_triage_dismissals() == {9102: ["previews"]}

    # Removing the final scope drops the key from list_media_triage_dismissals
    assert store.set_media_triage_dismissed(9102, ["previews"], dismissed=False) == []
    assert store.list_media_triage_dismissals() == {}

    # Store-level validation rejects empty or unknown scopes
    with pytest.raises(ValueError):
        store.set_media_triage_dismissed(9102, [], dismissed=True)
    with pytest.raises(ValueError):
        store.set_media_triage_dismissed(9102, ["invalid"], dismissed=True)


def test_triage_dismiss_api_endpoint_and_validation(tmp_path: Path) -> None:
    store = VinylStore(tmp_path / "vinyl.db")
    _seed_release(store, 9201, title="Alpha LP")
    _seed_release(store, 9202, title="Beta LP")

    service = MediaArtService(
        store,
        _FakeGallery(),  # type: ignore[arg-type]
        media_dir=tmp_path / "media",
        llm_client=_FakeLLM(),  # type: ignore[arg-type]
        photo_pause_seconds=0,
    )
    client = _make_client(tmp_path, store, service)

    # 404 for unknown release
    missing = client.put(
        "/api/covers/99999/triage-dismiss",
        json={"dismissed": True, "scopes": ["media"]},
    )
    assert missing.status_code == 404

    # 422 for empty scopes or invalid scope
    empty_scopes = client.put(
        "/api/covers/9201/triage-dismiss",
        json={"dismissed": True, "scopes": []},
    )
    assert empty_scopes.status_code == 422

    bad_scope = client.put(
        "/api/covers/9201/triage-dismiss",
        json={"dismissed": True, "scopes": ["labels"]},
    )
    assert bad_scope.status_code == 422

    # 200 dismiss & accumulate scopes in canonical order
    r1 = client.put(
        "/api/covers/9201/triage-dismiss",
        json={"dismissed": True, "scopes": ["previews", "media"]},
    )
    assert r1.status_code == 200
    assert r1.json() == {
        "release_id": 9201,
        "scopes": ["media", "previews"],
        "triage_dismissals": {"9201": ["media", "previews"]},
    }

    r2 = client.put(
        "/api/covers/9202/triage-dismiss",
        json={"dismissed": True, "scopes": ["cover"], "reason": "vinyl_exclusive_sleeve"},
    )
    assert r2.status_code == 200
    assert r2.json() == {
        "release_id": 9202,
        "scopes": ["cover"],
        "triage_dismissals": {
            "9201": ["media", "previews"],
            "9202": ["cover"],
        },
    }

    # Restore a single scope on 9201 while leaving the other intact
    r3 = client.put(
        "/api/covers/9201/triage-dismiss",
        json={"dismissed": False, "scopes": ["media"]},
    )
    assert r3.status_code == 200
    assert r3.json() == {
        "release_id": 9201,
        "scopes": ["previews"],
        "triage_dismissals": {
            "9201": ["previews"],
            "9202": ["cover"],
        },
    }


def test_media_art_status_piggybacks_dismissals_and_excludes_media_scope(
    tmp_path: Path,
) -> None:
    store = VinylStore(tmp_path / "vinyl.db")
    _seed_release(store, 9301, title="Vinyl A")
    _seed_release(store, 9302, title="Vinyl B")
    _seed_release(store, 9303, title="Vinyl C")
    _seed_release(store, 9304, title="Digital EP", format_name="File")

    # Mark 9301 as AI-scanned (empty result, still incomplete) to check ai_scanned stays accurate
    store.upsert_media_art(
        9301,
        source_key="3:llm:older-model:hash1",
        art={"labels": [], "discs": [], "shells": []},
    )

    service = MediaArtService(
        store,
        _FakeGallery(),  # type: ignore[arg-type]
        media_dir=tmp_path / "media",
        llm_client=_FakeLLM(),  # type: ignore[arg-type]
        photo_pause_seconds=0,
    )
    client = _make_client(tmp_path, store, service)

    before = client.get("/api/covers/media-art/status")
    assert before.status_code == 200
    bdata = before.json()
    assert bdata["total_releases"] == 3
    assert bdata["ai_scanned"] == 1
    assert bdata["missing_or_incomplete"] == 3
    assert bdata["triage_dismissals"] == {}

    # Dismiss media on 9301, only cover+previews on 9302, and cover on digital 9304
    store.set_media_triage_dismissed(9301, ["media"], dismissed=True)
    store.set_media_triage_dismissed(9302, ["cover", "previews"], dismissed=True)
    store.set_media_triage_dismissed(9304, ["cover"], dismissed=True)

    after = client.get("/api/covers/media-art/status")
    assert after.status_code == 200
    adata = after.json()
    assert adata["total_releases"] == 3
    assert adata["ai_scanned"] == 1
    assert adata["missing_or_incomplete"] == 2
    assert adata["triage_dismissals"] == {
        "9301": ["media"],
        "9302": ["cover", "previews"],
        "9304": ["cover"],
    }

    # Restoring media on 9301 restores missing_or_incomplete back to 3
    store.set_media_triage_dismissed(9301, ["media"], dismissed=False)
    restored = client.get("/api/covers/media-art/status")
    assert restored.status_code == 200
    assert restored.json()["missing_or_incomplete"] == 3


def test_bulk_ai_assist_preview_and_start_skip_media_dismissed_unless_explicit(
    tmp_path: Path,
) -> None:
    store = VinylStore(tmp_path / "vinyl.db")
    _seed_release(store, 9401, title="Dismissed Media LP")
    _seed_release(store, 9402, title="Dismissed Cover Only LP")
    _seed_release(store, 9403, title="Active Queue LP")

    store.set_media_triage_dismissed(9401, ["media"], dismissed=True)
    store.set_media_triage_dismissed(9402, ["cover", "previews"], dismissed=True)

    gallery = _FakeGallery(
        {
            9401: {"images": [], "formats": []},
            9402: {"images": [], "formats": []},
            9403: {"images": [], "formats": []},
        }
    )
    service = MediaArtService(
        store,
        gallery,  # type: ignore[arg-type]
        media_dir=tmp_path / "media",
        llm_client=_FakeLLM(),  # type: ignore[arg-type]
        photo_pause_seconds=0,
    )
    client = _make_client(tmp_path, store, service)

    # Library-wide missing scan skips 9401 ("media" dismissed), includes 9402 & 9403
    prev_missing = client.post(
        "/api/covers/media-art/ai-assist/preview",
        json={"scope": "missing", "targets": ["media", "back_cover"]},
    )
    assert prev_missing.status_code == 200
    pm = prev_missing.json()
    assert pm["matching_count"] == 2
    assert pm["skipped_dismissed"] == 1

    # Library-wide rescan also skips 9401 ("media" dismissed)
    prev_rescan = client.post(
        "/api/covers/media-art/ai-assist/preview",
        json={"scope": "rescan", "targets": ["media"]},
    )
    assert prev_rescan.status_code == 200
    pr = prev_rescan.json()
    assert pr["matching_count"] == 2
    assert pr["skipped_dismissed"] == 1

    # Explicit release_ids overrides library-wide dismissal skip
    prev_explicit = client.post(
        "/api/covers/media-art/ai-assist/preview",
        json={"scope": "missing", "targets": ["media"], "release_ids": [9401]},
    )
    assert prev_explicit.status_code == 200
    pe = prev_explicit.json()
    assert pe["matching_count"] == 1
    assert pe["skipped_dismissed"] == 0

    # start_ai_assist (library-wide) only schedules 9402 & 9403
    async def _run_start(release_ids: list[int] | None) -> int:
        started = service.start_ai_assist(
            scope="missing",
            targets=["media"],
            release_ids=release_ids,
        )
        assert started is True
        task = service._ai_task
        assert task is not None
        await task
        return service._ai_total

    total_library = asyncio.run(_run_start(None))
    assert total_library == 2
    assert sorted(gallery.requested_ids) == [9402, 9403]

    # Explicit start_ai_assist with [9401] still runs on 9401
    gallery.requested_ids.clear()
    total_explicit = asyncio.run(_run_start([9401]))
    assert total_explicit == 1
    assert gallery.requested_ids == [9401]


def test_preview_backfill_skips_previews_dismissed_unless_forced(tmp_path: Path) -> None:
    store = VinylStore(tmp_path / "vinyl.db")
    _seed_release(store, 9501, title="Dismissed Previews Album", artist="Artist One")
    _seed_release(store, 9502, title="Dismissed Media Only Album", artist="Artist Two")
    _seed_release(store, 9503, title="Active Preview Album", artist="Artist Three")

    store.set_media_triage_dismissed(9501, ["previews"], dismissed=True)
    store.set_media_triage_dismissed(9502, ["media", "cover"], dismissed=True)

    queried_terms: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        queried_terms.append(request.url.params.get("term") or "")
        return httpx.Response(200, json={"results": []})

    service = PreviewService(
        store,
        transport=httpx.MockTransport(handler),
        min_interval_seconds=0,
    )

    # force=False skips 9501 ("previews" dismissed), keeps 9502 and 9503
    async def _run_backfill(*, force: bool) -> dict[str, Any]:
        status = service.start_backfill(force=force)
        task = service._backfill_task
        assert task is not None
        await task
        return status

    started_normal = asyncio.run(_run_backfill(force=False))
    assert started_normal["progress"]["total"] == 2
    assert service.progress.processed == 2
    assert not any("Dismissed Previews Album" in term for term in queried_terms)
    assert any("Dismissed Media Only Album" in term for term in queried_terms)
    assert any("Active Preview Album" in term for term in queried_terms)

    # force=True still runs on 9501 even though "previews" is dismissed
    queried_terms.clear()
    started_forced = asyncio.run(_run_backfill(force=True))
    assert started_forced["progress"]["total"] == 3
    assert service.progress.processed == 3
    assert any("Dismissed Previews Album" in term for term in queried_terms)
