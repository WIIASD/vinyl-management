from __future__ import annotations

import asyncio
import json
from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.db import VinylStore
from app.main import create_app
from app.services.preview_service import (
    PreviewService,
    _build_storefronts,
    _combine_collection_names,
    _extract_itunes_collection_id,
    _extract_itunes_song_id,
    _has_noise_mismatch,
    _is_album_relevant_to_release,
    _is_extended_preview_url,
    _is_generic_track_title,
    _is_plausible_llm_track_pair,
    _is_single_song_artist_or_album_plausible,
    _match_single_song_candidate_with_item,
    _merge_itunes_and_web_tracks,
    _parse_apple_music_serialized_data,
    _text_similarity,
    _title_forms,
    _variant_penalty,
    _variant_tags,
    attach_previews_to_tracklist,
    infer_external_listen_label,
    is_valid_external_listen_url,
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
    assert _extract_itunes_collection_id(
        "https://music.apple.com/us/album/grand-theft-auto-vi-the-album/6812476961?l=zh-Hans-CN"
    ) == (6812476961, "us")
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


def test_bilingual_dash_split_noise_keywords_and_storefronts() -> None:
    forms = _title_forms("夏ノ雪 - Snow in Summer")
    assert "夏ノ雪" in forms
    assert "snow in summer" in forms

    nested_forms = _title_forms("遺サレタ場所／斜光 - City Ruins - Rays of Light")
    assert "遺サレタ場所/斜光" in nested_forms
    assert "city ruins - rays of light" in nested_forms

    # Pure ASCII hyphen should NOT trigger CJK bilingual split
    ascii_forms = _title_forms("Track One - Part II")
    assert ascii_forms == ["track one - part ii"]

    for noisy in (
        "Snow in Summer (カバー)",
        "City Ruins (Cover Version)",
        "NieR Piano Collection",
        "NieR Piano Collections",
        "Main Theme (Netflix Series)",
    ):
        assert _has_noise_mismatch(noisy, "Snow in Summer")

    # Tracklist Kana puts jp FIRST
    jp_rel = {
        "title": "NieR Vinyl Box",
        "artists": ["Keiichi Okabe"],
        "styles": ["Soundtrack"],
        "tracklist": [{"position": "A1", "title": "イニシエノウタ", "type": "track"}],
    }
    assert _build_storefronts(jp_rel) == ["jp", "us"]

    # Style keyword + CJK tracklist puts jp FIRST
    style_cjk_rel = {
        "title": "OST Box",
        "artists": ["Composer"],
        "styles": ["City Pop"],
        "tracklist": [{"position": "A1", "title": "東京夜曲", "type": "track"}],
    }
    assert _build_storefronts(style_cjk_rel) == ["jp", "us"]

    # Han-only puts tw, hk, us
    han_rel = {
        "title": "夜曲",
        "artists": ["周杰倫"],
        "styles": ["Pop"],
        "tracklist": [{"position": "A1", "title": "夜曲", "type": "track"}],
    }
    assert _build_storefronts(han_rel) == ["tw", "hk", "us"]

    # Default English with anime style puts us, jp
    en_anime = {
        "title": "Western OST",
        "artists": ["Artist"],
        "styles": ["Anime"],
        "tracklist": [{"position": "A1", "title": "Opening", "type": "track"}],
    }
    assert _build_storefronts(en_anime) == ["us", "jp"]

    # Collection name combiner deduplicates and caps length
    assert _combine_collection_names("Album A", "Album B") == "Album A + Album B"
    assert _combine_collection_names("Album A + Album B", "album a") == "Album A + Album B"
    assert len(_combine_collection_names("A" * 200, "B" * 200) or "") == 240


def test_cross_storefront_best_match_and_auto_merge_boxset(tmp_path: Path) -> None:
    store = VinylStore(tmp_path / "vinyl.db")
    store.upsert_release(
        {
            "instance_id": 10,
            "release_id": 2001,
            "folder_id": 1,
            "date_added": "2026-01-01T00:00:00Z",
            "rating": 5,
            "title": "NieR Vinyl Box",
            "artists": ["Keiichi Okabe"],
            "year": 2017,
            "genres": ["Stage & Screen"],
            "styles": ["Soundtrack"],
            "labels": [{"name": "Square Enix", "catno": "SQEX-1"}],
            "formats": [{"name": "Vinyl", "qty": "4", "text": "Black", "descriptions": ["LP"]}],
            "cover_image": None,
            "thumb": None,
            "tracklist": [
                {
                    "position": "A1",
                    "title": "夏ノ雪 - Snow in Summer",
                    "duration": "4:59",
                    "type": "track",
                },
                {
                    "position": "A2",
                    "title": "光ノ風吹ク丘 - Hills of Radiant Winds",
                    "duration": "2:53",
                    "type": "track",
                },
                {
                    "position": "A3",
                    "title": "イニシエノウタ - Song of the Ancients",
                    "duration": "3:05",
                    "type": "track",
                },
                {
                    "position": "C1",
                    "title": "遺サレタ場所 - City Ruins",
                    "duration": "4:12",
                    "type": "track",
                },
                {
                    "position": "C2",
                    "title": "美シキ歌 - A Beautiful Song",
                    "duration": "4:06",
                    "type": "track",
                },
                {
                    "position": "C3",
                    "title": "曖昧ナ希望 - Vague Hope",
                    "duration": "3:36",
                    "type": "track",
                },
            ],
            "videos": [],
        }
    )

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/search" and request.url.params.get("entity") == "album":
            sf = request.url.params.get("country")
            if sf == "us":
                return httpx.Response(
                    200,
                    json={
                        "results": [
                            {
                                "collectionId": 9001,
                                "collectionName": "NieR Vinyl Box",
                                "artistName": "Keiichi Okabe",
                            }
                        ]
                    },
                )
            if sf == "jp":
                return httpx.Response(
                    200,
                    json={
                        "results": [
                            {
                                "collectionId": 9002,
                                "collectionName": "NieR Replicant OST",
                                "artistName": "Keiichi Okabe",
                            },
                            {
                                "collectionId": 9003,
                                "collectionName": "NieR:Automata OST",
                                "artistName": "Keiichi Okabe",
                            },
                        ]
                    },
                )
        if request.url.path == "/lookup":
            cid = request.url.params.get("id")
            if cid == "9001":
                # Higher album-title score on US, but only 1 matching track
                return httpx.Response(
                    200,
                    json={
                        "results": [
                            {
                                "wrapperType": "track",
                                "kind": "song",
                                "trackId": 1,
                                "trackName": "Snow in Summer",
                                "trackTimeMillis": 299000,
                                "previewUrl": "https://audio-ssl.itunes.apple.com/us1.m4a",
                            }
                        ]
                    },
                )
            if cid == "9002":
                return httpx.Response(
                    200,
                    json={
                        "results": [
                            {
                                "wrapperType": "track",
                                "kind": "song",
                                "trackId": 101,
                                "trackName": "Snow in Summer",
                                "trackTimeMillis": 299000,
                                "previewUrl": "https://audio-ssl.itunes.apple.com/jp1.m4a",
                            },
                            {
                                "wrapperType": "track",
                                "kind": "song",
                                "trackId": 102,
                                "trackName": "Hills of Radiant Winds",
                                "trackTimeMillis": 173000,
                                "previewUrl": "https://audio-ssl.itunes.apple.com/jp2.m4a",
                            },
                            {
                                "wrapperType": "track",
                                "kind": "song",
                                "trackId": 103,
                                "trackName": "Song of the Ancients",
                                "trackTimeMillis": 185000,
                                "previewUrl": "https://audio-ssl.itunes.apple.com/jp3.m4a",
                            },
                        ]
                    },
                )
            if cid == "9003":
                return httpx.Response(
                    200,
                    json={
                        "results": [
                            {
                                "wrapperType": "track",
                                "kind": "song",
                                "trackId": 201,
                                "trackName": "City Ruins",
                                "trackTimeMillis": 252000,
                                "previewUrl": "https://audio-ssl.itunes.apple.com/auto1.m4a",
                            },
                            {
                                "wrapperType": "track",
                                "kind": "song",
                                "trackId": 202,
                                "trackName": "A Beautiful Song",
                                "trackTimeMillis": 246000,
                                "previewUrl": "https://audio-ssl.itunes.apple.com/auto2.m4a",
                            },
                            {
                                "wrapperType": "track",
                                "kind": "song",
                                "trackId": 203,
                                "trackName": "Vague Hope",
                                "trackTimeMillis": 216000,
                                "previewUrl": "https://audio-ssl.itunes.apple.com/auto3.m4a",
                            },
                        ]
                    },
                )
        return httpx.Response(200, json={"results": []})

    service = PreviewService(store, transport=httpx.MockTransport(handler), min_interval_seconds=0)
    res = asyncio.run(service.resolve_release(2001))
    assert res["meta"]["status"] == "matched"
    assert res["meta"]["matched_tracks"] == 6
    assert res["meta"]["storefront"] == "jp"
    assert res["meta"]["itunes_collection_name"] == "NieR Replicant OST + NieR:Automata OST"
    urls = [t["preview_url"] for t in res["tracklist"]]
    assert all(u is not None for u in urls)
    assert urls[0].endswith("/jp1.m4a")
    assert urls[3].endswith("/auto1.m4a")


def test_apply_album_merge_smart_and_order_boxset(tmp_path: Path) -> None:
    store = VinylStore(tmp_path / "vinyl.db")
    store.upsert_release(
        {
            "instance_id": 11,
            "release_id": 2002,
            "folder_id": 1,
            "date_added": "2026-01-01T00:00:00Z",
            "rating": 5,
            "title": "NieR Gestalt & Automata Boxset",
            "artists": ["Keiichi Okabe"],
            "year": 2017,
            "genres": ["Stage & Screen"],
            "styles": ["Soundtrack"],
            "labels": [{"name": "Square Enix", "catno": "SQEX-2"}],
            "formats": [{"name": "Vinyl", "qty": "4", "text": "Black", "descriptions": ["LP"]}],
            "cover_image": None,
            "thumb": None,
            "tracklist": [
                {"position": "", "title": "Side A", "duration": "", "type": "heading"},
                {"position": "A1", "title": "Snow in Summer", "duration": "4:59", "type": "track"},
                {"position": "A2", "title": "Shadowlord", "duration": "5:25", "type": "track"},
                {"position": "", "title": "Side C", "duration": "", "type": "heading"},
                {"position": "C1", "title": "City Ruins", "duration": "4:12", "type": "track"},
                {
                    "position": "C2",
                    "title": "Weight of the World",
                    "duration": "5:45",
                    "type": "track",
                },
            ],
            "videos": [],
        }
    )

    def handler(request: httpx.Request) -> httpx.Response:
        cid = request.url.params.get("id")
        if cid == "3001":
            return httpx.Response(
                200,
                json={
                    "results": [
                        {
                            "wrapperType": "collection",
                            "collectionId": 3001,
                            "collectionName": "NieR Replicant OST",
                        },
                        {
                            "wrapperType": "track",
                            "kind": "song",
                            "discNumber": 1,
                            "trackNumber": 1,
                            "trackId": 501,
                            "trackName": "Snow in Summer",
                            "trackTimeMillis": 299000,
                            "previewUrl": "https://audio-ssl.itunes.apple.com/rep1.m4a",
                        },
                        {
                            "wrapperType": "track",
                            "kind": "song",
                            "discNumber": 1,
                            "trackNumber": 2,
                            "trackId": 502,
                            "trackName": "Shadowlord",
                            "trackTimeMillis": 325000,
                            "previewUrl": "https://audio-ssl.itunes.apple.com/rep2.m4a",
                        },
                    ]
                },
            )
        if cid == "3002":
            return httpx.Response(
                200,
                json={
                    "results": [
                        {
                            "wrapperType": "collection",
                            "collectionId": 3002,
                            "collectionName": "NieR:Automata OST",
                        },
                        # Includes an already-used trackId to verify smart merge skips it
                        {
                            "wrapperType": "track",
                            "kind": "song",
                            "discNumber": 1,
                            "trackNumber": 1,
                            "trackId": 501,
                            "trackName": "City Ruins",
                            "trackTimeMillis": 252000,
                            "previewUrl": "https://audio-ssl.itunes.apple.com/dup.m4a",
                        },
                        {
                            "wrapperType": "track",
                            "kind": "song",
                            "discNumber": 1,
                            "trackNumber": 2,
                            "trackId": 601,
                            "trackName": "City Ruins (Alt)",
                            "trackTimeMillis": 252000,
                            "previewUrl": "https://audio-ssl.itunes.apple.com/aut1.m4a",
                        },
                        {
                            "wrapperType": "track",
                            "kind": "song",
                            "discNumber": 1,
                            "trackNumber": 3,
                            "trackId": 602,
                            "trackName": "Weight of the World",
                            "trackTimeMillis": 345000,
                            "previewUrl": "https://audio-ssl.itunes.apple.com/aut2.m4a",
                        },
                    ]
                },
            )
        if cid == "3003":
            return httpx.Response(
                200,
                json={
                    "results": [
                        {
                            "wrapperType": "collection",
                            "collectionId": 3003,
                            "collectionName": "NieR Automata JP",
                        },
                        {
                            "wrapperType": "track",
                            "kind": "song",
                            "discNumber": 1,
                            "trackNumber": 1,
                            "trackId": 701,
                            "trackName": "遺サレタ場所",
                            "trackTimeMillis": 252000,
                            "previewUrl": "https://audio-ssl.itunes.apple.com/ord1.m4a",
                        },
                        {
                            "wrapperType": "track",
                            "kind": "song",
                            "discNumber": 1,
                            "trackNumber": 2,
                            "trackId": 702,
                            "trackName": "壊レタ世界ノ歌",
                            "trackTimeMillis": 345000,
                            "previewUrl": "https://audio-ssl.itunes.apple.com/ord2.m4a",
                        },
                    ]
                },
            )
        return httpx.Response(200, json={"results": []})

    service = PreviewService(store, transport=httpx.MockTransport(handler), min_interval_seconds=0)

    # First apply album 1 (replaces Sides A)
    first = asyncio.run(
        service.apply_album(2002, 3001, storefront="jp", match_mode="smart", merge=False)
    )
    assert first["meta"]["status"] == "partial"
    assert first["meta"]["matched_tracks"] == 2
    assert first["tracklist"][1]["preview_url"].endswith("/rep1.m4a")
    assert first["tracklist"][2]["preview_url"].endswith("/rep2.m4a")
    assert first["tracklist"][4]["preview_url"] is None

    # Merge album 2 in smart mode: keeps A1/A2, skips already-used trackId 501, fills C1/C2
    merged_smart = asyncio.run(
        service.apply_album(2002, 3002, storefront="jp", match_mode="smart", merge=True)
    )
    assert merged_smart["meta"]["status"] == "matched"
    assert merged_smart["meta"]["manual"] is True
    assert merged_smart["meta"]["matched_tracks"] == 4
    assert (
        merged_smart["meta"]["itunes_collection_name"]
        == "NieR Replicant OST + NieR:Automata OST"
    )
    assert merged_smart["tracklist"][1]["preview_url"].endswith("/rep1.m4a")
    assert merged_smart["tracklist"][2]["preview_url"].endswith("/rep2.m4a")
    assert merged_smart["tracklist"][4]["preview_url"].endswith("/aut1.m4a")
    assert merged_smart["tracklist"][5]["preview_url"].endswith("/aut2.m4a")

    # Now clear just C1/C2 and merge album 3 in ORDER mode -> preserves A1/A2, fills C1/C2
    service.clear_track_preview(2002, 4)
    service.clear_track_preview(2002, 5)
    merged_order = asyncio.run(
        service.apply_album(2002, 3003, storefront="jp", match_mode="order", merge=True)
    )
    assert merged_order["meta"]["status"] == "matched"
    assert merged_order["meta"]["matched_tracks"] == 4
    assert merged_order["tracklist"][1]["preview_url"].endswith("/rep1.m4a")
    assert merged_order["tracklist"][2]["preview_url"].endswith("/rep2.m4a")
    assert merged_order["tracklist"][4]["preview_url"].endswith("/ord1.m4a")
    assert merged_order["tracklist"][5]["preview_url"].endswith("/ord2.m4a")

    # Re-merging album 1 name does not duplicate "NieR Replicant OST"
    remerged = asyncio.run(
        service.apply_album(2002, 3001, storefront="jp", match_mode="smart", merge=True)
    )
    assert remerged["meta"]["itunes_collection_name"].count("NieR Replicant OST") == 1


def test_song_search_and_per_track_set_clear_api_routes(tmp_path: Path) -> None:
    store = _seed_store(tmp_path)
    store.upsert_release(
        {
            "instance_id": 4,
            "release_id": 1004,
            "folder_id": 1,
            "date_added": "2026-01-04T00:00:00Z",
            "rating": 0,
            "title": "Three Track EP",
            "artists": ["Linked Horizon"],
            "year": 2013,
            "genres": ["Rock"],
            "styles": ["Anime"],
            "labels": [{"name": "Pony Canyon", "catno": "PCXG-2"}],
            "formats": [{"name": "Vinyl", "qty": "1", "text": "Black", "descriptions": ["EP"]}],
            "cover_image": None,
            "thumb": None,
            "tracklist": [
                {"position": "", "title": "Side A", "duration": "", "type": "heading"},
                {"position": "A1", "title": "Track One", "duration": "3:00", "type": "track"},
                {"position": "A2", "title": "Track Two", "duration": "3:00", "type": "track"},
                {"position": "B1", "title": "Track Three", "duration": "3:00", "type": "track"},
            ],
            "videos": [],
        }
    )

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/search" and request.url.params.get("entity") == "song":
            return httpx.Response(
                200,
                json={
                    "results": [
                        {
                            "trackId": 910,
                            "trackName": "Guren no Yumiya",
                            "artistName": "Linked Horizon",
                            "collectionName": "Single",
                            "trackTimeMillis": 315000,
                            "artworkUrl100": "https://is1-ssl.mzstatic.com/art/ok.jpg",
                            "previewUrl": "https://audio-ssl.itunes.apple.com/song1.m4a",
                        },
                        # Duplicate trackId
                        {
                            "trackId": 910,
                            "trackName": "Guren no Yumiya Dup",
                            "artistName": "Linked Horizon",
                            "previewUrl": "https://audio-ssl.itunes.apple.com/song1.m4a",
                        },
                        # Invalid previewUrl filtered out
                        {
                            "trackId": 911,
                            "trackName": "Evil Song",
                            "artistName": "Bad Host",
                            "previewUrl": "https://evil.example/bad.m4a",
                        },
                        # Non-HTTPS artwork dropped to None
                        {
                            "trackId": 912,
                            "trackName": "Guren Live",
                            "artistName": "Linked Horizon",
                            "artworkUrl100": "http://insecure.example/art.jpg",
                            "previewUrl": "https://audio-ssl.itunes.apple.com/song2.m4a",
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
        sr = client.get("/api/previews/search-songs?q=Guren&storefront=jp&limit=5")
        assert sr.status_code == 200
        cands = sr.json()["candidates"]
        assert [c["track_id"] for c in cands] == [910, 912]
        assert cands[0]["artwork_url"] == "https://is1-ssl.mzstatic.com/art/ok.jpg"
        assert cands[1]["artwork_url"] is None

        # Assign valid Apple preview to track index 1 (index 0 is heading; 1/3 -> partial)
        put_ok = client.put(
            "/api/previews/1004/tracks/1",
            json={
                "preview_url": "https://audio-ssl.itunes.apple.com/manual1.m4a",
                "itunes_track_id": 910,
                "matched_title": "Track One",
            },
        )
        assert put_ok.status_code == 200
        assert put_ok.json()["meta"]["manual"] is True
        assert put_ok.json()["meta"]["matched_tracks"] == 1
        assert put_ok.json()["meta"]["status"] == "partial"
        assert put_ok.json()["tracklist"][1]["preview_url"].endswith("/manual1.m4a")

        # Reject invalid URL with 400
        put_bad_url = client.put(
            "/api/previews/1004/tracks/2",
            json={"preview_url": "https://evil.example/bad.m4a"},
        )
        assert put_bad_url.status_code == 400

        # Reject heading index with 400
        put_heading = client.put(
            "/api/previews/1004/tracks/0",
            json={"preview_url": "https://audio-ssl.itunes.apple.com/manual1.m4a"},
        )
        assert put_heading.status_code == 400

        # 404 on unknown release
        assert (
            client.put(
                "/api/previews/999999/tracks/1",
                json={"preview_url": "https://audio-ssl.itunes.apple.com/manual1.m4a"},
            ).status_code
            == 404
        )
        assert client.delete("/api/previews/999999/tracks/1").status_code == 404

        # Clear single track preview
        del_ok = client.delete("/api/previews/1004/tracks/1")
        assert del_ok.status_code == 200
        assert del_ok.json()["meta"]["manual"] is True
        assert del_ok.json()["meta"]["matched_tracks"] == 0
        assert del_ok.json()["meta"]["status"] == "unmatched"
        assert del_ok.json()["tracklist"][1]["preview_url"] is None


def test_backfill_targets_missing_and_partial_and_reports_immediate_progress(
    tmp_path: Path,
) -> None:
    store = VinylStore(tmp_path / "vinyl.db")
    for idx, (rid, title) in enumerate(
        [
            (3001, "Unchecked Album"),
            (3002, "Unmatched Album"),
            (3003, "Partial Album"),
            (3004, "Matched Album"),
            (3005, "Manual Unmatched Album"),
        ],
        start=1,
    ):
        store.upsert_release(
            {
                "instance_id": idx,
                "release_id": rid,
                "folder_id": 1,
                "date_added": f"2026-01-0{idx}T00:00:00Z",
                "rating": 0,
                "title": title,
                "artists": ["Artist"],
                "year": 2024,
                "genres": ["Rock"],
                "styles": ["Indie"],
                "labels": [{"name": "Label", "catno": f"L-{idx}"}],
                "formats": [{"name": "Vinyl", "qty": "1", "text": "Black", "descriptions": ["LP"]}],
                "cover_image": None,
                "thumb": None,
                "tracklist": [
                    {"position": "A1", "title": f"Track {idx}", "duration": "3:00", "type": "track"}
                ],
                "videos": [],
            }
        )
    # Duplicate instance of 3001 to verify release_id deduplication
    store.upsert_release(
        {
            "instance_id": 99,
            "release_id": 3001,
            "folder_id": 1,
            "date_added": "2026-01-09T00:00:00Z",
            "rating": 0,
            "title": "Unchecked Album",
            "artists": ["Artist"],
            "year": 2024,
            "genres": ["Rock"],
            "styles": ["Indie"],
            "labels": [{"name": "Label", "catno": "L-1"}],
            "formats": [{"name": "Vinyl", "qty": "1", "text": "Black", "descriptions": ["LP"]}],
            "cover_image": None,
            "thumb": None,
            "tracklist": [
                {"position": "A1", "title": "Track 1", "duration": "3:00", "type": "track"}
            ],
            "videos": [],
        }
    )

    def _meta(rid: int, status: str, *, manual: bool = False, matched: int = 0) -> dict:
        return {
            "release_id": rid,
            "status": status,
            "provider": "itunes",
            "itunes_collection_id": None,
            "itunes_collection_name": None,
            "storefront": "us",
            "matched_tracks": matched,
            "total_tracks": 1,
            "manual": manual,
            "checked_at": "2026-01-10T00:00:00Z",
        }

    store.replace_release_track_previews(3002, _meta(3002, "unmatched"), [])
    store.replace_release_track_previews(3003, _meta(3003, "partial", matched=1), [])
    store.replace_release_track_previews(3004, _meta(3004, "matched", matched=1), [])
    store.replace_release_track_previews(3005, _meta(3005, "unmatched", manual=True), [])

    queried_terms: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        term = request.url.params.get("term") or ""
        queried_terms.append(term)
        return httpx.Response(200, json={"results": []})

    service = PreviewService(store, transport=httpx.MockTransport(handler), min_interval_seconds=0)

    # force=False targets non-manual unchecked, unmatched, and partial; skips matched and manual
    target_ids = [int(r["release_id"]) for r in service._collect_backfill_targets(force=False)]
    assert sorted(target_ids) == [3001, 3002, 3003]

    # force=True includes matched non-manual release while still protecting manual=True
    force_ids = [int(r["release_id"]) for r in service._collect_backfill_targets(force=True)]
    assert sorted(force_ids) == [3001, 3002, 3003, 3004]

    async def _run_unit_start() -> dict:
        started = service.start_backfill(force=False)
        assert started["progress"]["running"] is True
        assert started["progress"]["total"] == 3
        assert started["progress"]["processed"] == 0
        task = service._backfill_task
        assert task is not None
        await task
        return started

    asyncio.run(_run_unit_start())
    assert service.progress.running is False
    assert service.progress.processed == 3
    assert service.progress.total == 3
    assert not any("Matched Album" in t for t in queried_terms)
    assert not any("Manual Unmatched Album" in t for t in queried_terms)
    assert any("Unchecked Album" in t for t in queried_terms)
    assert any("Unmatched Album" in t for t in queried_terms)
    assert any("Partial Album" in t for t in queried_terms)

    # API route returns HTTP 202 with running=True and exact total immediately
    assert store.get_release_preview_meta(3001)["status"] == "unmatched"
    store.replace_release_track_previews(3002, _meta(3002, "unmatched"), [])
    store.replace_release_track_previews(3003, _meta(3003, "partial", matched=1), [])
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
        resp = client.post("/api/previews/backfill?force=false")
        assert resp.status_code == 202
        body = resp.json()
        assert body["progress"]["running"] is True
        assert body["progress"]["total"] == 3

    # When all non-manual releases are matched, return running=False and total=0
    for rid in (3001, 3002, 3003, 3004):
        store.replace_release_track_previews(rid, _meta(rid, "matched", matched=1), [])
    app_done = create_app(settings=settings, store=store)
    app_done.state.preview_service = PreviewService(
        store,
        transport=httpx.MockTransport(handler),
        min_interval_seconds=0.0,
    )
    with TestClient(app_done) as client:
        resp_done = client.post("/api/previews/backfill?force=false")
        assert resp_done.status_code == 202
        done_body = resp_done.json()
        assert done_body["progress"]["running"] is False
        assert done_body["progress"]["total"] == 0


class _FakeLLMClient:
    def __init__(self, handler, *, configured: bool = True, model: str = "fake-model") -> None:
        self._handler = handler
        self.api_key = "fake-key" if configured else None
        self.default_model = model
        self.calls: list[dict] = []

    @property
    def is_configured(self) -> bool:
        return bool(self.api_key)

    async def chat_json(self, messages, *, max_tokens=1200, temperature=0.0, **_kwargs):
        user_payload = json.loads(messages[-1]["content"])
        self.calls.append(
            {
                "max_tokens": max_tokens,
                "temperature": temperature,
                "system": messages[0]["content"],
                "user": user_payload,
            }
        )
        return self._handler(messages[0]["content"], user_payload)


def test_ai_anchor_pipeline_multi_album_expansion_and_cross_script(tmp_path: Path) -> None:
    store = VinylStore(tmp_path / "vinyl.db")
    store.upsert_release(
        {
            "instance_id": 21,
            "release_id": 4001,
            "folder_id": 1,
            "date_added": "2026-01-01T00:00:00Z",
            "rating": 5,
            "title": "Obscure Collector Boxset Vol 1-2",
            "artists": ["Various Artists"],
            "year": 2020,
            "genres": ["Stage & Screen"],
            "styles": ["Soundtrack"],
            "labels": [{"name": "Box Press", "catno": "BP-01"}],
            "formats": [{"name": "Vinyl", "qty": "2", "text": "Black", "descriptions": ["LP"]}],
            "cover_image": None,
            "thumb": None,
            "tracklist": [
                {"position": "", "title": "Disc 1", "duration": "", "type": "heading"},
                {
                    "position": "A1",
                    "title": "Crystal Harbor",
                    "duration": "3:20",
                    "type": "track",
                },
                {
                    "position": "A2",
                    "title": "Crimson Echoes",
                    "duration": "4:00",
                    "type": "track",
                },
                {"position": "", "title": "Disc 2", "duration": "", "type": "heading"},
                {
                    "position": "C1",
                    "title": "夏ノ雪",
                    "duration": "4:59",
                    "type": "track",
                },
                {
                    "position": "C2",
                    "title": "光ノ風吹ク丘",
                    "duration": "2:53",
                    "type": "track",
                },
            ],
            "videos": [],
        }
    )

    lookup_counts: dict[str, int] = {}
    song_search_terms: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/search" and request.url.params.get("entity") == "song":
            term = request.url.params.get("term") or ""
            song_search_terms.append(term)
            if "Crystal Harbor" in term:
                return httpx.Response(
                    200,
                    json={
                        "results": [
                            {
                                "trackId": 101,
                                "collectionId": 8001,
                                "collectionName": "Obscure Collector Vol 1",
                                "trackName": "Crystal Harbor",
                                "artistName": "Various Artists",
                                "trackTimeMillis": 200000,
                                "previewUrl": "https://audio-ssl.itunes.apple.com/a1.m4a",
                            }
                        ]
                    },
                )
            if "Snow in Summer" in term or "夏ノ雪" in term:
                return httpx.Response(
                    200,
                    json={
                        "results": [
                            {
                                "trackId": 201,
                                "collectionId": 8002,
                                "collectionName": "Obscure Collector Vol 2",
                                "trackName": "Snow in Summer",
                                "artistName": "Keiichi Okabe",
                                "trackTimeMillis": 299000,
                                "previewUrl": "https://audio-ssl.itunes.apple.com/b1.m4a",
                            }
                        ]
                    },
                )
            return httpx.Response(200, json={"results": []})
        if request.url.path == "/lookup":
            cid = str(request.url.params.get("id") or "")
            lookup_counts[cid] = lookup_counts.get(cid, 0) + 1
            if cid == "8001":
                return httpx.Response(
                    200,
                    json={
                        "results": [
                            {
                                "wrapperType": "collection",
                                "collectionId": 8001,
                                "collectionName": "Obscure Collector Vol 1",
                            },
                            {
                                "wrapperType": "track",
                                "kind": "song",
                                "trackId": 101,
                                "trackNumber": 1,
                                "trackName": "Crystal Harbor",
                                "trackTimeMillis": 200000,
                                "previewUrl": "https://audio-ssl.itunes.apple.com/a1.m4a",
                            },
                            {
                                "wrapperType": "track",
                                "kind": "song",
                                "trackId": 102,
                                "trackNumber": 2,
                                "trackName": "Crimson Echoes",
                                "trackTimeMillis": 240000,
                                "previewUrl": "https://audio-ssl.itunes.apple.com/a2.m4a",
                            },
                        ]
                    },
                )
            if cid == "8002":
                return httpx.Response(
                    200,
                    json={
                        "results": [
                            {
                                "wrapperType": "collection",
                                "collectionId": 8002,
                                "collectionName": "Obscure Collector Vol 2",
                            },
                            {
                                "wrapperType": "track",
                                "kind": "song",
                                "trackId": 201,
                                "trackNumber": 1,
                                "trackName": "Snow in Summer",
                                "trackTimeMillis": 299000,
                                "previewUrl": "https://audio-ssl.itunes.apple.com/b1.m4a",
                            },
                            {
                                "wrapperType": "track",
                                "kind": "song",
                                "trackId": 202,
                                "trackNumber": 2,
                                "trackName": "Hills of Radiant Winds",
                                "trackTimeMillis": 173000,
                                "previewUrl": "https://audio-ssl.itunes.apple.com/b2.m4a",
                            },
                        ]
                    },
                )
        return httpx.Response(200, json={"results": []})

    def llm_handler(system_prompt: str, user_payload: dict):
        if "seed_albums" in system_prompt:
            return (
                {
                    "seed_albums": [],
                    "anchor_order": [1, 2, 4, 5],
                    "track_queries": [
                        {
                            "i": 1,
                            "query": "Crystal Harbor",
                            "alt_query": None,
                            "storefront": "us",
                        },
                        {
                            "i": 4,
                            "query": "Snow in Summer",
                            "alt_query": "夏ノ雪",
                            "storefront": "jp",
                        },
                    ],
                },
                {"cost_usd": 0.0004},
            )
        if "Select the real original recording" in system_prompt:
            return {"track_id": 201}, {"cost_usd": 0.0002}
        if "Align Discogs vinyl tracks" in system_prompt:
            return (
                {
                    "matches": [
                        {"i": 4, "tid": 201, "mt": "translation", "c": "high"},
                        {"i": 5, "tid": 202, "mt": "translation", "c": "high"},
                        # Hallucinated track id must be ignored
                        {"i": 5, "tid": 999999, "mt": "translation", "c": "high"},
                    ]
                },
                {"cost_usd": 0.0006},
            )
        return {}, {"cost_usd": 0.0}

    fake_llm = _FakeLLMClient(llm_handler)
    service = PreviewService(
        store,
        llm_client=fake_llm,  # type: ignore[arg-type]
        transport=httpx.MockTransport(handler),
        min_interval_seconds=0.0,
    )

    async def _run() -> dict:
        started = service.start_ai_assist(4001, merge=True, max_itunes_calls=20)
        assert started["running"] is True
        assert started["phase"] == "planning"
        assert started["total_tracks"] == 4
        assert service._ai_assist_task is not None
        await service._ai_assist_task
        return service.get_ai_assist_status()

    final = asyncio.run(_run())
    assert final["running"] is False
    assert final["phase"] == "done"
    assert final["matched_now"] == 4
    assert final["total_tracks"] == 4
    assert final["cost_usd"] == 0.0012
    assert final["discovered_albums"] == [
        "Obscure Collector Vol 1",
        "Obscure Collector Vol 2",
    ]
    assert len(final["logs"]) >= 4
    # Track 2 (Crimson Echoes) was swept by Vol 1 expansion and must NOT be searched separately
    assert not any("Crimson Echoes" in term for term in song_search_terms)
    assert lookup_counts == {"8001": 1, "8002": 1}

    # Zero silent DB writes during _run_ai_assist — all results live in proposed_matches
    assert store.get_release_preview_meta(4001) is None
    assert store.get_release_track_previews(4001) == {}

    proposed = final["proposed_matches"]
    assert [p["track_index"] for p in proposed] == [1, 2, 4, 5]
    by_idx = {p["track_index"]: p for p in proposed}
    assert by_idx[1]["source_album_name"] == "Obscure Collector Vol 1"
    assert by_idx[1]["match_source"] == "deterministic"
    assert by_idx[4]["source_album_name"] == "Obscure Collector Vol 2"
    assert by_idx[4]["match_source"] == "ai"
    assert by_idx[5]["source_album_name"] == "Obscure Collector Vol 2"
    assert by_idx[5]["match_source"] == "ai"
    assert by_idx[5]["match_score"] == 0.92

    # Apply only tracks from Vol 1 (indices 1, 2) -> Vol 2 name must NOT be combined
    applied = service.apply_ai_assist_proposal(4001, [1, 2], merge=True)
    assert applied["meta"]["manual"] is True
    assert applied["meta"]["matched_tracks"] == 2
    assert applied["meta"]["itunes_collection_name"] == "Obscure Collector Vol 1"
    assert service.get_ai_assist_status()["proposed_matches"] == []
    assert service.get_ai_assist_status()["phase"] == "idle"

    previews = store.get_release_track_previews(4001)
    assert sorted(previews.keys()) == [1, 2]
    assert previews[1]["preview_url"].endswith("/a1.m4a")
    assert previews[2]["preview_url"].endswith("/a2.m4a")


def test_apply_album_ai_mode_rejects_hallucinated_ids_and_unconfigured_503(tmp_path: Path) -> None:
    store = VinylStore(tmp_path / "vinyl.db")
    store.upsert_release(
        {
            "instance_id": 22,
            "release_id": 4002,
            "folder_id": 1,
            "date_added": "2026-01-01T00:00:00Z",
            "rating": 5,
            "title": "Cross Script OST",
            "artists": ["Composer JP"],
            "year": 2021,
            "genres": ["Stage & Screen"],
            "styles": ["Anime"],
            "labels": [{"name": "Label", "catno": "L-2"}],
            "formats": [{"name": "Vinyl", "qty": "1", "text": "Black", "descriptions": ["LP"]}],
            "cover_image": None,
            "thumb": None,
            "tracklist": [
                {"position": "A1", "title": "夜明け", "duration": "3:10", "type": "track"},
                {"position": "A2", "title": "風", "duration": "3:12", "type": "track"},
            ],
            "videos": [],
        }
    )

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/lookup" and request.url.params.get("id") == "9100":
            return httpx.Response(
                200,
                json={
                    "results": [
                        {
                            "wrapperType": "collection",
                            "collectionId": 9100,
                            "collectionName": "Cross Script Digital",
                        },
                        {
                            "wrapperType": "track",
                            "kind": "song",
                            "trackId": 510,
                            "trackNumber": 1,
                            "trackName": "Dawn",
                            "trackTimeMillis": 250000,
                            "previewUrl": "https://audio-ssl.itunes.apple.com/dawn.m4a",
                        },
                        {
                            "wrapperType": "track",
                            "kind": "song",
                            "trackId": 511,
                            "trackNumber": 2,
                            "trackName": "Wind",
                            "trackTimeMillis": 255000,
                            "previewUrl": "https://audio-ssl.itunes.apple.com/wind.m4a",
                        },
                    ]
                },
            )
        return httpx.Response(200, json={"results": []})

    def llm_handler(_system_prompt: str, _user_payload: dict):
        return (
            {
                "matches": [
                    {"i": 0, "tid": 510, "mt": "translation", "c": "high"},
                    {"i": 1, "tid": 888888, "mt": "translation", "c": "high"},
                ]
            },
            {"cost_usd": 0.0003},
        )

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
        llm_client=_FakeLLMClient(llm_handler),  # type: ignore[arg-type]
        transport=httpx.MockTransport(handler),
        min_interval_seconds=0.0,
    )

    with TestClient(app) as client:
        st = client.get("/api/previews/status")
        assert st.status_code == 200
        assert st.json()["llm_configured"] is True
        assert st.json()["llm_model"] == "fake-model"

        resp = client.post(
            "/api/previews/4002/apply-album",
            json={"itunes_collection_id": 9100, "storefront": "jp", "match_mode": "ai"},
        )
        assert resp.status_code == 200
        body = resp.json()
        assert body["meta"]["matched_tracks"] == 1
        assert body["tracklist"][0]["preview_url"].endswith("/dawn.m4a")
        assert body["tracklist"][1]["preview_url"] is None

    app_unconf = create_app(settings=settings, store=store)
    app_unconf.state.preview_service = PreviewService(
        store,
        llm_client=_FakeLLMClient(llm_handler, configured=False),  # type: ignore[arg-type]
        transport=httpx.MockTransport(handler),
        min_interval_seconds=0.0,
    )
    with TestClient(app_unconf) as client:
        resp_503 = client.post(
            "/api/previews/4002/apply-album",
            json={"itunes_collection_id": 9100, "storefront": "jp", "match_mode": "ai"},
        )
        assert resp_503.status_code == 503


def test_ai_assist_routes_compilation_fallback_conflict_and_cancel(tmp_path: Path) -> None:
    store = _seed_store(tmp_path)
    hold_requests = False

    async def handler(request: httpx.Request) -> httpx.Response:
        if hold_requests:
            await asyncio.sleep(5.0)
        if request.url.path == "/search" and request.url.params.get("entity") == "song":
            return httpx.Response(
                200,
                json={
                    "results": [
                        {
                            "trackId": 777,
                            "collectionId": 9900,
                            "collectionName": "Single Comp",
                            "trackName": "Hidden Track",
                            "artistName": "Obscure Composer",
                            "trackTimeMillis": 180000,
                            "previewUrl": "https://audio-ssl.itunes.apple.com/hidden.m4a",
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
    service = PreviewService(
        store,
        transport=httpx.MockTransport(handler),
        min_interval_seconds=0.0,
    )
    app.state.preview_service = service

    # Single-track compilation fallback skips album lookup when len(remaining) == 1
    # and does NOT write to SQLite until explicitly applied
    async def _run_single() -> dict:
        service.start_ai_assist(1002, merge=True, max_itunes_calls=10)
        assert service._ai_assist_task is not None
        await service._ai_assist_task
        return service.get_ai_assist_status()

    single_status = asyncio.run(_run_single())
    assert single_status["phase"] == "done"
    assert single_status["matched_now"] == 1
    assert single_status["itunes_calls"] == 1
    assert store.get_release_track_previews(1002) == {}
    assert len(single_status["proposed_matches"]) == 1
    assert single_status["proposed_matches"][0]["source_album_name"] == "Single Comp"
    assert single_status["proposed_matches"][0]["source_artist_name"] == "Obscure Composer"

    # Discard clears draft proposal and leaves SQLite untouched
    discarded = service.discard_ai_assist_proposal()
    assert discarded["phase"] == "idle"
    assert discarded["proposed_matches"] == []
    assert store.get_release_track_previews(1002) == {}

    hold_requests = True
    with TestClient(app) as client:
        assert client.post("/api/previews/999999/ai-assist", json={}).status_code == 404
        assert (
            client.post(
                "/api/previews/1002/ai-assist/apply",
                json={"track_indices": [0], "merge": True},
            ).status_code
            == 400
        )

        started = client.post("/api/previews/1001/ai-assist", json={"merge": True})
        assert started.status_code == 202
        assert started.json()["running"] is True

        conflict = client.post("/api/previews/1002/ai-assist", json={"merge": True})
        assert conflict.status_code == 409

        st = client.get("/api/previews/ai-assist/status")
        assert st.status_code == 200
        assert st.json()["release_id"] == 1001
        assert st.json()["running"] is True

        cancelled = client.post("/api/previews/ai-assist/cancel")
        assert cancelled.status_code == 200
        assert cancelled.json()["phase"] == "cancelled"

        discard_resp = client.post("/api/previews/ai-assist/discard")
        assert discard_resp.status_code == 200
        assert discard_resp.json()["phase"] == "idle"
        assert discard_resp.json()["proposed_matches"] == []

    # Re-run single track non-held and apply via API route
    hold_requests = False
    with TestClient(app) as client:
        done = asyncio.run(_run_single())
        assert len(done["proposed_matches"]) == 1
        apply_wrong = client.post(
            "/api/previews/1001/ai-assist/apply",
            json={"track_indices": [0], "merge": True},
        )
        assert apply_wrong.status_code == 400
        apply_ok = client.post(
            "/api/previews/1002/ai-assist/apply",
            json={"track_indices": [0], "merge": True},
        )
        assert apply_ok.status_code == 200
        assert apply_ok.json()["tracklist"][0]["preview_url"].endswith("/hidden.m4a")
        assert store.get_release_track_previews(1002)[0]["preview_url"].endswith("/hidden.m4a")
        assert service.get_ai_assist_status()["proposed_matches"] == []


def test_text_similarity_rejects_suffix_rhymes_and_keeps_typos() -> None:
    rejected_pairs = [
        ("Pinking", "Shining"),
        ("More Action!", "Vacation!"),
        ("Burning Desires", "Counting Stars"),
        ("That's It", "The Night's Coming"),
    ]
    for a, b in rejected_pairs:
        sim = _text_similarity(_title_forms(a), _title_forms(b))
        assert sim <= 0.45, f"Expected {a!r} vs {b!r} <= 0.45, got {sim}"

    # Verify match_tracks_to_itunes cannot push capped pairs over 0.55 even with duration/order
    rel = {
        "title": "Test OST",
        "artists": ["Composer"],
        "tracklist": [
            {"position": "A1", "title": a, "duration": "3:00", "type": "track"}
            for a, _ in rejected_pairs
        ],
    }
    itunes = [
        {
            "trackId": 100 + i,
            "trackName": b,
            "trackTimeMillis": 180000,
            "previewUrl": f"https://audio-ssl.itunes.apple.com/r{i}.m4a",
        }
        for i, (_, b) in enumerate(rejected_pairs)
    ]
    assert match_tracks_to_itunes(rel, itunes, threshold=0.55) == []

    # Genuine typo variant stays strongly matched
    typo_sim = _text_similarity(
        _title_forms("The Raising Fight Spirit"),
        _title_forms("The Rising Fighting Spirit"),
    )
    assert typo_sim >= 0.85


def test_bilingual_generic_track_title_detection() -> None:
    assert _is_generic_track_title("Prologue = プロローグ")
    assert _is_generic_track_title("Foreboding = 緊張")
    assert _is_generic_track_title("Game Over - ゲームオーバー")
    assert _is_generic_track_title("End Credits = スタッフロール")
    assert not _is_generic_track_title("Will Of Fire")
    assert not _is_generic_track_title("Snow in Summer")


def test_album_relevance_gate_and_skip_unrelated_expansion(tmp_path: Path) -> None:
    rel_nier = {
        "title": "NieR: Automata Original Soundtrack",
        "artists": ["Various Artists"],
    }
    assert not _is_album_relevant_to_release(
        rel_nier,
        {
            "collectionName": "Resident Evil Requiem Original Soundtrack",
            "artistName": "Capcom Sound Team",
        },
        [],
    )
    assert not _is_album_relevant_to_release(
        rel_nier,
        {
            "collectionName": "To Die For Love (Original Soundtrack)",
            "artistName": "Other Artist",
        },
        [],
    )
    assert not _is_album_relevant_to_release(
        rel_nier,
        {"collectionName": "VGM Covers, Vol. 6", "artistName": "Cover Band"},
        [],
    )
    assert not _is_album_relevant_to_release(
        rel_nier,
        {
            "collectionName": "Breath of the Wild: Piano Sessions",
            "artistName": "Pianist",
        },
        [],
    )

    rel_naruto = {"title": "Will Of Fire", "artists": ["Various Artists"]}
    assert _is_album_relevant_to_release(
        rel_naruto,
        {
            "collectionName": "NARUTO -ナルト- オリジナルサウンドトラック",
            "artistName": "Toshio Masuda",
        },
        ["NARUTO Original Soundtrack"],
    )

    # End-to-end: _run_ai_assist skips expanding unrelated album and logs the skip
    store = VinylStore(tmp_path / "vinyl.db")
    store.upsert_release(
        {
            "instance_id": 30,
            "release_id": 5001,
            "folder_id": 1,
            "date_added": "2026-01-01T00:00:00Z",
            "rating": 0,
            "title": "NieR: Automata Original Soundtrack",
            "artists": ["Various Artists"],
            "year": 2017,
            "genres": ["Stage & Screen"],
            "styles": ["Soundtrack"],
            "labels": [{"name": "Square Enix", "catno": "SQEX-9"}],
            "formats": [{"name": "Vinyl", "qty": "2", "text": "Black", "descriptions": ["LP"]}],
            "cover_image": None,
            "thumb": None,
            "tracklist": [
                {
                    "position": "A1",
                    "title": "Foreboding = 緊張",
                    "duration": "2:00",
                    "type": "track",
                },
                {"position": "A2", "title": "City Ruins", "duration": "4:12", "type": "track"},
            ],
            "videos": [],
        }
    )
    lookup_called = False

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal lookup_called
        if request.url.path == "/lookup":
            lookup_called = True
            return httpx.Response(200, json={"results": []})
        if request.url.path == "/search" and request.url.params.get("entity") == "song":
            term = request.url.params.get("term") or ""
            if "Foreboding" in term:
                return httpx.Response(
                    200,
                    json={
                        "results": [
                            {
                                "trackId": 301,
                                "collectionId": 9991,
                                "collectionName": "Resident Evil Requiem Original Soundtrack",
                                "trackName": "Foreboding",
                                "artistName": "Capcom Sound Team",
                                "trackTimeMillis": 120000,
                                "previewUrl": "https://audio-ssl.itunes.apple.com/re1.m4a",
                            }
                        ]
                    },
                )
        return httpx.Response(200, json={"results": []})

    def llm_handler(system_prompt: str, _user_payload: dict):
        if "seed_albums" in system_prompt:
            return (
                {"seed_albums": [], "anchor_order": [0, 1], "track_queries": []},
                {"cost_usd": 0.0001},
            )
        if "Select the real original recording" in system_prompt:
            return {"track_id": 301}, {"cost_usd": 0.0001}
        return {"matches": []}, {"cost_usd": 0.0}

    service = PreviewService(
        store,
        llm_client=_FakeLLMClient(llm_handler),  # type: ignore[arg-type]
        transport=httpx.MockTransport(handler),
        min_interval_seconds=0.0,
    )

    async def _run() -> dict:
        service.start_ai_assist(5001, merge=True, max_itunes_calls=10)
        assert service._ai_assist_task is not None
        await service._ai_assist_task
        return service.get_ai_assist_status()

    status = asyncio.run(_run())
    assert lookup_called is False
    assert status["matched_now"] == 0
    assert any(
        "Rejected implausible AI anchor" in line for line in status["logs"]
    )


def test_plausible_llm_track_pair_and_alignment_guardrails(tmp_path: Path) -> None:
    # Same-script hallucinations must be rejected
    rejected = [
        ("Snow In Summer", "Significance", 299000, 299000, "translation"),
        ("Sexy Magic", "Wake Up", 210000, 210000, "translation"),
        ("Cats On Mars", "Farewell Blues", 165000, 165000, "translation"),
        ("Theme Of Gebel", "Found You", 200000, 200000, "translation"),
        ("Unicorn", "SINANJU", 300000, 300000, "title_variant"),
        # Duration gap > 90s without exempt keyword
        ("夢灯籠", "Dream Lantern", 130000, 250000, "translation"),
        # Invalid match type
        ("夢灯籠", "Dream Lantern", 130000, 130000, "mood_match"),
        # Noise mismatch
        ("夢灯籠", "Dream Lantern (Karaoke Version)", 130000, 130000, "translation"),
    ]
    for d_t, c_t, d_d, c_d, mt in rejected:
        assert not _is_plausible_llm_track_pair(d_t, c_t, d_d, c_d, mt), (
            f"Expected rejection for {(d_t, c_t, mt)}"
        )

    # Genuine cross-script translations and code/typo variants pass
    accepted = [
        ("夢灯籠", "Dream Lantern", 130000, 132000, "translation"),
        ("60% Daily", "60%的日常", 180000, 180000, "translation"),
        ("看见", "I See", 200000, 202000, "translation"),
        ("Uxo-→rx0", "5thMob. :UXO-→RX 0", 240000, 240000, "title_variant"),
        ("魂のルフラン2010Version", "魂のルフラン", 300000, 300000, "title_variant"),
        # Duration gap exempt when TV size / short appears
        ("夢灯籠 (TV Size)", "Dream Lantern (Full)", 90000, 210000, "translation"),
    ]
    for d_t, c_t, d_d, c_d, mt in accepted:
        assert _is_plausible_llm_track_pair(d_t, c_t, d_d, c_d, mt), (
            f"Expected acceptance for {(d_t, c_t, mt)}"
        )

    # End-to-end _llm_align_album_tracks rejects hallucinated c="high" and all c="medium"
    store = VinylStore(tmp_path / "vinyl.db")
    rel = {
        "release_id": 6001,
        "title": "Mixed OST",
        "artists": ["Composer"],
        "tracklist": [
            {"position": "A1", "title": "Snow In Summer", "duration": "4:59", "type": "track"},
            {"position": "A2", "title": "夢灯籠", "duration": "2:10", "type": "track"},
            {"position": "A3", "title": "看见", "duration": "3:20", "type": "track"},
            {"position": "A4", "title": "Cats On Mars", "duration": "2:45", "type": "track"},
        ],
    }
    itunes_tracks = [
        {
            "trackId": 1,
            "trackNumber": 1,
            "trackName": "Significance",
            "trackTimeMillis": 299000,
            "previewUrl": "https://audio-ssl.itunes.apple.com/1.m4a",
        },
        {
            "trackId": 2,
            "trackNumber": 2,
            "trackName": "Dream Lantern",
            "trackTimeMillis": 130000,
            "previewUrl": "https://audio-ssl.itunes.apple.com/2.m4a",
        },
        {
            "trackId": 3,
            "trackNumber": 3,
            "trackName": "I See",
            "trackTimeMillis": 200000,
            "previewUrl": "https://audio-ssl.itunes.apple.com/3.m4a",
        },
        {
            "trackId": 4,
            "trackNumber": 4,
            "trackName": "Farewell Blues",
            "trackTimeMillis": 165000,
            "previewUrl": "https://audio-ssl.itunes.apple.com/4.m4a",
        },
    ]

    def llm_handler(_system_prompt: str, _user_payload: dict):
        return (
            {
                "matches": [
                    {"i": 0, "tid": 1, "mt": "translation", "c": "high"},
                    {"i": 1, "tid": 2, "mt": "translation", "c": "high"},
                    {"i": 2, "tid": 3, "mt": "translation", "c": "medium"},
                    {"i": 3, "tid": 4, "mt": "translation", "c": "high"},
                ]
            },
            {"cost_usd": 0.0002},
        )

    service = PreviewService(
        store,
        llm_client=_FakeLLMClient(llm_handler),  # type: ignore[arg-type]
        min_interval_seconds=0.0,
    )
    remaining = [(i, tr) for i, tr in enumerate(rel["tracklist"])]
    aligned = asyncio.run(service._llm_align_album_tracks(rel, remaining, itunes_tracks))
    assert [m["track_index"] for m in aligned] == [1]
    assert aligned[0]["matched_title"] == "Dream Lantern"
    assert aligned[0]["match_score"] == 0.92


def test_match_meta_private_only_and_excluded_from_showcase(tmp_path: Path) -> None:
    store = _seed_store(tmp_path)
    covers_dir = tmp_path / "covers"
    covers_dir.mkdir()

    previews = {
        1: {
            "preview_url": "https://audio-ssl.itunes.apple.com/itunes-assets/dl.m4a",
            "matched_title": "Dream Lantern",
            "match_score": 0.92,
        }
    }
    tracklist = [
        {"position": "", "title": "Side A", "duration": "", "type": "heading"},
        {"position": "A1", "title": "夢灯籠", "duration": "2:10", "type": "track"},
    ]

    public_attached = attach_previews_to_tracklist(tracklist, previews)
    assert "matched_title" not in public_attached[1]
    assert "match_score" not in public_attached[1]

    private_attached = attach_previews_to_tracklist(
        tracklist, previews, include_match_meta=True
    )
    assert private_attached[1]["matched_title"] == "Dream Lantern"
    assert private_attached[1]["match_score"] == 0.92
    assert private_attached[0]["matched_title"] is None
    assert private_attached[0]["match_score"] is None

    # Persist on release 1001 and verify get_release_tracks includes metadata while showcase omits
    store.replace_release_track_previews(
        1001,
        {
            "release_id": 1001,
            "status": "partial",
            "provider": "itunes",
            "itunes_collection_id": 555,
            "itunes_collection_name": "Attack on Titan OST",
            "storefront": "jp",
            "matched_tracks": 1,
            "total_tracks": 2,
            "manual": True,
            "checked_at": "2026-12-23T00:00:00Z",
        },
        [
            {
                "track_index": 1,
                "position": "A1",
                "track_title": "at'aek ON taitn",
                "preview_url": "https://audio-ssl.itunes.apple.com/itunes-assets/a1.m4a",
                "itunes_track_id": 901,
                "matched_title": "Dream Lantern",
                "match_score": 0.92,
            }
        ],
    )
    service = PreviewService(store, min_interval_seconds=0.0)
    res = service.get_release_tracks(1001)
    assert res["tracklist"][1]["matched_title"] == "Dream Lantern"
    assert res["tracklist"][1]["match_score"] == 0.92

    payload, _ = build_showcase_payload(store, covers_dir=covers_dir, title="Archive")
    item_1001 = next(i for i in payload["items"] if i["release_id"] == 1001)
    assert item_1001["tracklist"][1]["preview_url"].endswith("/a1.m4a")
    assert "matched_title" not in item_1001["tracklist"][1]
    assert "match_score" not in item_1001["tracklist"][1]


def test_segment_prefix_matching_and_expanded_noise_keywords() -> None:
    rel = {
        "title": "Expedition OST",
        "artists": ["Composer"],
        "tracklist": [
            {"position": "A1", "title": "Lampmaster", "duration": "3:30", "type": "track"},
            {
                "position": "A2",
                "title": "Boss - Locomotress Agnes",
                "duration": "3:30",
                "type": "track",
            },
            {
                "position": "A3",
                "title": "Cinematic - Set Sail",
                "duration": "2:30",
                "type": "track",
            },
            {"position": "A4", "title": "Theme", "duration": "2:00", "type": "track"},
            {"position": "B1", "title": "Rain", "duration": "2:00", "type": "track"},
        ],
    }
    itunes = [
        {
            "trackId": 1,
            "trackName": "Stone Wave Cliffs - Lampmaster",
            "trackTimeMillis": 210000,
            "previewUrl": "https://audio-ssl.itunes.apple.com/s1.m4a",
        },
        {
            "trackId": 2,
            "trackName": "Locomotress Agnes",
            "trackTimeMillis": 210000,
            "previewUrl": "https://audio-ssl.itunes.apple.com/s2.m4a",
        },
        {
            "trackId": 3,
            "trackName": "Set Sail",
            "trackTimeMillis": 150000,
            "previewUrl": "https://audio-ssl.itunes.apple.com/s3.m4a",
        },
        {
            "trackId": 4,
            "trackName": "Random - Theme",
            "trackTimeMillis": 180000,
            "previewUrl": "https://audio-ssl.itunes.apple.com/s4.m4a",
        },
        {
            "trackId": 5,
            "trackName": "Cold - Rain",
            "trackTimeMillis": 180000,
            "previewUrl": "https://audio-ssl.itunes.apple.com/s5.m4a",
        },
    ]
    matched = match_tracks_to_itunes(rel, itunes)
    by_idx = {m["track_index"]: m for m in matched}
    assert sorted(by_idx.keys()) == [0, 1, 2]
    assert by_idx[0]["match_score"] >= 0.86
    assert by_idx[1]["match_score"] >= 0.86
    assert by_idx[2]["match_score"] >= 0.86

    for noisy in (
        "Main Theme (オルゴール)",
        "Boss Battle (Metal Version)",
        "Opening (Rock Version)",
        "Menu Theme (Classic Mode)",
        "Main Theme (Remix)",
        "Finale (Live Recording)",
        "Overture (Film Concert)",
    ):
        assert _has_noise_mismatch(noisy, "Main Theme"), f"Expected noise mismatch for {noisy!r}"


def test_slim_planner_caps_anchors_and_queries(tmp_path: Path) -> None:
    store = VinylStore(tmp_path / "vinyl.db")
    remaining = [
        (i, {"position": f"A{i+1}", "title": f"Track {i}", "duration": "3:00", "type": "track"})
        for i in range(40)
    ]
    rel = {"release_id": 7001, "title": "Huge Boxset", "artists": ["Composer"]}

    def llm_handler(_system_prompt: str, _user_payload: dict):
        return (
            {
                "seed_albums": [
                    {"query": f"Seed {i}", "storefront": "jp"} for i in range(6)
                ],
                "anchor_order": list(range(25)),
                "track_queries": [
                    {"i": i, "query": f"Q {i}", "alt_query": None, "storefront": "jp"}
                    for i in range(30)
                ],
            },
            {"cost_usd": 0.0001},
        )

    fake = _FakeLLMClient(llm_handler)
    service = PreviewService(store, llm_client=fake, min_interval_seconds=0.0)  # type: ignore[arg-type]
    seeds, anchors, queries = asyncio.run(service._llm_plan_release(rel, remaining))
    assert len(seeds) == 3
    assert len(anchors) == 10
    assert len(queries) == 12
    assert "max 12" in fake.calls[0]["system"]
    assert "up to 10" in fake.calls[0]["system"]


def test_unavailable_status_and_external_listen_links(tmp_path: Path) -> None:
    store = _seed_store(tmp_path)
    covers_dir = tmp_path / "covers"
    covers_dir.mkdir()

    # Validate URL allowlist and label inference
    assert is_valid_external_listen_url("https://open.spotify.com/album/abc123")
    assert infer_external_listen_label("https://open.spotify.com/album/abc123") == "Spotify"
    assert is_valid_external_listen_url("https://music.youtube.com/playlist?list=PL123")
    assert (
        infer_external_listen_label("https://music.youtube.com/playlist?list=PL123")
        == "YouTube Music"
    )
    assert is_valid_external_listen_url("https://youtu.be/dQw4w9WgXcQ")
    assert infer_external_listen_label("https://youtu.be/dQw4w9WgXcQ") == "YouTube"
    assert is_valid_external_listen_url("https://myartist.bandcamp.com/album/demo")
    assert infer_external_listen_label("https://myartist.bandcamp.com/album/demo") == "Bandcamp"
    assert is_valid_external_listen_url("https://music.apple.com/us/album/foo/123456")
    assert infer_external_listen_label("https://soundcloud.com/artist/set") == "SoundCloud"

    for bad_url in (
        "http://open.spotify.com/album/abc",
        "javascript:alert(1)",
        "https://evil.example/listen",
        "https://bandcamp.com.evil.example/album/x",
        "https://.bandcamp.com/album/x",
        "https://open.spotify.com@evil.example/album/x",
    ):
        assert not is_valid_external_listen_url(bad_url), f"Should reject {bad_url!r}"

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/lookup" and request.url.params.get("id") == "555":
            return httpx.Response(
                200,
                json={
                    "results": [
                        {
                            "wrapperType": "collection",
                            "collectionId": 555,
                            "collectionName": "Digital Album",
                        },
                        {
                            "wrapperType": "track",
                            "kind": "song",
                            "trackId": 901,
                            "trackNumber": 1,
                            "trackName": "Hidden Track",
                            "trackTimeMillis": 180000,
                            "previewUrl": "https://audio-ssl.itunes.apple.com/itunes-assets/h1.m4a",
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
    service = PreviewService(
        store,
        transport=httpx.MockTransport(handler),
        min_interval_seconds=0.0,
    )
    app.state.preview_service = service

    with TestClient(app) as client:
        # Reject invalid URLs with 400
        assert (
            client.put(
                "/api/previews/1002/external-link",
                json={"url": "http://open.spotify.com/album/x"},
            ).status_code
            == 400
        )
        assert (
            client.put(
                "/api/previews/1002/external-link",
                json={"url": "javascript:alert(1)"},
            ).status_code
            == 400
        )
        assert (
            client.put(
                "/api/previews/1002/external-link",
                json={"url": "https://evil.example/track"},
            ).status_code
            == 400
        )

        # Set valid Spotify link on unchecked release 1002
        link_resp = client.put(
            "/api/previews/1002/external-link",
            json={"url": "https://open.spotify.com/album/abc123"},
        )
        assert link_resp.status_code == 200
        assert link_resp.json()["meta"]["external_listen_url"] == (
            "https://open.spotify.com/album/abc123"
        )
        assert link_resp.json()["meta"]["external_listen_label"] == "Spotify"

        # Apply album & clear previews MUST preserve external_listen_url / label
        applied = client.post(
            "/api/previews/1002/apply-album",
            json={"itunes_collection_id": 555, "storefront": "us", "match_mode": "smart"},
        )
        assert applied.status_code == 200
        assert applied.json()["meta"]["external_listen_label"] == "Spotify"
        assert applied.json()["tracklist"][0]["preview_url"].endswith("/h1.m4a")

        # Mark unavailable -> preserves existing tracks & external link, excludes from unmatched
        unavail = client.post("/api/previews/1002/unavailable", json={"unavailable": True})
        assert unavail.status_code == 200
        assert unavail.json()["meta"]["status"] == "unavailable"
        assert unavail.json()["meta"]["external_listen_label"] == "Spotify"
        assert unavail.json()["tracklist"][0]["preview_url"].endswith("/h1.m4a")

        st = client.get("/api/previews/status").json()
        assert st["unavailable_releases"] == 1
        assert all(u["release_id"] != 1002 for u in st["unmatched"])
        assert all(
            int(r["release_id"]) != 1002
            for r in service._collect_backfill_targets(force=False)
        )
        assert all(
            int(r["release_id"]) != 1002
            for r in service._collect_backfill_targets(force=True)
        )
        rel_1002 = next(r for r in st["releases"] if r["release_id"] == 1002)
        assert rel_1002["external_listen_label"] == "Spotify"
        assert st["releases"][-1]["release_id"] == 1002  # ranked after matched

        # Clear previews preserves external link
        cleared = client.delete("/api/previews/1002")
        assert cleared.status_code == 200
        assert cleared.json()["meta"]["external_listen_url"] == (
            "https://open.spotify.com/album/abc123"
        )

        # Restore from unavailable recalculates status from track counts
        service.set_unavailable(1002, True)
        restored = client.post("/api/previews/1002/unavailable", json={"unavailable": False})
        assert restored.status_code == 200
        assert restored.json()["meta"]["status"] == "unmatched"
        assert restored.json()["meta"]["external_listen_label"] == "Spotify"

        # Collection detail includes external link
        detail = client.get("/api/collection/1002")
        assert detail.status_code == 200
        assert detail.json()["external_listen_url"] == "https://open.spotify.com/album/abc123"
        assert detail.json()["external_listen_label"] == "Spotify"

        # Showcase export includes validated external link and zero match_score/matched_title
        payload, _ = build_showcase_payload(store, covers_dir=covers_dir, title="Archive")
        item_1002 = next(i for i in payload["items"] if i["release_id"] == 1002)
        assert item_1002["external_listen_url"] == "https://open.spotify.com/album/abc123"
        assert item_1002["external_listen_label"] == "Spotify"

        # Clear external link
        clear_link = client.put("/api/previews/1002/external-link", json={"url": ""})
        assert clear_link.status_code == 200
        assert clear_link.json()["meta"]["external_listen_url"] is None
        assert clear_link.json()["meta"]["external_listen_label"] is None


def test_unavailable_release_blocks_resolve_and_ai_assist(tmp_path: Path) -> None:
    store = _seed_store(tmp_path)
    calls: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        if request.url.path == "/search" and request.url.params.get("entity") == "song":
            return httpx.Response(
                200,
                json={
                    "results": [
                        {
                            "trackId": 888,
                            "trackName": "Hidden Track",
                            "artistName": "Obscure Composer",
                            "collectionId": 444,
                            "collectionName": "Restored Comp",
                            "trackTimeMillis": 180000,
                            "previewUrl": "https://audio-ssl.itunes.apple.com/itunes-assets/restored.m4a",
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
    service = PreviewService(
        store,
        transport=httpx.MockTransport(handler),
        min_interval_seconds=0.0,
    )
    app.state.preview_service = service

    service.set_unavailable(1002, unavailable=True)

    with pytest.raises(ValueError, match="Not on Apple Music"):
        asyncio.run(service.resolve_release(1002))

    with pytest.raises(ValueError, match="Not on Apple Music"):
        service.start_ai_assist(1002)

    assert calls == []
    assert store.get_release_preview_meta(1002)["status"] == "unavailable"
    assert store.get_release_track_previews(1002) == {}

    with TestClient(app) as client:
        resolve_resp = client.post("/api/previews/1002/resolve")
        assert resolve_resp.status_code == 409
        assert "Not on Apple Music" in resolve_resp.json()["detail"]

        ai_resp = client.post("/api/previews/1002/ai-assist", json={})
        assert ai_resp.status_code == 409
        assert "Not on Apple Music" in ai_resp.json()["detail"]

    assert calls == []
    assert store.get_release_preview_meta(1002)["status"] == "unavailable"
    assert store.get_release_track_previews(1002) == {}

    # Restoring allows both resolve_release and start_ai_assist to run again
    service.set_unavailable(1002, unavailable=False)

    resolved = asyncio.run(service.resolve_release(1002))
    assert resolved["meta"]["status"] == "matched"
    assert resolved["meta"]["matched_tracks"] == 1
    assert len(calls) > 0

    async def _run_ai_after_restore() -> dict:
        service.start_ai_assist(1002, merge=False, max_itunes_calls=10)
        assert service._ai_assist_task is not None
        await service._ai_assist_task
        return service.get_ai_assist_status()

    ai_status = asyncio.run(_run_ai_after_restore())
    assert ai_status["phase"] == "done"
    assert ai_status["last_error"] is None


def test_matched_artist_persistence_privacy_manual_put_and_backfill(tmp_path: Path) -> None:
    import sqlite3

    # Verify idempotent ALTER TABLE migration for legacy DBs missing matched_artist
    legacy_db = tmp_path / "legacy.db"
    conn = sqlite3.connect(str(legacy_db))
    conn.execute(
        """
        CREATE TABLE track_previews (
            release_id INTEGER NOT NULL,
            track_index INTEGER NOT NULL,
            position TEXT NOT NULL DEFAULT '',
            track_title TEXT NOT NULL,
            preview_url TEXT NOT NULL,
            itunes_track_id INTEGER,
            matched_title TEXT,
            match_score REAL NOT NULL DEFAULT 0.0,
            updated_at TEXT NOT NULL,
            PRIMARY KEY (release_id, track_index)
        )
        """
    )
    conn.execute(
        """
        INSERT INTO track_previews (
            release_id, track_index, position, track_title, preview_url,
            itunes_track_id, matched_title, match_score, updated_at
        ) VALUES (1001, 1, 'A1', 'Track', 'https://audio-ssl.itunes.apple.com/a1.m4a',
                  901, 'Track', 0.9, '2026-12-01T00:00:00Z')
        """
    )
    conn.commit()
    conn.close()

    migrated = VinylStore(legacy_db)
    assert migrated.get_release_track_previews(1001)[1]["matched_artist"] is None
    assert migrated.update_missing_matched_artists([("Artist A", 1001, 1)]) == 1
    assert migrated.get_release_track_previews(1001)[1]["matched_artist"] == "Artist A"
    # Existing matched_artist must NOT be overwritten
    assert migrated.update_missing_matched_artists([("Wrong Artist", 1001, 1)]) == 0
    assert migrated.get_release_track_previews(1001)[1]["matched_artist"] == "Artist A"

    store = _seed_store(tmp_path)
    covers_dir = tmp_path / "covers"
    covers_dir.mkdir()

    # attach_previews_to_tracklist privacy check
    sample_tl = [
        {"position": "", "title": "Side A", "duration": "", "type": "heading"},
        {"position": "A1", "title": "Track A", "duration": "3:00", "type": "track"},
    ]
    sample_pv = {
        1: {
            "preview_url": "https://audio-ssl.itunes.apple.com/itunes-assets/a1.m4a",
            "matched_title": "Track A",
            "matched_artist": "Hiroyuki Sawano",
            "match_score": 0.95,
        }
    }
    pub = attach_previews_to_tracklist(sample_tl, sample_pv)
    assert "matched_artist" not in pub[1]
    assert "matched_title" not in pub[1]
    priv = attach_previews_to_tracklist(sample_tl, sample_pv, include_match_meta=True)
    assert priv[1]["matched_artist"] == "Hiroyuki Sawano"
    assert priv[0]["matched_artist"] is None

    # Seed pre-existing rows missing matched_artist across jp, us fallback, and NULL track id
    store.replace_release_track_previews(
        1001,
        {
            "release_id": 1001,
            "status": "matched",
            "provider": "itunes",
            "itunes_collection_id": 555,
            "itunes_collection_name": "Attack on Titan OST",
            "storefront": "jp",
            "matched_tracks": 2,
            "total_tracks": 2,
            "manual": True,
            "checked_at": "2026-12-23T00:00:00Z",
        },
        [
            {
                "track_index": 1,
                "position": "A1",
                "track_title": "at'aek ON taitn",
                "preview_url": "https://audio-ssl.itunes.apple.com/itunes-assets/a1.m4a",
                "itunes_track_id": 901,
                "matched_title": "at'aek ON taitn",
                "matched_artist": None,
                "match_score": 0.95,
            },
            {
                "track_index": 2,
                "position": "A2",
                "track_title": "Guren no Yumiya",
                "preview_url": "https://audio-ssl.itunes.apple.com/itunes-assets/a2.m4a",
                "itunes_track_id": 902,
                "matched_title": "Guren no Yumiya",
                "matched_artist": None,
                "match_score": 0.95,
            },
        ],
    )
    store.replace_release_track_previews(
        1002,
        {
            "release_id": 1002,
            "status": "matched",
            "provider": "itunes",
            "itunes_collection_id": None,
            "itunes_collection_name": None,
            "storefront": "us",
            "matched_tracks": 1,
            "total_tracks": 1,
            "manual": False,
            "checked_at": "2026-12-23T00:00:00Z",
        },
        [
            {
                "track_index": 0,
                "position": "A1",
                "track_title": "Hidden Track",
                "preview_url": "https://audio-ssl.itunes.apple.com/itunes-assets/h1.m4a",
                "itunes_track_id": None,
                "matched_title": "Hidden Track",
                "matched_artist": None,
                "match_score": 0.85,
            }
        ],
    )

    lookup_calls: list[tuple[str, str]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/lookup":
            ids = request.url.params.get("id") or ""
            sf = request.url.params.get("country") or ""
            lookup_calls.append((sf, ids))
            results = []
            id_list = [x for x in ids.split(",") if x]
            if sf == "jp" and "901" in id_list:
                results.append({"trackId": 901, "artistName": "澤野弘之"})
            if sf == "us" and "902" in id_list:
                results.append({"trackId": 902, "artistName": "Linked Horizon"})
            return httpx.Response(200, json={"results": results})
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
    service = PreviewService(
        store,
        transport=httpx.MockTransport(handler),
        min_interval_seconds=0.0,
    )
    app.state.preview_service = service

    with TestClient(app) as client:
        bf = client.post("/api/previews/backfill-artists")
        assert bf.status_code == 200
        assert bf.json() == {
            "missing": 3,
            "checked": 2,
            "updated": 2,
            "skipped": 1,
            "unresolved": 0,
            "requests": 2,
        }
        assert ("jp", "901,902") in lookup_calls
        assert ("us", "902") in lookup_calls

        # Status/manual/preview_url untouched by backfill
        meta_1001 = store.get_release_preview_meta(1001)
        assert meta_1001["status"] == "matched"
        assert meta_1001["manual"] is True
        pv_1001 = store.get_release_track_previews(1001)
        assert pv_1001[1]["matched_artist"] == "澤野弘之"
        assert pv_1001[1]["preview_url"].endswith("/a1.m4a")
        assert pv_1001[2]["matched_artist"] == "Linked Horizon"

        # Private previews API returns matched_artist
        priv_tracks = client.get("/api/previews/1001/tracks").json()["tracklist"]
        assert priv_tracks[1]["matched_artist"] == "澤野弘之"
        assert priv_tracks[2]["matched_artist"] == "Linked Horizon"

        # Public collection detail exposes None (never populated) and showcase omits key
        detail = client.get("/api/collection/1001").json()
        assert detail["tracklist"][1]["matched_artist"] is None
        assert detail["tracklist"][1]["matched_title"] is None
        payload, _ = build_showcase_payload(store, covers_dir=covers_dir, title="Archive")
        item_1001 = next(i for i in payload["items"] if i["release_id"] == 1001)
        assert "matched_artist" not in item_1001["tracklist"][1]
        assert "matched_artist" not in json.dumps(payload)

        # Manual PUT /tracks/{idx} persists matched_artist
        put_resp = client.put(
            "/api/previews/1002/tracks/0",
            json={
                "preview_url": "https://audio-ssl.itunes.apple.com/itunes-assets/manual.m4a",
                "itunes_track_id": 777,
                "matched_title": "Hidden Track",
                "matched_artist": "Obscure Composer",
            },
        )
        assert put_resp.status_code == 200
        assert put_resp.json()["tracklist"][0]["matched_artist"] == "Obscure Composer"
        assert store.get_release_track_previews(1002)[0]["matched_artist"] == "Obscure Composer"


def test_single_song_identity_gate_deterministic_and_ai(tmp_path: Path) -> None:
    rel_zzz = {
        "release_id": 38688525,
        "title": "Zenless Zone Zero Original Soundtrack: Hyper Commission",
        "artists": ["Sān-Z", "HOYO-MiX"],
    }
    homonym_cand = {
        "trackId": 282960980,
        "trackName": "Underground",
        "artistName": "Men At Work",
        "collectionId": 282960900,
        "collectionName": "Business As Usual",
        "trackTimeMillis": 210000,
        "previewUrl": "https://audio-ssl.itunes.apple.com/itunes-assets/maw.m4a",
    }
    same_artist_cand = {
        "trackId": 1813571540,
        "trackName": "My Curse, My Fate",
        "artistName": "Sān-Z, HOYO-MiX & David Briand",
        "collectionId": 1813571194,
        "collectionName": "My Curse, My Fate - Single",
        "trackTimeMillis": 210000,
        "previewUrl": "https://audio-ssl.itunes.apple.com/itunes-assets/zzz.m4a",
    }
    same_album_cand = {
        "trackId": 199999,
        "trackName": "Underground Beats",
        "artistName": "Guest Vocalist",
        "collectionId": 1787713985,
        "collectionName": "Zenless Zone Zero Original Soundtrack",
        "trackTimeMillis": 210000,
        "previewUrl": "https://audio-ssl.itunes.apple.com/itunes-assets/zzz2.m4a",
    }
    assert not _is_single_song_artist_or_album_plausible(rel_zzz, homonym_cand)
    assert _is_single_song_artist_or_album_plausible(rel_zzz, same_artist_cand)
    assert _is_single_song_artist_or_album_plausible(rel_zzz, same_album_cand)

    rel_va = {
        "release_id": 9000,
        "title": "Bloodstained: Ritual of the Night",
        "artists": ["Various Artists"],
    }
    assert not _is_single_song_artist_or_album_plausible(rel_va, homonym_cand)
    assert _is_single_song_artist_or_album_plausible(
        rel_va,
        {
            "trackName": "Theme of Bloodstained",
            "artistName": "Michiru Yamane",
            "collectionName": "Bloodstained: Ritual of the Night OST",
        },
    )

    # Deterministic matcher rejects exact-title + exact-duration homonym from unrelated artist/album
    tr_homonym = {"position": "E7", "title": "Underground", "duration": "3:30", "type": "track"}
    assert _match_single_song_candidate_with_item(rel_zzz, 0, tr_homonym, [homonym_cand]) is None

    # Same-artist and same-soundtrack-album pass and populate matched_artist
    tr_ok = {"position": "C5", "title": "My Curse, My Fate", "duration": "3:30", "type": "track"}
    hit = _match_single_song_candidate_with_item(rel_zzz, 1, tr_ok, [same_artist_cand])
    assert hit is not None
    assert hit[1]["matched_artist"] == "Sān-Z, HOYO-MiX & David Briand"

    tr_album = {"position": "E7", "title": "Underground Beats", "duration": "3:30", "type": "track"}
    hit_album = _match_single_song_candidate_with_item(rel_zzz, 2, tr_album, [same_album_cand])
    assert hit_album is not None
    assert hit_album[1]["matched_artist"] == "Guest Vocalist"

    # AI _llm_pick_anchor_song enforces prompt + Python hard gate
    store = VinylStore(tmp_path / "gate.db")
    store.upsert_release(
        {
            "instance_id": 40,
            "release_id": 7002,
            "folder_id": 1,
            "date_added": "2026-01-01T00:00:00Z",
            "rating": 0,
            "title": "Zenless Zone Zero Original Soundtrack: Hyper Commission",
            "artists": ["Sān-Z", "HOYO-MiX"],
            "year": 2026,
            "genres": ["Electronic"],
            "styles": ["Soundtrack"],
            "labels": [{"name": "HOYO-MiX", "catno": "HM-1"}],
            "formats": [{"name": "Vinyl", "qty": "1", "text": "Black", "descriptions": ["LP"]}],
            "cover_image": None,
            "thumb": None,
            "tracklist": [
                {"position": "E7", "title": "Underground", "duration": "3:30", "type": "track"},
            ],
            "videos": [],
        }
    )

    def llm_pick_homonym(_system: str, _user: dict):
        return {"track_id": 282960980}, {"cost_usd": 0.0001}

    fake_llm = _FakeLLMClient(llm_pick_homonym)

    def search_handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/search" and request.url.params.get("entity") == "song":
            return httpx.Response(200, json={"results": [homonym_cand]})
        return httpx.Response(200, json={"results": []})

    service = PreviewService(
        store,
        llm_client=fake_llm,  # type: ignore[arg-type]
        transport=httpx.MockTransport(search_handler),
        min_interval_seconds=0.0,
    )
    picked = asyncio.run(service._llm_pick_anchor_song(rel_zzz, tr_homonym, [homonym_cand]))
    assert picked is None
    assert "matching artist/composer OR a matching soundtrack/album" in fake_llm.calls[0]["system"]

    # End-to-end single-track _run_ai_assist rejects homonym in standalone single path
    async def _run_ai() -> dict:
        service.start_ai_assist(7002, merge=True, max_itunes_calls=10)
        assert service._ai_assist_task is not None
        await service._ai_assist_task
        return service.get_ai_assist_status()

    ai_done = asyncio.run(_run_ai())
    assert ai_done["matched_now"] == 0
    assert ai_done["proposed_matches"] == []
    assert any("Rejected implausible AI anchor" in line for line in ai_done["logs"])

    # Fuzzy-matched concrete artist on an unrelated album still skips album lookup cleanly
    store.upsert_release(
        {
            "instance_id": 41,
            "release_id": 7003,
            "folder_id": 1,
            "date_added": "2026-01-01T00:00:00Z",
            "rating": 0,
            "title": "NieR: Automata Original Soundtrack",
            "artists": ["Hiroyuki Sawano"],
            "year": 2017,
            "genres": ["Stage & Screen"],
            "styles": ["Soundtrack"],
            "labels": [{"name": "Square Enix", "catno": "SQEX-10"}],
            "formats": [{"name": "Vinyl", "qty": "2", "text": "Black", "descriptions": ["LP"]}],
            "cover_image": None,
            "thumb": None,
            "tracklist": [
                {"position": "A1", "title": "Foreboding", "duration": "2:00", "type": "track"},
                {"position": "A2", "title": "City Ruins", "duration": "4:12", "type": "track"},
            ],
            "videos": [],
        }
    )
    lookup_hit = False

    def handler_skip(request: httpx.Request) -> httpx.Response:
        nonlocal lookup_hit
        if request.url.path == "/lookup":
            lookup_hit = True
            return httpx.Response(200, json={"results": []})
        if request.url.path == "/search" and request.url.params.get("entity") == "song":
            if "Foreboding" in (request.url.params.get("term") or ""):
                return httpx.Response(
                    200,
                    json={
                        "results": [
                            {
                                "trackId": 505,
                                "collectionId": 9995,
                                "collectionName": "Resident Evil Requiem Original Soundtrack",
                                "trackName": "Foreboding",
                                "artistName": "Hiroy Sawa",
                                "trackTimeMillis": 120000,
                                "previewUrl": "https://audio-ssl.itunes.apple.com/re.m4a",
                            }
                        ]
                    },
                )
        return httpx.Response(200, json={"results": []})

    def llm_pick_sawano(_system: str, _user: dict):
        return {"track_id": 505}, {"cost_usd": 0.0001}

    service_skip = PreviewService(
        store,
        llm_client=_FakeLLMClient(llm_pick_sawano),  # type: ignore[arg-type]
        transport=httpx.MockTransport(handler_skip),
        min_interval_seconds=0.0,
    )

    async def _run_skip() -> dict:
        service_skip.start_ai_assist(7003, merge=True, max_itunes_calls=10)
        assert service_skip._ai_assist_task is not None
        await service_skip._ai_assist_task
        return service_skip.get_ai_assist_status()

    skip_done = asyncio.run(_run_skip())
    assert lookup_hit is False
    assert any(
        "Skipped unrelated album 'Resident Evil Requiem Original Soundtrack'" in line
        for line in skip_done["logs"]
    )


def test_search_albums_and_find_best_previews_surface_compilation_via_songs(
    tmp_path: Path,
) -> None:
    store = VinylStore(tmp_path / "comp.db")
    store.upsert_release(
        {
            "instance_id": 50,
            "release_id": 8001,
            "folder_id": 1,
            "date_added": "2026-01-01T00:00:00Z",
            "rating": 0,
            "title": "Grand Theft Auto VI: The Album",
            "artists": ["Various Artists"],
            "year": 2026,
            "genres": ["Stage & Screen"],
            "styles": ["Soundtrack"],
            "labels": [{"name": "Rockstar", "catno": "RS-6"}],
            "formats": [{"name": "Vinyl", "qty": "2", "text": "Black", "descriptions": ["LP"]}],
            "cover_image": None,
            "thumb": None,
            "tracklist": [
                {"position": "A1", "title": "Neon Vice", "duration": "3:10", "type": "track"},
                {"position": "A2", "title": "Palm Drive", "duration": "3:20", "type": "track"},
            ],
            "videos": [],
        }
    )

    seen_limits: dict[str, int] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/search":
            entity = request.url.params.get("entity") or ""
            limit = int(request.url.params.get("limit") or 0)
            seen_limits[entity] = limit
            if entity == "album":
                return httpx.Response(
                    200,
                    json={
                        "results": [
                            {
                                "wrapperType": "collection",
                                "collectionId": 111001,
                                "collectionName": "Grand Theft Auto VI: The Album - Single",
                                "artistName": "One Artist",
                                "trackCount": 1,
                            }
                        ]
                    },
                )
            if entity == "song":
                return httpx.Response(
                    200,
                    json={
                        "results": [
                            {
                                "wrapperType": "track",
                                "kind": "song",
                                "trackId": 1001,
                                "collectionId": 6812476961,
                                "collectionName": "Grand Theft Auto VI: The Album",
                                "artistName": "Artist One",
                                "trackName": "Neon Vice",
                                "trackCount": 18,
                                "artworkUrl100": "https://is1-ssl.mzstatic.com/gta/100x100.jpg",
                            },
                            {
                                "wrapperType": "track",
                                "kind": "song",
                                "trackId": 1002,
                                "collectionId": 6812476961,
                                "collectionName": "Grand Theft Auto VI: The Album",
                                "artistName": "Artist Two",
                                "trackName": "Palm Drive",
                                "trackCount": 18,
                            },
                        ]
                    },
                )
        if request.url.path == "/lookup" and request.url.params.get("id") == "6812476961":
            return httpx.Response(
                200,
                json={
                    "results": [
                        {
                            "wrapperType": "collection",
                            "collectionId": 6812476961,
                            "collectionName": "Grand Theft Auto VI: The Album",
                            "artistName": "Various Artists",
                        },
                        {
                            "wrapperType": "track",
                            "kind": "song",
                            "trackId": 1001,
                            "trackNumber": 1,
                            "trackName": "Neon Vice",
                            "artistName": "Artist One",
                            "trackTimeMillis": 190000,
                            "previewUrl": "https://audio-ssl.itunes.apple.com/gta1.m4a",
                        },
                        {
                            "wrapperType": "track",
                            "kind": "song",
                            "trackId": 1002,
                            "trackNumber": 2,
                            "trackName": "Palm Drive",
                            "artistName": "Artist Two",
                            "trackTimeMillis": 200000,
                            "previewUrl": "https://audio-ssl.itunes.apple.com/gta2.m4a",
                        },
                    ]
                },
            )
        return httpx.Response(200, json={"results": []})

    service = PreviewService(
        store, transport=httpx.MockTransport(handler), min_interval_seconds=0.0
    )
    res = asyncio.run(
        service.search_albums("Grand Theft Auto VI The Album", storefront="us", limit=5)
    )
    assert seen_limits["album"] >= 25
    assert seen_limits["song"] >= 25
    assert len(res["candidates"]) == 2
    assert res["candidates"][0]["collection_id"] == 6812476961
    assert res["candidates"][0]["artist_name"] == "Various Artists"
    assert res["candidates"][0]["track_count"] == 18
    assert res["candidates"][1]["collection_id"] == 111001

    resolved = asyncio.run(service.resolve_release(8001))
    assert resolved["meta"]["status"] == "matched"
    assert resolved["meta"]["itunes_collection_id"] == 6812476961
    assert resolved["tracklist"][0]["matched_artist"] == "Artist One"
    assert resolved["tracklist"][1]["matched_artist"] == "Artist Two"


def _apple_ssr_html(payload: object) -> str:
    return (
        "<!doctype html><html><head></head><body>"
        f'<script type="application/json" id="serialized-server-data">'
        f"{json.dumps(payload, ensure_ascii=False)}"
        "</script></body></html>"
    )


def _gundam_uc_search_html() -> str:
    return _apple_ssr_html(
        [
            {
                "data": {
                    "sections": [
                        {
                            "items": [
                                {
                                    "contentDescriptor": {
                                        "kind": "album",
                                        "identifiers": {"storeAdamID": "1524639586"},
                                        "url": (
                                            "https://music.apple.com/us/album/"
                                            "mobile-suit-gundam-unicorn-original-motion-picture/"
                                            "1524639586"
                                        ),
                                    },
                                    "titleLinks": [
                                        {
                                            "title": (
                                                "MOBILE SUIT GUNDAM UNICORN "
                                                "Original Motion Picture Soundtrack 1"
                                            )
                                        }
                                    ],
                                    "subtitleLinks": [{"title": "Hiroyuki Sawano"}],
                                    "artwork": {
                                        "dictionary": {
                                            "url": (
                                                "https://is1-ssl.mzstatic.com/image/thumb/"
                                                "Music124/v4/aa/bb/cc/{w}x{h}bb.{f}"
                                            )
                                        }
                                    },
                                },
                                {
                                    # Duplicate minimal lockup must be deduped
                                    "contentDescriptor": {
                                        "kind": "album",
                                        "identifiers": {"storeAdamID": "1524639586"},
                                    },
                                    "title": (
                                        "MOBILE SUIT GUNDAM UNICORN "
                                        "Original Motion Picture Soundtrack 1"
                                    ),
                                },
                                {
                                    # Web single with track_count=0 must not outrank full album
                                    "contentDescriptor": {
                                        "kind": "album",
                                        "identifiers": {"storeAdamID": "999111222"},
                                    },
                                    "title": "MOBILE SUIT GUNDAM UNICORN - Single",
                                    "subtitleLinks": [{"title": "Cover Artist"}],
                                },
                                {
                                    # Non-album descriptor ignored
                                    "contentDescriptor": {
                                        "kind": "song",
                                        "identifiers": {"storeAdamID": "1524639593"},
                                    },
                                    "title": "U.C.0096",
                                },
                            ]
                        }
                    ]
                }
            }
        ]
    )


def _gundam_uc_album_html() -> str:
    return _apple_ssr_html(
        [
            {
                "data": {
                    "albumHeader": {
                        "contentDescriptor": {
                            "kind": "album",
                            "identifiers": {"storeAdamID": "1524639586"},
                            "url": (
                                "https://music.apple.com/us/album/"
                                "mobile-suit-gundam-unicorn-original-motion-picture/1524639586"
                            ),
                        },
                        "title": (
                            "MOBILE SUIT GUNDAM UNICORN Original Motion Picture Soundtrack 1"
                        ),
                        "subtitleLinks": [{"title": "Hiroyuki Sawano"}],
                        "artwork": {
                            "url": (
                                "https://is1-ssl.mzstatic.com/image/thumb/"
                                "Music124/v4/aa/bb/cc/{w}x{h}bb"
                            )
                        },
                        "trackCount": 3,
                    },
                    "tracks": [
                        {
                            "id": "track-lockup - 1524639586 - 1524639593",
                            "title": "U.C.0096",
                            "artistName": "Hiroyuki Sawano",
                            "trackNumber": 1,
                            "discNumber": 1,
                            "duration": 225000,
                            "previewUrl": (
                                "https://audio-ssl.itunes.apple.com/itunes-assets/uc0096.m4a"
                            ),
                        },
                        {
                            # Duplicate track lockup should be deduplicated
                            "id": "track-lockup - 1524639586 - 1524639593",
                            "title": "U.C.0096",
                            "artistName": "Hiroyuki Sawano",
                            "trackNumber": 1,
                            "discNumber": 1,
                            "duration": 225000,
                            "previewUrl": (
                                "https://audio-ssl.itunes.apple.com/itunes-assets/uc0096.m4a"
                            ),
                        },
                        {
                            # Missing id falls back to contentDescriptor.identifiers.storeAdamID
                            "contentDescriptor": {
                                "kind": "song",
                                "identifiers": {"storeAdamID": "1524639595"},
                            },
                            "title": "Unicorn",
                            "artistName": "Hiroyuki Sawano",
                            "trackNumber": 2,
                            "discNumber": 1,
                            "duration": 304000,
                            "previewUrl": (
                                "https://audio-ssl.itunes.apple.com/itunes-assets/unicorn.m4a"
                            ),
                        },
                        {
                            "id": "track-lockup - 1524639586 - 1524639597",
                            "title": "RX-0",
                            "artistName": "Hiroyuki Sawano",
                            "trackNumber": 3,
                            "discNumber": 1,
                            "duration": 241000,
                            "previewUrl": (
                                "https://audio-ssl.itunes.apple.com/itunes-assets/rx0.m4a"
                            ),
                        },
                        {
                            # Track from another album lockup must be ignored
                            "id": "track-lockup - 520758314 - 520758399",
                            "title": "Wrong Album Track",
                            "artistName": "Other Artist",
                            "trackNumber": 4,
                            "discNumber": 1,
                            "duration": 180000,
                            "previewUrl": (
                                "https://audio-ssl.itunes.apple.com/itunes-assets/wrong.m4a"
                            ),
                        },
                        {
                            # Untrusted preview host must be ignored
                            "id": "track-lockup - 1524639586 - 1524639599",
                            "title": "Untrusted Preview",
                            "artistName": "Hiroyuki Sawano",
                            "trackNumber": 5,
                            "discNumber": 1,
                            "duration": 180000,
                            "previewUrl": "https://evil.example/bad.m4a",
                        },
                    ],
                }
            }
        ]
    )


def _seed_gundam_store(tmp_path: Path) -> VinylStore:
    store = VinylStore(tmp_path / "gundam.db")
    store.upsert_release(
        {
            "instance_id": 60,
            "release_id": 33410291,
            "folder_id": 1,
            "date_added": "2026-01-01T00:00:00Z",
            "rating": 5,
            "title": "MOBILE SUIT GUNDAM UNICORN Original Motion Picture Soundtrack 1",
            "artists": ["Hiroyuki Sawano"],
            "year": 2010,
            "genres": ["Stage & Screen"],
            "styles": ["Soundtrack", "Anime"],
            "labels": [{"name": "Sony", "catno": "SMCL-20004"}],
            "formats": [{"name": "Vinyl", "qty": "2", "text": "Black", "descriptions": ["LP"]}],
            "cover_image": None,
            "thumb": None,
            "tracklist": [
                {"position": "A1", "title": "U.C.0096", "duration": "3:45", "type": "track"},
                {"position": "A2", "title": "Unicorn", "duration": "5:04", "type": "track"},
                {"position": "A3", "title": "RX-0", "duration": "4:01", "type": "track"},
            ],
            "videos": [],
        }
    )
    return store


def test_apple_music_web_ssr_search_pasted_url_and_apply_fallback(tmp_path: Path) -> None:
    store = _seed_gundam_store(tmp_path)
    pasted_url = (
        "https://music.apple.com/us/album/"
        "mobile-suit-gundam-unicorn-original-motion-picture/1524639586?l=zh-Hans-CN"
    )
    requested_urls: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requested_urls.append(str(request.url))
        if request.url.host == "itunes.apple.com" and request.url.path == "/search":
            if request.url.params.get("entity") == "album":
                return httpx.Response(
                    200,
                    json={
                        "results": [
                            {
                                "wrapperType": "collection",
                                "collectionId": 777001,
                                "collectionName": (
                                    "MOBILE SUIT GUNDAM UNICORN "
                                    "Original Motion Picture Soundtrack 1 - Single"
                                ),
                                "artistName": "Hiroyuki Sawano",
                                "trackCount": 1,
                            }
                        ]
                    },
                )
            return httpx.Response(
                200,
                json={
                    "results": [
                        {
                            "wrapperType": "track",
                            "kind": "song",
                            "trackId": 777002,
                            "collectionId": 777001,
                            "collectionName": (
                                "MOBILE SUIT GUNDAM UNICORN "
                                "Original Motion Picture Soundtrack 1 - Single"
                            ),
                            "artistName": "Hiroyuki Sawano",
                            "trackName": "Theme Single",
                            "trackCount": 1,
                        }
                    ]
                },
            )
        if request.url.host == "itunes.apple.com" and request.url.path == "/lookup":
            if request.url.params.get("entity") == "album":
                # Simulate streaming-only release omitted from iTunes lookup
                return httpx.Response(200, json={"resultCount": 0, "results": []})
            # Simulate header-only collection response (0 tracks)
            return httpx.Response(
                200,
                json={
                    "resultCount": 1,
                    "results": [
                        {
                            "wrapperType": "collection",
                            "collectionId": 1524639586,
                            "collectionName": (
                                "MOBILE SUIT GUNDAM UNICORN "
                                "Original Motion Picture Soundtrack 1"
                            ),
                            "artistName": "Hiroyuki Sawano",
                            "trackCount": 3,
                        }
                    ],
                },
            )
        if request.url.host == "music.apple.com" and request.url.path == "/us/search":
            return httpx.Response(200, text=_gundam_uc_search_html())
        if (
            request.url.host == "music.apple.com"
            and request.url.path == "/us/album/_/1524639586"
        ):
            return httpx.Response(200, text=_gundam_uc_album_html())
        return httpx.Response(404, text="not found")

    service = PreviewService(
        store,
        transport=httpx.MockTransport(handler),
        min_interval_seconds=0.0,
    )

    # 1. Text search surfaces 1524639586 (track_count=0) ahead of 1-track singles
    sr = asyncio.run(
        service.search_albums(
            "MOBILE SUIT GUNDAM UNICORN Original Motion Picture Soundtrack 1",
            storefront="us",
            limit=5,
        )
    )
    cids = [c["collection_id"] for c in sr["candidates"]]
    assert cids[0] == 1524639586
    assert cids.count(1524639586) == 1
    assert cids.index(1524639586) < cids.index(777001)
    assert cids.index(1524639586) < cids.index(999111222)
    top = sr["candidates"][0]
    assert top["artist_name"] == "Hiroyuki Sawano"
    assert top["artwork_url"] == (
        "https://is1-ssl.mzstatic.com/image/thumb/Music124/v4/aa/bb/cc/100x100bb.jpg"
    )
    assert top["collection_view_url"] == (
        "https://music.apple.com/us/album/"
        "mobile-suit-gundam-unicorn-original-motion-picture/1524639586"
    )

    # 2. Pasted Apple Music URL falls back to SSR album page when iTunes lookup has 0 results
    sr_url = asyncio.run(service.search_albums(pasted_url, storefront="jp", limit=5))
    assert sr_url["storefront"] == "us"
    assert len(sr_url["candidates"]) == 1
    url_cand = sr_url["candidates"][0]
    assert url_cand["collection_id"] == 1524639586
    assert url_cand["artist_name"] == "Hiroyuki Sawano"
    assert url_cand["track_count"] == 3
    assert url_cand["artwork_url"] == (
        "https://is1-ssl.mzstatic.com/image/thumb/Music124/v4/aa/bb/cc/100x100bb.jpg"
    )

    # 3. apply_album falls back to SSR album tracks when iTunes lookup returns header only
    applied = asyncio.run(
        service.apply_album(33410291, 1524639586, storefront="us", match_mode="smart")
    )
    assert applied["meta"]["status"] == "matched"
    assert applied["meta"]["matched_tracks"] == 3
    by_title = {t["title"]: t for t in applied["tracklist"]}
    assert by_title["U.C.0096"]["preview_url"].endswith("/uc0096.m4a")
    assert by_title["Unicorn"]["preview_url"].endswith("/unicorn.m4a")
    assert by_title["RX-0"]["preview_url"].endswith("/rx0.m4a")
    for title in ("U.C.0096", "Unicorn", "RX-0"):
        assert by_title[title]["matched_artist"] == "Hiroyuki Sawano"

    # 4. _expand_collection and _find_best_previews also fall back to SSR album tracks
    async def _check_expand_and_auto() -> None:
        async with httpx.AsyncClient(
            transport=httpx.MockTransport(handler),
            timeout=10.0,
        ) as client:
            rel = store.get_release_by_id(33410291)
            assert rel is not None
            alb_name, alb_artist, expanded = await service._expand_collection(
                client,
                rel,
                1524639586,
                "us",
                [(0, rel["tracklist"][0]), (1, rel["tracklist"][1]), (2, rel["tracklist"][2])],
                set(),
            )
            assert alb_name == (
                "MOBILE SUIT GUNDAM UNICORN Original Motion Picture Soundtrack 1"
            )
            assert alb_artist == "Hiroyuki Sawano"
            assert [m["itunes_track_id"] for m in expanded] == [
                1524639593,
                1524639595,
                1524639597,
            ]
            assert all(m["matched_artist"] == "Hiroyuki Sawano" for m in expanded)

    # Provide 1524639586 from /search during auto-match check too
    def handler_auto(request: httpx.Request) -> httpx.Response:
        if request.url.host == "itunes.apple.com" and request.url.path == "/search":
            if request.url.params.get("entity") == "album":
                return httpx.Response(
                    200,
                    json={
                        "results": [
                            {
                                "wrapperType": "collection",
                                "collectionId": 1524639586,
                                "collectionName": (
                                    "MOBILE SUIT GUNDAM UNICORN "
                                    "Original Motion Picture Soundtrack 1"
                                ),
                                "artistName": "Hiroyuki Sawano",
                                "trackCount": 3,
                            }
                        ]
                    },
                )
        return handler(request)

    service_auto = PreviewService(
        store,
        transport=httpx.MockTransport(handler_auto),
        min_interval_seconds=0.0,
    )

    async def _run_auto() -> tuple[dict, list[dict]]:
        async with httpx.AsyncClient(
            transport=httpx.MockTransport(handler_auto),
            timeout=10.0,
        ) as client:
            rel = store.get_release_by_id(33410291)
            assert rel is not None
            return await service_auto._find_best_previews(client, rel)

    asyncio.run(_check_expand_and_auto())
    meta_auto, auto_matches = asyncio.run(_run_auto())
    assert meta_auto["status"] == "matched"
    assert meta_auto["matched_tracks"] == 3
    assert [m["itunes_track_id"] for m in auto_matches] == [
        1524639593,
        1524639595,
        1524639597,
    ]
    assert all(m["matched_artist"] == "Hiroyuki Sawano" for m in auto_matches)
    assert any("https://music.apple.com/us/search" in u for u in requested_urls)
    assert any("https://music.apple.com/us/album/_/1524639586" in u for u in requested_urls)


def test_apple_music_web_ssr_graceful_errors(tmp_path: Path) -> None:
    assert _parse_apple_music_serialized_data("<html>no script</html>") is None
    assert (
        _parse_apple_music_serialized_data(
            '<script id="serialized-server-data">{invalid json</script>'
        )
        is None
    )
    assert _parse_apple_music_serialized_data(
        '<script id="serialized-server-data">[{"ok": true}]</script>'
    ) == [{"ok": True}]

    store = _seed_gundam_store(tmp_path)

    for status_code, body in (
        (500, "internal error"),
        (403, "forbidden"),
        (200, "<html><script id='serialized-server-data'>broken{</script></html>"),
    ):

        def err_handler(
            request: httpx.Request,
            _code: int = status_code,
            _body: str = body,
        ) -> httpx.Response:
            if request.url.host == "music.apple.com":
                return httpx.Response(_code, text=_body)
            if request.url.path == "/lookup" and request.url.params.get("id") == "1524639586":
                return httpx.Response(
                    200,
                    json={
                        "resultCount": 1,
                        "results": [
                            {
                                "wrapperType": "collection",
                                "collectionId": 1524639586,
                                "collectionName": "Gundam UC OST 1",
                                "artistName": "Hiroyuki Sawano",
                                "trackCount": 0,
                            }
                        ],
                    },
                )
            return httpx.Response(200, json={"results": []})

        service = PreviewService(
            store,
            transport=httpx.MockTransport(err_handler),
            min_interval_seconds=0.0,
        )
        sr = asyncio.run(service.search_albums("Gundam UC OST 1", storefront="us", limit=5))
        assert sr["candidates"] == []

        sr_url = asyncio.run(
            service.search_albums(
                "https://music.apple.com/us/album/gundam/1524639586",
                storefront="us",
                limit=5,
            )
        )
        assert sr_url["candidates"][0]["collection_id"] == 1524639586
        assert sr_url["candidates"][0]["track_count"] == 0

        applied = asyncio.run(
            service.apply_album(33410291, 1524639586, storefront="us", match_mode="smart")
        )
        assert applied["meta"]["status"] == "unmatched"
        assert applied["meta"]["matched_tracks"] == 0

    def connect_err_handler(request: httpx.Request) -> httpx.Response:
        if request.url.host == "music.apple.com":
            raise httpx.ConnectError("connection reset", request=request)
        return httpx.Response(200, json={"results": []})

    service_err = PreviewService(
        store,
        transport=httpx.MockTransport(connect_err_handler),
        min_interval_seconds=0.0,
    )
    sr_conn = asyncio.run(service_err.search_albums("Gundam UC", storefront="us", limit=5))
    assert sr_conn["candidates"] == []


def _make_apple_album_html(
    collection_id: int,
    collection_name: str,
    artist_name: str,
    tracks: list[dict[str, object]],
) -> str:
    payload = [
        {
            "data": {
                "sections": [
                    {
                        "items": [
                            {
                                "title": collection_name,
                                "subtitleLinks": [{"title": artist_name}],
                                "trackCount": len(tracks),
                                "contentDescriptor": {
                                    "kind": "album",
                                    "identifiers": {"storeAdamID": str(collection_id)},
                                    "url": (
                                        f"https://music.apple.com/jp/album/_/{collection_id}"
                                    ),
                                },
                            },
                            *tracks,
                        ]
                    }
                ]
            }
        }
    ]
    return (
        "<html><head>"
        f'<script id="serialized-server-data">{json.dumps(payload)}</script>'
        "</head><body></body></html>"
    )


def test_extended_preview_helper_and_partial_album_web_merge(tmp_path: Path) -> None:
    p_url = "https://audio-ssl.itunes.apple.com/itunes-assets/track1.p.m4a"
    ep_url = "https://audio-ssl.itunes.apple.com/itunes-assets/track1.ep.m4a"
    assert not _is_extended_preview_url(p_url)
    assert _is_extended_preview_url(ep_url)
    assert _is_extended_preview_url(f"{ep_url}?foo=bar")
    assert not _is_extended_preview_url("https://evil.example/track1.ep.m4a")
    assert not _is_extended_preview_url(None)

    itunes_tracks = [
        {
            "wrapperType": "track",
            "kind": "song",
            "trackId": 1001,
            "collectionId": 555000,
            "collectionName": "Album JP",
            "artistName": "Original Artist",
            "trackName": "Track 1",
            "discNumber": 1,
            "trackNumber": 1,
            "trackTimeMillis": 210000,
            "previewUrl": p_url,
        },
        {
            "wrapperType": "track",
            "kind": "song",
            "trackId": 1002,
            "collectionId": 555000,
            "collectionName": "Album JP",
            "artistName": "Original Artist",
            "trackName": "Track 2",
            "discNumber": 1,
            "trackNumber": 2,
            "trackTimeMillis": 185000,
            "previewUrl": (
                "https://audio-ssl.itunes.apple.com/itunes-assets/track2.p.m4a"
            ),
        },
    ]
    web_tracks = [
        {
            "wrapperType": "track",
            "kind": "song",
            "trackId": 1001,
            "collectionId": 555000,
            "collectionName": "Web Album",
            "artistName": "Web Artist",
            "trackName": "Track 1 Web",
            "discNumber": 1,
            "trackNumber": 1,
            "trackTimeMillis": 999,
            "previewUrl": ep_url,
        },
        # Track 2 only has .p.m4a on web -> should not overwrite existing .p.m4a
        {
            "wrapperType": "track",
            "kind": "song",
            "trackId": 1002,
            "collectionId": 555000,
            "discNumber": 1,
            "trackNumber": 2,
            "previewUrl": "https://audio-ssl.itunes.apple.com/itunes-assets/web2.p.m4a",
        },
        # Track 3 silently omitted from iTunes lookup -> appended
        {
            "wrapperType": "track",
            "kind": "song",
            "trackId": 1003,
            "collectionId": 555000,
            "collectionName": "Web Album",
            "artistName": "Original Artist",
            "trackName": "Track 3 Bonus",
            "discNumber": 1,
            "trackNumber": 3,
            "trackTimeMillis": 240000,
            "previewUrl": (
                "https://audio-ssl.itunes.apple.com/itunes-assets/track3.ep.m4a"
            ),
        },
    ]

    merged = _merge_itunes_and_web_tracks(itunes_tracks, web_tracks)
    assert len(merged) == 3
    assert merged[0]["previewUrl"] == ep_url
    assert merged[0]["trackTimeMillis"] == 210000
    assert merged[0]["artistName"] == "Original Artist"
    assert merged[0]["collectionName"] == "Album JP"
    assert merged[1]["previewUrl"].endswith("/track2.p.m4a")
    assert merged[2]["trackId"] == 1003
    assert merged[2]["previewUrl"].endswith("/track3.ep.m4a")

    # End-to-end apply_album + _expand_collection merges omitted track & upgrades .ep.m4a
    store = VinylStore(tmp_path / "merge.db")
    store.upsert_release(
        {
            "instance_id": 10,
            "release_id": 555000,
            "folder_id": 1,
            "date_added": "2026-01-01T00:00:00Z",
            "rating": 0,
            "title": "Album JP",
            "artists": ["Original Artist"],
            "year": 2024,
            "genres": ["Pop"],
            "styles": ["J-Pop"],
            "labels": [],
            "formats": [{"name": "Vinyl", "qty": "1", "descriptions": ["LP"]}],
            "cover_image": None,
            "thumb": None,
            "tracklist": [
                {"position": "A1", "title": "Track 1", "duration": "3:30", "type": "track"},
                {"position": "A2", "title": "Track 2", "duration": "3:05", "type": "track"},
                {"position": "B1", "title": "Track 3 Bonus", "duration": "4:00", "type": "track"},
            ],
        }
    )

    album_html = _make_apple_album_html(
        555000,
        "Album JP",
        "Original Artist",
        [
            {
                "id": "track-lockup-555000-1001",
                "title": "Track 1",
                "artistName": "Original Artist",
                "trackNumber": 1,
                "discNumber": 1,
                "duration": 210000,
                "previewUrl": ep_url,
            },
            {
                "id": "track-lockup-555000-1003",
                "title": "Track 3 Bonus",
                "artistName": "Original Artist",
                "trackNumber": 3,
                "discNumber": 1,
                "duration": 240000,
                "previewUrl": (
                    "https://audio-ssl.itunes.apple.com/itunes-assets/track3.ep.m4a"
                ),
            },
        ],
    )

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.host == "itunes.apple.com" and request.url.path == "/lookup":
            return httpx.Response(
                200,
                json={
                    "results": [
                        {
                            "wrapperType": "collection",
                            "collectionId": 555000,
                            "collectionName": "Album JP",
                            "artistName": "Original Artist",
                            "trackCount": 3,
                        },
                        *itunes_tracks,
                    ]
                },
            )
        if request.url.host == "music.apple.com" and "/album/_/555000" in request.url.path:
            return httpx.Response(200, text=album_html)
        return httpx.Response(404, text="not found")

    service = PreviewService(
        store,
        transport=httpx.MockTransport(handler),
        min_interval_seconds=0.0,
    )
    applied = asyncio.run(
        service.apply_album(555000, 555000, storefront="jp", match_mode="smart")
    )
    assert applied["meta"]["status"] == "matched"
    assert applied["meta"]["matched_tracks"] == 3
    by_title = {t["title"]: t for t in applied["tracklist"]}
    assert by_title["Track 1"]["preview_url"] == ep_url
    assert by_title["Track 2"]["preview_url"].endswith("/track2.p.m4a")
    assert by_title["Track 3 Bonus"]["preview_url"].endswith("/track3.ep.m4a")

    # _expand_collection counts only 1 iTunes API call (not the web HTML fetch)
    service.ai_assist.itunes_calls = 0

    async def _check_calls() -> None:
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            rel = store.get_release_by_id(555000)
            assert rel is not None
            await service._expand_collection(
                client,
                rel,
                555000,
                "jp",
                [(0, rel["tracklist"][0]), (2, rel["tracklist"][2])],
                set(),
            )

    asyncio.run(_check_calls())
    assert service.ai_assist.itunes_calls == 1


def test_search_songs_parses_apple_music_urls_and_bare_ids(tmp_path: Path) -> None:
    assert _extract_itunes_song_id("1659029356") == (1659029356, None)
    assert _extract_itunes_song_id("id1659029356") == (1659029356, None)
    assert _extract_itunes_song_id(
        "https://music.apple.com/jp/song/seishun-complex/1659029356"
    ) == (1659029356, "jp")
    assert _extract_itunes_song_id(
        "https://music.apple.com/us/album/kessoku-band/1659029354?i=1659029356"
    ) == (1659029356, "us")
    assert _extract_itunes_song_id("ordinary song title") == (None, None)

    store = VinylStore(tmp_path / "songs.db")
    p_url = "https://audio-ssl.itunes.apple.com/itunes-assets/s1.p.m4a"
    ep_url = "https://audio-ssl.itunes.apple.com/itunes-assets/s1.ep.m4a"
    album_html = _make_apple_album_html(
        1659029354,
        "Kessoku Band",
        "Kessoku Band",
        [
            {
                "id": "track-lockup-1659029354-1659029356",
                "title": "Seishun Complex",
                "artistName": "Kessoku Band",
                "trackNumber": 1,
                "discNumber": 1,
                "duration": 203000,
                "previewUrl": ep_url,
            }
        ],
    )

    omit_preview = False

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.host == "itunes.apple.com" and request.url.path == "/lookup":
            assert request.url.params.get("id") == "1659029356"
            row: dict[str, object] = {
                "wrapperType": "track",
                "kind": "song",
                "trackId": 1659029356,
                "collectionId": 1659029354,
                "collectionName": "Kessoku Band",
                "artistName": "Kessoku Band",
                "trackName": "Seishun Complex",
                "trackNumber": 1,
                "discNumber": 1,
                "trackTimeMillis": 203000,
            }
            if not omit_preview:
                row["previewUrl"] = p_url
            return httpx.Response(200, json={"results": [row]})
        if request.url.host == "music.apple.com" and "/album/_/1659029354" in request.url.path:
            return httpx.Response(200, text=album_html)
        return httpx.Response(404, text="not found")

    service = PreviewService(
        store,
        transport=httpx.MockTransport(handler),
        min_interval_seconds=0.0,
    )

    for q, expected_sf in (
        ("https://music.apple.com/jp/song/seishun-complex/1659029356", "jp"),
        ("https://music.apple.com/hk/album/kessoku-band/1659029354?i=1659029356", "hk"),
        ("1659029356", "us"),
    ):
        res = asyncio.run(service.search_songs(q, storefront="us", limit=5))
        assert res["storefront"] == expected_sf
        assert len(res["candidates"]) == 1
        assert res["candidates"][0]["track_id"] == 1659029356
        assert res["candidates"][0]["preview_url"] == ep_url
        assert res["candidates"][0]["storefront"] == expected_sf

    # Fallback to Apple Music album page when iTunes lookup omits previewUrl
    omit_preview = True
    res_fallback = asyncio.run(
        service.search_songs(
            "https://music.apple.com/jp/song/seishun-complex/1659029356",
            storefront="us",
            limit=5,
        )
    )
    assert len(res_fallback["candidates"]) == 1
    assert res_fallback["candidates"][0]["preview_url"] == ep_url


def test_variant_mismatch_penalty_in_album_and_song_matching() -> None:
    assert _variant_tags("Wonderland Reverie (Instrumental)") == {"instrumental"}
    assert _variant_tags("Come Alive (Stripped)") == {"stripped"}
    assert _variant_tags("Theme (Movie Edit)") == {"edit"}
    assert _variant_penalty("Come Alive (Stripped)", "Come Alive (Instrumental)") == pytest.approx(
        -0.42
    )
    assert _variant_penalty("Wonderland Reverie", "Wonderland Reverie (Instrumental)") == (
        pytest.approx(-0.28)
    )
    assert _variant_penalty("Theme (Movie Edit)", "Theme (Movie Edit)") == 0.0
    assert _variant_penalty("Main Song", "Main Song (1st Take Ver.)") == pytest.approx(-0.02)

    rel = {
        "title": "Test Album",
        "artists": ["Artist A"],
        "tracklist": [
            {"position": "A1", "title": "Wonderland Reverie", "duration": "3:30", "type": "track"},
            {
                "position": "A2",
                "title": "Come Alive (Stripped)",
                "duration": "3:15",
                "type": "track",
            },
            {"position": "A3", "title": "Theme (Movie Edit)", "duration": "2:00", "type": "track"},
            {"position": "A4", "title": "Sparkle", "duration": "4:00", "type": "track"},
        ],
    }
    itunes_tracks = [
        {
            "trackId": 1,
            "trackName": "Wonderland Reverie (Instrumental)",
            "artistName": "Artist A",
            "trackTimeMillis": 210000,
            "previewUrl": "https://audio-ssl.itunes.apple.com/itunes-assets/1-inst.m4a",
        },
        {
            "trackId": 2,
            "trackName": "Wonderland Reverie",
            "artistName": "Artist A",
            "trackTimeMillis": 210000,
            "previewUrl": "https://audio-ssl.itunes.apple.com/itunes-assets/1-vocal.m4a",
        },
        {
            "trackId": 3,
            "trackName": "Come Alive (Instrumental)",
            "artistName": "Artist A",
            "trackTimeMillis": 195000,
            "previewUrl": "https://audio-ssl.itunes.apple.com/itunes-assets/2-inst.m4a",
        },
        {
            "trackId": 4,
            "trackName": "Theme",
            "artistName": "Artist A",
            "trackTimeMillis": 120000,
            "previewUrl": "https://audio-ssl.itunes.apple.com/itunes-assets/3-full.m4a",
        },
        {
            "trackId": 5,
            "trackName": "Theme (Movie Edit)",
            "artistName": "Artist A",
            "trackTimeMillis": 120000,
            "previewUrl": "https://audio-ssl.itunes.apple.com/itunes-assets/3-edit.m4a",
        },
        {
            "trackId": 6,
            "trackName": "Sparkle (1st Take Ver.)",
            "artistName": "Artist A",
            "trackTimeMillis": 240000,
            "previewUrl": "https://audio-ssl.itunes.apple.com/itunes-assets/4-1st.m4a",
        },
        {
            "trackId": 7,
            "trackName": "Sparkle",
            "artistName": "Artist A",
            "trackTimeMillis": 240000,
            "previewUrl": "https://audio-ssl.itunes.apple.com/itunes-assets/4-orig.m4a",
        },
    ]

    matches = match_tracks_to_itunes(rel, itunes_tracks)
    by_title = {m["track_title"]: m for m in matches}
    assert by_title["Wonderland Reverie"]["itunes_track_id"] == 2
    assert "Come Alive (Stripped)" not in by_title
    assert by_title["Theme (Movie Edit)"]["itunes_track_id"] == 5
    assert by_title["Sparkle"]["itunes_track_id"] == 7

    # Single-song fallback also rejects instrumental mismatch for (Stripped) and prefers vocal
    song_hit_vocal = _match_single_song_candidate_with_item(
        rel,
        0,
        rel["tracklist"][0],
        [
            {**itunes_tracks[0], "collectionName": "Test Album"},
            {**itunes_tracks[1], "collectionName": "Test Album"},
        ],
    )
    assert song_hit_vocal is not None
    assert song_hit_vocal[1]["itunes_track_id"] == 2

    song_hit_stripped = _match_single_song_candidate_with_item(
        rel,
        1,
        rel["tracklist"][1],
        [{**itunes_tracks[2], "collectionName": "Test Album"}],
    )
    assert song_hit_stripped is None


def test_upgrade_extended_previews_endpoint_preserves_metadata(tmp_path: Path) -> None:
    store = VinylStore(tmp_path / "upgrade.db")
    store.upsert_release(
        {
            "instance_id": 1,
            "release_id": 888,
            "folder_id": 1,
            "date_added": "2026-01-01T00:00:00Z",
            "rating": 0,
            "title": "Upgrade Album",
            "artists": ["Artist U"],
            "year": 2025,
            "genres": ["Pop"],
            "styles": [],
            "labels": [],
            "formats": [{"name": "Vinyl", "qty": "1", "descriptions": ["LP"]}],
            "cover_image": None,
            "thumb": None,
            "tracklist": [
                {
                    "position": "A1",
                    "title": "Already Extended",
                    "duration": "3:00",
                    "type": "track",
                },
                {"position": "A2", "title": "Upgradable", "duration": "3:20", "type": "track"},
                {"position": "A3", "title": "Only Standard", "duration": "2:50", "type": "track"},
            ],
        }
    )

    already_ep = "https://audio-ssl.itunes.apple.com/itunes-assets/a1.ep.m4a"
    old_p = "https://audio-ssl.itunes.apple.com/itunes-assets/a2.p.m4a"
    new_ep = "https://audio-ssl.itunes.apple.com/itunes-assets/a2.ep.m4a"
    stay_p = "https://audio-ssl.itunes.apple.com/itunes-assets/a3.p.m4a"

    store.replace_release_track_previews(
        888,
        {
            "release_id": 888,
            "status": "matched",
            "provider": "itunes",
            "itunes_collection_id": 999000,
            "itunes_collection_name": "Upgrade Album",
            "storefront": "jp",
            "matched_tracks": 3,
            "total_tracks": 3,
            "manual": True,
        },
        [
            {
                "track_index": 0,
                "position": "A1",
                "track_title": "Already Extended",
                "preview_url": already_ep,
                "itunes_track_id": 7001,
                "matched_title": "Keep Title 1",
                "matched_artist": "Keep Artist 1",
                "match_score": 1.0,
            },
            {
                "track_index": 1,
                "position": "A2",
                "track_title": "Upgradable",
                "preview_url": old_p,
                "itunes_track_id": 7002,
                "matched_title": "Keep Title 2",
                "matched_artist": "Keep Artist 2",
                "match_score": 0.92,
            },
            {
                "track_index": 2,
                "position": "A3",
                "track_title": "Only Standard",
                "preview_url": stay_p,
                "itunes_track_id": 7003,
                "matched_title": "Keep Title 3",
                "matched_artist": "Keep Artist 3",
                "match_score": 0.85,
            },
        ],
    )

    album_html = _make_apple_album_html(
        999000,
        "Upgrade Album",
        "Artist U",
        [
            {
                "id": "track-lockup-999000-7001",
                "title": "Different Web Title 1",
                "artistName": "Different Artist 1",
                "trackNumber": 1,
                "discNumber": 1,
                "previewUrl": "https://audio-ssl.itunes.apple.com/itunes-assets/a1-down.p.m4a",
            },
            {
                "id": "track-lockup-999000-7002",
                "title": "Different Web Title 2",
                "artistName": "Different Artist 2",
                "trackNumber": 2,
                "discNumber": 1,
                "previewUrl": new_ep,
            },
            {
                "id": "track-lockup-999000-7003",
                "title": "Different Web Title 3",
                "artistName": "Different Artist 3",
                "trackNumber": 3,
                "discNumber": 1,
                "previewUrl": "https://audio-ssl.itunes.apple.com/itunes-assets/a3-alt.p.m4a",
            },
        ],
    )

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.host == "itunes.apple.com" and request.url.path == "/lookup":
            return httpx.Response(
                200,
                json={
                    "results": [
                        {"trackId": 7002, "collectionId": 999000},
                        {"trackId": 7003, "collectionId": 999000},
                    ]
                },
            )
        if request.url.host == "music.apple.com" and "/album/_/999000" in request.url.path:
            return httpx.Response(200, text=album_html)
        return httpx.Response(404, text="not found")

    settings = Settings(
        data_dir=tmp_path,
        db_path=tmp_path / "upgrade.db",
        static_dir=tmp_path / "missing-static",
        discogs_token=None,
        discogs_username=None,
        discogs_env_file=None,
        legacy_vinyl_dir=None,
        enable_scheduler=False,
    )
    app = create_app(settings)
    changed_calls = 0

    def _on_changed() -> None:
        nonlocal changed_calls
        changed_calls += 1

    app.state.preview_service = PreviewService(
        app.state.store,
        transport=httpx.MockTransport(handler),
        min_interval_seconds=0.0,
        on_previews_changed=_on_changed,
    )
    client = TestClient(app)

    # Cross-origin write is rejected by CSRF baseline
    bad = client.post(
        "/api/previews/upgrade-extended?release_id=888",
        headers={"Origin": "https://evil.example"},
    )
    assert bad.status_code == 403

    # Unknown release_id returns 404
    missing = client.post("/api/previews/upgrade-extended?release_id=123456")
    assert missing.status_code == 404

    resp = client.post("/api/previews/upgrade-extended?release_id=888")
    assert resp.status_code == 200
    assert resp.json() == {
        "checked": 3,
        "already_extended": 1,
        "upgraded": 1,
        "unchanged": 1,
        "albums_fetched": 1,
    }
    assert changed_calls == 1

    rows = app.state.store.get_release_track_previews(888)
    # Track 0: not downgraded
    assert rows[0]["preview_url"] == already_ep
    assert rows[0]["matched_title"] == "Keep Title 1"
    assert rows[0]["matched_artist"] == "Keep Artist 1"
    assert rows[0]["itunes_track_id"] == 7001
    # Track 1: upgraded URL only; metadata untouched
    assert rows[1]["preview_url"] == new_ep
    assert rows[1]["matched_title"] == "Keep Title 2"
    assert rows[1]["matched_artist"] == "Keep Artist 2"
    assert rows[1]["itunes_track_id"] == 7002
    assert rows[1]["track_index"] == 1
    # Track 2: unchanged (.p.m4a not replaced by another .p.m4a)
    assert rows[2]["preview_url"] == stay_p
    assert rows[2]["matched_title"] == "Keep Title 3"

    # Re-running reports 0 upgrades and does not fire on_previews_changed again
    resp2 = client.post("/api/previews/upgrade-extended")
    assert resp2.status_code == 200
    assert resp2.json() == {
        "checked": 3,
        "already_extended": 2,
        "upgraded": 0,
        "unchanged": 1,
        "albums_fetched": 1,
    }
    assert changed_calls == 1

