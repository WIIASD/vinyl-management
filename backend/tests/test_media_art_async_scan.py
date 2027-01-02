from __future__ import annotations

import asyncio
import io
import time
from pathlib import Path
from typing import Any

import httpx
from fastapi.testclient import TestClient
from PIL import Image, ImageDraw

from app.config import Settings
from app.db import VinylStore
from app.main import create_app
from app.services.llm_client import LLMError
from app.services.media_art import (
    _MAX_RELEASE_AI_JOBS,
    _RELEASE_AI_JOB_TTL_SECONDS,
    LLM_CDN_CONCURRENCY,
    MediaArtService,
    _ReleaseAIScanJob,
)
from app.services.media_art_llm import MEDIA_ART_AI_DEFAULT_MODEL


def _jpeg(im: Image.Image) -> bytes:
    buf = io.BytesIO()
    im.save(buf, "JPEG", quality=90)
    return buf.getvalue()


def _square_record(size: int = 300, label_color: str = "#c0392b") -> bytes:
    im = Image.new("RGB", (size, size), "#d8d4cc")
    draw = ImageDraw.Draw(im)
    c = size / 2
    draw.ellipse((c - size * 0.46, c - size * 0.46, c + size * 0.46, c + size * 0.46), "#111111")
    draw.ellipse((c - size * 0.17, c - size * 0.17, c + size * 0.17, c + size * 0.17), label_color)
    return _jpeg(im)


def _rect_image(w: int, h: int, color: str = "#335577") -> bytes:
    return _jpeg(Image.new("RGB", (w, h), color))


def _photo(name: str, w: int = 600, h: int = 600, kind: str = "secondary") -> dict[str, Any]:
    return {
        "type": kind,
        "uri": f"https://i.discogs.com/{name}.jpg",
        "uri150": f"https://i.discogs.com/{name}_t.jpg",
        "width": w,
        "height": h,
    }


class _Gallery:
    def __init__(self, releases: dict[int, dict[str, Any]], *, configured: bool = True) -> None:
        self.releases = releases
        self.is_configured = configured

    async def get_release(self, release_id: int) -> dict[str, Any]:
        return self.releases[release_id]


class _FakeLLM:
    default_model = MEDIA_ART_AI_DEFAULT_MODEL

    def __init__(
        self,
        responses: list[dict[str, Any] | Exception],
        *,
        configured: bool = True,
        gate: asyncio.Event | None = None,
        entered: asyncio.Event | None = None,
    ) -> None:
        self._responses = list(responses)
        self._configured = configured
        self._gate = gate
        self._entered = entered
        self.calls: list[dict[str, Any]] = []

    @property
    def is_configured(self) -> bool:
        return self._configured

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
        self.calls.append({"messages": messages, "model": model or self.default_model})
        if self._entered is not None:
            self._entered.set()
        if self._gate is not None:
            await self._gate.wait()
        nxt = self._responses.pop(0)
        if isinstance(nxt, Exception):
            raise nxt
        return nxt, {"model": model or self.default_model, "total_tokens": 100}


def _seed_release(
    store: VinylStore,
    release_id: int,
    *,
    format_name: str = "Vinyl",
    qty: str = "2",
    descriptions: list[str] | None = None,
) -> dict[str, Any]:
    rel = {
        "instance_id": release_id,
        "release_id": release_id,
        "folder_id": 1,
        "title": f"Synthetic Album {release_id}",
        "artists": ["Demo Quartet"],
        "genres": ["Electronic"],
        "styles": ["Ambient"],
        "labels": [{"name": "Demo Label", "catno": f"DL-{release_id}"}],
        "formats": [
            {
                "name": format_name,
                "qty": qty,
                "text": "180g",
                "descriptions": descriptions if descriptions is not None else ["LP", "Album"],
            }
        ],
        "synced_at": "2026-12-01T00:00:00Z",
    }
    store.upsert_release(rel)
    return store.get_release_by_id(release_id) or rel


async def test_llm_parallel_cdn_fetches_preserve_order_dedup_and_skip_sleep(
    tmp_path: Path,
) -> None:
    store = VinylStore(tmp_path / "vinyl.db")
    rel = _seed_release(store, 9101, qty="2", descriptions=["LP", "Album"])

    # 10 secondary photos with distinct dimensions so tile ordering is verifiable in the prompt,
    # plus one intentionally corrupt thumbnail in the middle to verify relative order preservation.
    images = [_photo("front", 600, 600, kind="primary")]
    for idx in range(1, 11):
        images.append(_photo(f"p{idx}", 600 + idx * 10, 600))
    details = {9101: {"images": images, "formats": rel["formats"]}}

    active_fetches = 0
    max_active_fetches = 0
    full_fetch_counts: dict[str, int] = {}
    sleep_calls: list[float] = []

    async def fake_sleep(seconds: float) -> None:
        sleep_calls.append(seconds)

    async def handler(request: httpx.Request) -> httpx.Response:
        nonlocal active_fetches, max_active_fetches
        active_fetches += 1
        max_active_fetches = max(max_active_fetches, active_fetches)
        url = str(request.url)
        name = url.rsplit("/", 1)[-1].removesuffix(".jpg")
        try:
            # Make earlier photos slower than later ones so out-of-order completion happens.
            if name.endswith("_t"):
                num = int(name.removeprefix("p").removesuffix("_t"))
                await asyncio.sleep(0.004 * (11 - num))
                if num == 5:
                    return httpx.Response(200, content=b"not-a-valid-jpeg")
                return httpx.Response(200, content=_square_record(180))
            full_fetch_counts[url] = full_fetch_counts.get(url, 0) + 1
            num = int(name.removeprefix("p"))
            await asyncio.sleep(0.004 * (11 - num))
            return httpx.Response(200, content=_square_record(300))
        finally:
            active_fetches -= 1

    # Valid tiles after dropping corrupt p5:
    # 1->p1, 2->p2, 3->p3, 4->p4, 5->p6, 6->p7, 7->p8, 8->p9, 9->p10
    llm = _FakeLLM(
        [
            {
                "tiles": [
                    {"tile": 1, "category": "outer_back_cover"},
                    {"tile": 2, "category": "round_label_closeup"},
                    {"tile": 3, "category": "round_label_closeup"},
                    {"tile": 4, "category": "round_label_closeup"},
                    {"tile": 5, "category": "round_label_closeup"},
                ],
                "assignments": {
                    # Assign disc 2 before disc 1 in response, and reuse tile 2 for two sides
                    # to verify deterministic ordering + URL deduplication in Phase 3.
                    "discs": [
                        {"disc": 2, "front": 4, "back": 5},
                        {"disc": 1, "front": 2, "back": 3},
                    ],
                    "back_cover": 1,
                    "gatefold": {"spread": None, "left": None, "right": None},
                    "inner_sleeves": [],
                },
            }
        ]
    )

    phases: list[str] = []
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http:
        service = MediaArtService(
            store,
            _Gallery(details),  # type: ignore[arg-type]
            media_dir=tmp_path / "media",
            llm_client=llm,  # type: ignore[arg-type]
            http_client=http,
            photo_pause_seconds=0.25,
            sleep_fn=fake_sleep,
        )
        res = await service.ai_scan_release(
            rel,
            targets=["media", "back_cover"],
            progress_cb=phases.append,
        )

    # Zero serial photo_pause sleeps during LLM CDN fetches
    assert sleep_calls == []
    # Bounded concurrency actually ran in parallel without exceeding LLM_CDN_CONCURRENCY
    assert 2 <= max_active_fetches <= LLM_CDN_CONCURRENCY
    # Phase callbacks fired in exact order
    assert phases == ["fetching_photos", "fetching_photos", "analyzing", "cropping"]

    # Deterministic slot assembly & source provenance matching original gallery order (p5 skipped)
    assert res["matched_sides"] == 4
    assert res["back_cover_found"] is True
    assert res["back_cover_image"] == "https://i.discogs.com/p1.jpg"
    row = store.get_media_art(9101)
    assert row is not None
    labels = row["art"]["labels"]
    assert len(labels) == 4
    sources = row["sources"]
    assert [sources[fname]["url"] for fname in labels] == [
        "https://i.discogs.com/p2.jpg",
        "https://i.discogs.com/p3.jpg",
        "https://i.discogs.com/p4.jpg",
        "https://i.discogs.com/p6.jpg",
    ]
    # Each full-res URL downloaded exactly once
    assert full_fetch_counts == {
        "https://i.discogs.com/p2.jpg": 1,
        "https://i.discogs.com/p3.jpg": 1,
        "https://i.discogs.com/p4.jpg": 1,
        "https://i.discogs.com/p6.jpg": 1,
    }


async def test_llm_phase3_deduplicates_duplicate_tile_urls(tmp_path: Path) -> None:
    store = VinylStore(tmp_path / "vinyl.db")
    rel = _seed_release(store, 9102, qty="1", descriptions=["LP"])
    # Two secondary entries pointing to the same full-res image URL
    shared_url = "https://i.discogs.com/shared.jpg"
    details = {
        9102: {
            "images": [
                {
                    "type": "secondary",
                    "uri": shared_url,
                    "uri150": "https://i.discogs.com/s1_t.jpg",
                    "width": 600,
                    "height": 600,
                },
                {
                    "type": "secondary",
                    "uri": shared_url,
                    "uri150": "https://i.discogs.com/s2_t.jpg",
                    "width": 600,
                    "height": 600,
                },
            ],
            "formats": rel["formats"],
        }
    }
    full_hits = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal full_hits
        if str(request.url) == shared_url:
            full_hits += 1
        return httpx.Response(200, content=_square_record(240))

    llm = _FakeLLM(
        [
            {
                "tiles": [
                    {"tile": 1, "category": "round_label_closeup"},
                    {"tile": 2, "category": "round_label_closeup"},
                ],
                "assignments": {
                    "discs": [{"disc": 1, "front": 1, "back": 2}],
                    "back_cover": None,
                    "gatefold": {"spread": None, "left": None, "right": None},
                    "inner_sleeves": [],
                },
            }
        ]
    )
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http:
        service = MediaArtService(
            store,
            _Gallery(details),  # type: ignore[arg-type]
            media_dir=tmp_path / "media",
            llm_client=llm,  # type: ignore[arg-type]
            http_client=http,
        )
        res = await service.ai_scan_release(rel, targets=["media"])

    assert res["matched_sides"] == 2
    assert full_hits == 1


async def test_async_release_ai_scan_start_idempotent_status_and_done(tmp_path: Path) -> None:
    store = VinylStore(tmp_path / "vinyl.db")
    rel = _seed_release(store, 9103, qty="1", descriptions=["LP"])
    details = {
        9103: {
            "images": [
                _photo("front", kind="primary"),
                _photo("back"),
                _photo("side-a"),
            ],
            "formats": rel["formats"],
        }
    }
    gate = asyncio.Event()
    entered = asyncio.Event()
    llm = _FakeLLM(
        [
            {
                "tiles": [
                    {"tile": 1, "category": "outer_back_cover"},
                    {"tile": 2, "category": "round_label_closeup"},
                ],
                "assignments": {
                    "discs": [{"disc": 1, "front": 2, "back": None}],
                    "back_cover": 1,
                    "gatefold": {"spread": None, "left": None, "right": None},
                    "inner_sleeves": [],
                },
            }
        ],
        gate=gate,
        entered=entered,
    )

    def handler(request: httpx.Request) -> httpx.Response:
        if "back" in str(request.url):
            return httpx.Response(200, content=_rect_image(300, 300))
        return httpx.Response(200, content=_square_record(240))

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http:
        service = MediaArtService(
            store,
            _Gallery(details),  # type: ignore[arg-type]
            media_dir=tmp_path / "media",
            llm_client=llm,  # type: ignore[arg-type]
            http_client=http,
        )
        assert service.get_ai_scan_release_status(9103)["state"] == "idle"

        started = service.start_ai_scan_release(rel, targets=["media", "back_cover"])
        assert started["state"] == "running"
        assert started["phase"] == "fetching_photos"
        assert started["targets"] == ["media", "back_cover"]
        assert started["started_at"] is not None

        # Wait until background task reaches LLM call (phase == "analyzing")
        await asyncio.wait_for(entered.wait(), timeout=5.0)
        mid = service.get_ai_scan_release_status(9103)
        assert mid["state"] == "running"
        assert mid["phase"] == "analyzing"

        # Double-start while running is idempotent (same started_at, no extra LLM call)
        dup = service.start_ai_scan_release(rel, targets=["media", "back_cover"])
        assert dup["state"] == "running"
        assert dup["started_at"] == started["started_at"]

        gate.set()
        job = service._release_ai_jobs[9103]
        assert job.task is not None
        await asyncio.wait_for(job.task, timeout=5.0)

        done = service.get_ai_scan_release_status(9103)
        assert done["state"] == "done"
        assert done["phase"] == "done"
        assert done["error"] is None
        assert done["finished_at"] is not None
        assert done["result"] is not None
        assert done["result"]["release_id"] == 9103
        assert done["result"]["matched_sides"] == 1
        assert done["result"]["back_cover_found"] is True
        assert done["result"]["back_cover_image"] == "https://i.discogs.com/back.jpg"
        assert isinstance(done["result"]["inner_sleeves"], list)
        assert len(llm.calls) == 1


def test_async_release_ai_scan_http_routes_validation_error_and_503(tmp_path: Path) -> None:
    store = VinylStore(tmp_path / "vinyl.db")
    _seed_release(store, 9104, qty="1", descriptions=["LP"])
    _seed_release(store, 9105, format_name="File", qty="1", descriptions=["MP3"])
    details = {
        9104: {
            "images": [_photo("back"), _photo("side-a")],
            "formats": [{"name": "Vinyl", "qty": "1", "descriptions": ["LP"]}],
        }
    }
    llm = _FakeLLM(
        [
            LLMError("OpenRouter upstream timeout"),
            {
                "tiles": [
                    {"tile": 1, "category": "outer_back_cover"},
                    {"tile": 2, "category": "round_label_closeup"},
                ],
                "assignments": {
                    "discs": [{"disc": 1, "front": 2, "back": None}],
                    "back_cover": 1,
                    "gatefold": {"spread": None, "left": None, "right": None},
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
        settings=settings,
        store=store,
        discogs_client=_Gallery(details),  # type: ignore[arg-type]
        llm_client=llm,  # type: ignore[arg-type]
    )
    app.state.media_art_service._http_client = httpx.AsyncClient(
        transport=httpx.MockTransport(lambda _r: httpx.Response(200, content=_square_record(200)))
    )

    with TestClient(app) as client:
        # Initial idle status
        st0 = client.get("/api/covers/9104/media-art/ai-scan/status")
        assert st0.status_code == 200
        assert st0.json()["state"] == "idle"
        assert st0.json()["phase"] == "idle"

        # Fast-fail validations
        assert client.get("/api/covers/99999/media-art/ai-scan/status").status_code == 404
        assert client.post("/api/covers/99999/media-art/ai-scan/start", json={}).status_code == 404
        assert client.post("/api/covers/9105/media-art/ai-scan/start", json={}).status_code == 400
        assert (
            client.post(
                "/api/covers/9104/media-art/ai-scan/start", json={"targets": []}
            ).status_code
            == 400
        )
        assert (
            client.post(
                "/api/covers/9104/media-art/ai-scan/start",
                json={"model": "bad model"},
            ).status_code
            == 400
        )
        assert (
            client.post(
                "/api/covers/9104/media-art/ai-scan/start",
                json={},
                headers={"Origin": "https://evil.example"},
            ).status_code
            == 403
        )

        # First start fails with LLMError -> status transitions to error
        r_err = client.post(
            "/api/covers/9104/media-art/ai-scan/start",
            json={"targets": ["media", "back_cover"]},
        )
        assert r_err.status_code == 202
        err_status = None
        for _ in range(50):
            body = client.get("/api/covers/9104/media-art/ai-scan/status").json()
            if body["state"] == "error":
                err_status = body
                break
            time.sleep(0.02)
        assert err_status is not None
        assert err_status["phase"] == "error"
        assert err_status["error"] == "OpenRouter upstream timeout"
        assert err_status["result"] is None

        # Retry start succeeds -> status transitions to done with full MediaArtAIScanResponse
        r_ok = client.post(
            "/api/covers/9104/media-art/ai-scan/start",
            json={"targets": ["media", "back_cover"]},
        )
        assert r_ok.status_code == 202
        done_status = None
        for _ in range(50):
            body = client.get("/api/covers/9104/media-art/ai-scan/status").json()
            if body["state"] == "done":
                done_status = body
                break
            time.sleep(0.02)
        assert done_status is not None
        assert done_status["phase"] == "done"
        assert done_status["error"] is None
        assert done_status["result"]["matched_sides"] == 1
        assert done_status["result"]["back_cover_found"] is True
        assert done_status["result"]["scanned_targets"] == ["media", "back_cover"]

    # 503 when LLM is not configured
    unconf_app = create_app(
        settings=settings,
        store=store,
        discogs_client=_Gallery(details),  # type: ignore[arg-type]
        llm_client=_FakeLLM([], configured=False),  # type: ignore[arg-type]
    )
    with TestClient(unconf_app) as unconf_client:
        assert (
            unconf_client.post("/api/covers/9104/media-art/ai-scan/start", json={}).status_code
            == 503
        )

    # 503 when Discogs is not configured
    no_discogs_app = create_app(
        settings=settings,
        store=store,
        discogs_client=_Gallery(details, configured=False),  # type: ignore[arg-type]
        llm_client=_FakeLLM([]),  # type: ignore[arg-type]
    )
    with TestClient(no_discogs_app) as no_discogs_client:
        assert (
            no_discogs_client.post("/api/covers/9104/media-art/ai-scan/start", json={}).status_code
            == 503
        )


def test_release_ai_jobs_pruning_keeps_running_and_bounds_cache(tmp_path: Path) -> None:
    store = VinylStore(tmp_path / "vinyl.db")
    service = MediaArtService(
        store,
        _Gallery({}),  # type: ignore[arg-type]
        media_dir=tmp_path / "media",
        llm_client=_FakeLLM([]),  # type: ignore[arg-type]
    )
    now = time.monotonic()
    # Expired finished job should be pruned
    service._release_ai_jobs[1] = _ReleaseAIScanJob(
        release_id=1,
        state="done",
        phase="done",
        updated_monotonic=now - _RELEASE_AI_JOB_TTL_SECONDS - 10,
    )
    # Running job with old timestamp must NEVER be pruned
    service._release_ai_jobs[2] = _ReleaseAIScanJob(
        release_id=2,
        state="running",
        phase="analyzing",
        updated_monotonic=now - _RELEASE_AI_JOB_TTL_SECONDS - 100,
    )
    # Fill past _MAX_RELEASE_AI_JOBS with finished jobs
    for rid in range(100, 100 + _MAX_RELEASE_AI_JOBS + 10):
        service._release_ai_jobs[rid] = _ReleaseAIScanJob(
            release_id=rid,
            state="done",
            phase="done",
            updated_monotonic=now - (200 - rid) * 0.01,
        )

    service._prune_release_ai_jobs()
    assert 1 not in service._release_ai_jobs
    assert 2 in service._release_ai_jobs
    assert len(service._release_ai_jobs) <= _MAX_RELEASE_AI_JOBS
