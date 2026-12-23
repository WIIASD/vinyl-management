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
    _extract_itunes_collection_id,
    attach_previews_to_tracklist,
    is_valid_preview_url,
    match_tracks_by_order,
    match_tracks_smart_manual,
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


def test_extract_itunes_collection_id() -> None:
    assert _extract_itunes_collection_id("1659029354") == (1659029354, None)
    assert _extract_itunes_collection_id("id1659029354") == (1659029354, None)
    assert _extract_itunes_collection_id(
        "https://music.apple.com/jp/album/kessoku-band/1659029354?i=1659029356"
    ) == (1659029354, "jp")
    assert _extract_itunes_collection_id(
        "https://music.apple.com/us/album/some-ost/id987654321"
    ) == (987654321, "us")
    assert _extract_itunes_collection_id("Kessoku Band") == (None, None)


def test_manual_search_apply_order_smart_and_backfill_preservation(tmp_path: Path) -> None:
    store = _seed_store(tmp_path)
    store.upsert_release(
        {
            "instance_id": 3,
            "release_id": 1003,
            "folder_id": 1,
            "date_added": "2026-01-03T00:00:00Z",
            "rating": 5,
            "title": "結束バンド",
            "artists": ["結束バンド"],
            "year": 2022,
            "genres": ["Rock"],
            "styles": ["J-Rock", "Anime"],
            "labels": [{"name": "Aniplex", "catno": "SVWC-1"}],
            "formats": [{"name": "Vinyl", "qty": "2", "text": "Black", "descriptions": ["LP"]}],
            "cover_image": None,
            "thumb": None,
            "tracklist": [
                {
                    "position": "A1",
                    "title": "青春コンプレックス",
                    "duration": "3:23",
                    "type": "track",
                },
                {
                    "position": "A2",
                    "title": "ひとりぼっち東京",
                    "duration": "3:52",
                    "type": "track",
                },
            ],
            "videos": [],
        }
    )

    jp_tracks = [
        {
            "wrapperType": "collection",
            "collectionId": 222333,
            "collectionName": "Kessoku Band",
            "artistName": "Kessoku Band",
            "trackCount": 2,
        },
        {
            "wrapperType": "track",
            "kind": "song",
            "discNumber": 1,
            "trackNumber": 2,
            "trackId": 2002,
            "trackName": "Hitoribocchi Tokyo",
            "trackTimeMillis": 233000,
            "previewUrl": "https://audio-ssl.itunes.apple.com/itunes-assets/k2.m4a",
        },
        {
            "wrapperType": "track",
            "kind": "song",
            "discNumber": 1,
            "trackNumber": 1,
            "trackId": 2001,
            "trackName": "Seishun Complex",
            "trackTimeMillis": 203000,
            "previewUrl": "https://audio-ssl.itunes.apple.com/itunes-assets/k1.m4a",
        },
    ]

    rel_1003 = store.get_release_by_id(1003)
    assert rel_1003 is not None
    # Pure title match cannot bridge Kanji vs Romaji, but smart manual duration fallback & order can
    order_matches = match_tracks_by_order(rel_1003, jp_tracks[1:])
    assert [m["itunes_track_id"] for m in order_matches] == [2001, 2002]
    smart_matches = match_tracks_smart_manual(rel_1003, jp_tracks[1:])
    assert [m["itunes_track_id"] for m in smart_matches] == [2001, 2002]

    called_terms: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/search" and request.url.params.get("entity") == "album":
            term = request.url.params.get("term") or ""
            called_terms.append(term)
            return httpx.Response(
                200,
                json={
                    "results": [
                        {
                            "wrapperType": "collection",
                            "collectionId": 222333,
                            "collectionName": "Kessoku Band",
                            "artistName": "Kessoku Band",
                            "trackCount": 2,
                            "artworkUrl100": "https://is1-ssl.mzstatic.com/art/100x100.jpg",
                            "releaseDate": "2022-12-25T00:00:00Z",
                            "collectionViewUrl": "https://music.apple.com/jp/album/222333",
                        }
                    ]
                },
            )
        if request.url.path == "/lookup" and request.url.params.get("id") == "222333":
            if request.url.params.get("entity") == "album":
                return httpx.Response(200, json={"results": [jp_tracks[0]]})
            return httpx.Response(200, json={"results": jp_tracks})
        return httpx.Response(200, json={"results": []})

    service = PreviewService(store, transport=httpx.MockTransport(handler), min_interval_seconds=0)

    # Keyword search + direct Apple Music URL lookup
    s_kw = asyncio.run(service.search_albums("Kessoku Band", storefront="jp", limit=5))
    assert len(s_kw["candidates"]) == 1
    assert s_kw["candidates"][0]["collection_id"] == 222333

    s_url = asyncio.run(
        service.search_albums(
            "https://music.apple.com/jp/album/kessoku-band/222333?i=2001",
            storefront="us",
        )
    )
    assert s_url["storefront"] == "jp"
    assert s_url["candidates"][0]["collection_id"] == 222333

    # Apply by order marks release manual=True and persists tracks
    applied = asyncio.run(
        service.apply_album(1003, 222333, storefront="jp", match_mode="order")
    )
    assert applied["meta"]["manual"] is True
    assert applied["meta"]["status"] == "matched"
    assert applied["tracklist"][0]["preview_url"].endswith("/k1.m4a")
    assert applied["tracklist"][1]["preview_url"].endswith("/k2.m4a")

    # Forced backfill must skip manual=True release 1003
    called_terms.clear()
    asyncio.run(service._run_backfill(force=True))
    assert not any("結束バンド" in t for t in called_terms)
    assert store.get_release_preview_meta(1003)["manual"] is True

    # Status lists all releases sorted by priority
    status = service.get_status()
    assert len(status["releases"]) == 3
    rel_map = {r["release_id"]: r for r in status["releases"]}
    assert rel_map[1003]["manual"] is True
    assert rel_map[1003]["matched_tracks"] == 2
    assert status["releases"][0]["status"] == "unmatched"

    # Clear marks release unmatched + manual=True and drops track previews
    cleared = service.clear_release_previews(1003)
    assert cleared["meta"]["status"] == "unmatched"
    assert cleared["meta"]["manual"] is True
    assert cleared["meta"]["matched_tracks"] == 0
    assert cleared["tracklist"][0]["preview_url"] is None


def test_preview_curation_api_routes(tmp_path: Path) -> None:
    store = _seed_store(tmp_path)

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/search" and request.url.params.get("entity") == "album":
            return httpx.Response(
                200,
                json={
                    "results": [
                        {
                            "wrapperType": "collection",
                            "collectionId": 444555,
                            "collectionName": "Rare Vinyl Digital",
                            "artistName": "Obscure Composer",
                            "trackCount": 1,
                        }
                    ]
                },
            )
        if request.url.path == "/lookup" and request.url.params.get("id") == "444555":
            return httpx.Response(
                200,
                json={
                    "results": [
                        {
                            "wrapperType": "collection",
                            "collectionId": 444555,
                            "collectionName": "Rare Vinyl Digital",
                        },
                        {
                            "wrapperType": "track",
                            "kind": "song",
                            "trackId": 888,
                            "trackNumber": 1,
                            "trackName": "Hidden Track Alt",
                            "trackTimeMillis": 180000,
                            "previewUrl": "https://audio-ssl.itunes.apple.com/itunes-assets/r1.m4a",
                        },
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
        sr = client.get("/api/previews/search?q=Rare+Vinyl&storefront=jp&limit=5")
        assert sr.status_code == 200
        assert sr.json()["candidates"][0]["collection_id"] == 444555

        tr = client.get("/api/previews/1002/tracks")
        assert tr.status_code == 200
        assert tr.json()["meta"]["status"] == "unchecked"

        ap = client.post(
            "/api/previews/1002/apply-album",
            json={"itunes_collection_id": 444555, "storefront": "jp", "match_mode": "order"},
        )
        assert ap.status_code == 200
        assert ap.json()["meta"]["manual"] is True
        assert ap.json()["tracklist"][0]["preview_url"].endswith("/r1.m4a")

        cl = client.delete("/api/previews/1002")
        assert cl.status_code == 200
        assert cl.json()["meta"]["status"] == "unmatched"
        assert cl.json()["meta"]["manual"] is True
        assert cl.json()["tracklist"][0]["preview_url"] is None

        assert client.get("/api/previews/999999/tracks").status_code == 404
        assert client.delete("/api/previews/999999").status_code == 404
        assert (
            client.post(
                "/api/previews/999999/apply-album",
                json={"itunes_collection_id": 444555, "storefront": "us", "match_mode": "smart"},
            ).status_code
            == 404
        )
