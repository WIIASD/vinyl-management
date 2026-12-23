from __future__ import annotations

import asyncio
import json
from pathlib import Path

import httpx
from fastapi.testclient import TestClient

from app.config import Settings
from app.db import VinylStore
from app.main import create_app
from app.services.preview_service import (
    PreviewService,
    attach_previews_to_tracklist,
    is_valid_preview_url,
    match_tracks_to_itunes,
)
from app.services.showcase_exporter import build_showcase_payload


def _seed_store(tmp_path: Path) -> VinylStore:
    store = VinylStore(tmp_path / "vinyl.db")
    store.upsert_release(
        {
            "instance_id": 1,
            "release_id": 1001,
            "folder_id": 1,
            "date_added": "2026-01-01T00:00:00Z",
            "rating": 5,
            "title": "進撃の巨人 = Attack On Titan OST",
            "artists": ["Hiroyuki Sawano (2)"],
            "year": 2013,
            "genres": ["Stage & Screen"],
            "styles": ["Anime", "Soundtrack"],
            "labels": [{"name": "Pony Canyon", "catno": "PCXG-1"}],
            "formats": [{"name": "Vinyl", "qty": "2", "text": "Black", "descriptions": ["LP"]}],
            "cover_image": "https://example.invalid/cover1.jpg",
            "thumb": "https://example.invalid/cover1.jpg",
            "tracklist": [
                {"position": "", "title": "Side A", "duration": "", "type": "heading"},
                {"position": "A1", "title": "at'aek ON taitn", "duration": "4:16", "type": "track"},
                {"position": "A2", "title": "Guren no Yumiya", "duration": "5:15", "type": "track"},
            ],
            "videos": [{"title": "Preview", "url": "https://www.youtube.com/watch?v=abc"}],
        }
    )
    store.upsert_release(
        {
            "instance_id": 2,
            "release_id": 1002,
            "folder_id": 1,
            "date_added": "2026-01-02T00:00:00Z",
            "rating": 0,
            "title": "Rare Vinyl Exclusive",
            "artists": ["Obscure Composer"],
            "year": 2024,
            "genres": ["Stage & Screen"],
            "styles": ["Soundtrack"],
            "labels": [{"name": "Tiny Press", "catno": "TP-01"}],
            "formats": [{"name": "Vinyl", "qty": "1", "text": "Clear", "descriptions": ["LP"]}],
            "cover_image": None,
            "thumb": None,
            "tracklist": [
                {"position": "A1", "title": "Hidden Track", "duration": "3:00", "type": "track"},
            ],
            "videos": [],
        }
    )
    return store


def test_is_valid_preview_url() -> None:
    assert is_valid_preview_url(
        "https://audio-ssl.itunes.apple.com/itunes-assets/AudioPreview211/v4/a/b/c.m4a"
    )
    assert is_valid_preview_url("https://is1-ssl.mzstatic.com/track/sample.m4a")
    assert not is_valid_preview_url("http://audio-ssl.itunes.apple.com/insecure.m4a")
    assert not is_valid_preview_url("https://evil.example/audio.m4a")
    assert not is_valid_preview_url("javascript:alert(1)")
    assert not is_valid_preview_url(None)


def test_match_tracks_rejects_karaoke_and_handles_bilingual_titles() -> None:
    rel = {
        "title": "進撃の巨人 = Attack On Titan OST",
        "artists": ["Hiroyuki Sawano"],
        "tracklist": [
            {"position": "", "title": "Side A", "duration": "", "type": "heading"},
            {
                "position": "A1",
                "title": "紅蓮の弓矢 = Guren no Yumiya",
                "duration": "5:15",
                "type": "track",
            },
        ],
    }
    itunes_tracks = [
        {
            "trackId": 10,
            "trackName": "Guren no Yumiya (Karaoke Version)",
            "artistName": "Karaoke Band",
            "trackTimeMillis": 315000,
            "previewUrl": "https://audio-ssl.itunes.apple.com/itunes-assets/karaoke.m4a",
        },
        {
            "trackId": 11,
            "trackName": "Guren no Yumiya",
            "artistName": "Linked Horizon",
            "trackTimeMillis": 316000,
            "previewUrl": "https://audio-ssl.itunes.apple.com/itunes-assets/real.m4a",
        },
    ]
    matches = match_tracks_to_itunes(rel, itunes_tracks)
    assert len(matches) == 1
    assert matches[0]["track_index"] == 1
    assert matches[0]["itunes_track_id"] == 11
    assert matches[0]["preview_url"].endswith("/real.m4a")


def test_resolve_release_and_song_fallback_and_export_integration(tmp_path: Path) -> None:
    store = _seed_store(tmp_path)
    covers_dir = tmp_path / "covers"
    covers_dir.mkdir()

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/search":
            entity = request.url.params.get("entity")
            term = request.url.params.get("term") or ""
            if entity == "album" and "Attack On Titan" in term:
                return httpx.Response(
                    200,
                    json={
                        "results": [
                            {
                                "collectionId": 555,
                                "collectionName": "Attack on Titan Original Soundtrack",
                                "artistName": "Hiroyuki Sawano",
                            }
                        ]
                    },
                )
            if entity == "album":
                return httpx.Response(200, json={"results": []})
            if entity == "song" and "Hidden Track" in term:
                return httpx.Response(200, json={"results": []})
        if request.url.path == "/lookup" and request.url.params.get("id") == "555":
            return httpx.Response(
                200,
                json={
                    "results": [
                        {"wrapperType": "collection", "collectionId": 555},
                        {
                            "wrapperType": "track",
                            "kind": "song",
                            "trackId": 901,
                            "trackName": "at'aek ON taitn",
                            "trackTimeMillis": 256000,
                            "previewUrl": "https://audio-ssl.itunes.apple.com/itunes-assets/a1.m4a",
                        },
                        {
                            "wrapperType": "track",
                            "kind": "song",
                            "trackId": 902,
                            "trackName": "Guren no Yumiya",
                            "trackTimeMillis": 315000,
                            "previewUrl": "https://audio-ssl.itunes.apple.com/itunes-assets/a2.m4a",
                        },
                    ]
                },
            )
        return httpx.Response(200, json={"results": []})

    transport = httpx.MockTransport(handler)
    service = PreviewService(store, transport=transport, min_interval_seconds=0.0)

    res1 = asyncio.run(service.resolve_release(1001))
    assert res1["meta"]["status"] == "matched"
    assert res1["meta"]["matched_tracks"] == 2
    assert res1["tracklist"][0]["preview_url"] is None  # heading
    assert res1["tracklist"][1]["preview_url"].endswith("/a1.m4a")
    assert res1["tracklist"][2]["preview_url"].endswith("/a2.m4a")

    res2 = asyncio.run(service.resolve_release(1002))
    assert res2["meta"]["status"] == "unmatched"
    assert res2["meta"]["matched_tracks"] == 0

    status = service.get_status()
    assert status["matched_releases"] == 1
    assert status["unmatched_releases"] == 1
    assert status["unchecked_releases"] == 0
    assert status["matched_tracks"] == 2
    assert status["unmatched"][0]["release_id"] == 1002
    assert status["unmatched"][0]["has_youtube_videos"] is False

    # Static showcase export attaches validated preview_url at exact track_index
    payload, _ = build_showcase_payload(store, covers_dir=covers_dir, title="Archive")
    item_1001 = next(i for i in payload["items"] if i["release_id"] == 1001)
    assert item_1001["tracklist"][1]["preview_url"].endswith("/a1.m4a")
    assert item_1001["tracklist"][2]["preview_url"].endswith("/a2.m4a")
    assert "preview_url" not in item_1001["tracklist"][0]
    assert "CANARY_" not in json.dumps(payload)


def test_preview_api_routes_and_song_fallback(tmp_path: Path) -> None:
    store = _seed_store(tmp_path)

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/search" and request.url.params.get("entity") == "song":
            return httpx.Response(
                200,
                json={
                    "results": [
                        {
                            "trackId": 777,
                            "trackName": "Hidden Track",
                            "artistName": "Obscure Composer",
                            "trackTimeMillis": 180000,
                            "previewUrl": "https://audio-ssl.itunes.apple.com/itunes-assets/hidden.m4a",
                        }
                    ]
                },
            )
        return httpx.Response(200, json={"results": []})

    settings = Settings(
        data_dir=tmp_path / "data",
        db_path=tmp_path / "vinyl.db",
        static_dir=tmp_path / "missing-static",
        discogs_token=None,
        discogs_username=None,
        discogs_env_file=None,
        legacy_vinyl_dir=None,
        enable_scheduler=False,
    )
    app = create_app(settings=settings, store=store)
    app.state.preview_service = PreviewService(
        store,
        transport=httpx.MockTransport(handler),
        min_interval_seconds=0.0,
    )

    with TestClient(app) as client:
        st = client.get("/api/previews/status")
        assert st.status_code == 200
        assert st.json()["unchecked_releases"] == 2

        resolved = client.post("/api/previews/1002/resolve")
        assert resolved.status_code == 200
        assert resolved.json()["meta"]["status"] == "matched"
        assert resolved.json()["tracklist"][0]["preview_url"].endswith("/hidden.m4a")

        detail = client.get("/api/collection/1002")
        assert detail.status_code == 200
        assert detail.json()["tracklist"][0]["preview_url"].endswith("/hidden.m4a")

        missing = client.post("/api/previews/999999/resolve")
        assert missing.status_code == 404

    attached = attach_previews_to_tracklist(
        [{"position": "A1", "title": "T", "duration": "1:00", "type": "track"}],
        {0: {"preview_url": "https://evil.example/bad.m4a"}},
    )
    assert attached[0]["preview_url"] is None
