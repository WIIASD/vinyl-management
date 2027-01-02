from __future__ import annotations

import io
import json
from pathlib import Path

from fastapi.testclient import TestClient
from PIL import Image

from app.config import Settings
from app.db import VinylStore
from app.main import create_app
from app.services.cover_service import effective_cover_url
from app.services.showcase_exporter import ShowcaseExporter, build_showcase_payload


def _seed_store(tmp_path: Path) -> tuple[VinylStore, Path, Path, Path]:
    data_dir = tmp_path / "data"
    covers_dir = data_dir / "covers"
    dist_dir = tmp_path / "showcase-dist"
    export_dir = tmp_path / "showcase-site"
    covers_dir.mkdir(parents=True)
    (dist_dir / "assets").mkdir(parents=True)
    (dist_dir / "index.html").write_text("<html><title>Showcase v1</title></html>", "utf-8")
    (dist_dir / "assets" / "app-v1.js").write_text("console.log('static v1');", "utf-8")

    (covers_dir / "101.jpg").write_bytes(b"cover-bytes-101")
    (covers_dir / "stale.jpg").write_bytes(b"stale-bytes")

    store = VinylStore(data_dir / "vinyl.db")
    store.upsert_releases_bulk(
        [
            {
                "instance_id": 1001,
                "release_id": 101,
                "folder_id": 7,
                "date_added": "2026-06-06T00:00:00Z",
                "rating": 5,
                "title": "Zebra Soundtrack",
                "artists": ["Composer A (2)"],
                "year": 2024,
                "genres": ["Stage & Screen"],
                "styles": ["Video Game Music"],
                "labels": [{"name": "Laced", "catno": "LMLP-101"}],
                "formats": [
                    {"name": "Vinyl", "qty": "2", "text": "Clear Blue", "descriptions": ["LP"]}
                ],
                "cover_image": "https://example.invalid/discogs-101.jpg",
                "thumb": "https://example.invalid/thumb-101.jpg",
                "master_id": 55,
                "media_condition": "CANARY_MEDIA_COND",
                "sleeve_condition": "CANARY_SLEEVE_COND",
                "notes_text": "CANARY_DISCOGS_NOTE",
                "lowest_price": 123.45,
                "num_for_sale": 9,
                "price_updated_at": "2026-12-01T00:00:00Z",
                "tracklist": [
                    {"position": "A1", "title": "Opening", "duration": "2:10", "type": "track"},
                    {"position": "B1", "title": "Finale", "duration": "4:00", "type": "track"},
                ],
                "videos": [{"title": "Trailer", "url": "https://example.invalid/video"}],
                "community": {"have": 999, "want": 888, "rating": 4.9},
            },
            {
                "instance_id": 1002,
                "release_id": 202,
                "folder_id": 7,
                "date_added": "2026-01-01T00:00:00Z",
                "rating": 4,
                "title": "Alpha Score",
                "artists": ["Composer B"],
                "year": 2021,
                "genres": ["Electronic"],
                "styles": ["Soundtrack"],
                "labels": [{"name": "Mondo", "catno": "MOND-202"}],
                "formats": [
                    {"name": "Vinyl", "qty": "1", "text": "Black", "descriptions": ["LP"]}
                ],
                "cover_image": "https://example.invalid/discogs-202.jpg",
                "thumb": "https://example.invalid/thumb-202.jpg",
                "notes_text": "CANARY_NOTE_2",
                "lowest_price": 55.0,
                "tracklist": [{"position": "A1", "title": "Intro", "duration": "1:30"}],
                "videos": [],
            },
        ]
    )

    store.upsert_purchase(
        101,
        price_usd=987.65,
        retailer="CANARY_RETAILER",
        purchase_date="2026-05-05",
        notes="CANARY_PURCHASE_NOTE",
    )
    store.upsert_cover_override(
        101,
        source="itunes",
        source_url="https://example.invalid/hd-101.jpg",
        local_filename="101.jpg",
        content_type="image/jpeg",
        width=1200,
        height=1200,
    )
    store.upsert_cover_palette(
        101,
        source_key="101.jpg",
        primary="#274e6c",
        secondary="#1a2836",
        accent="#d6a054",
        is_monochrome=False,
    )
    store.upsert_release_series(
        101, series_name="Zebra Series", media_type="game", source="manual", confidence="high"
    )
    store.upsert_pressing_override(
        101,
        "2lp",
        [
            {
                "label": "Translucent Blue",
                "finish": "translucent",
                "base": "#2a7c8c",
                "secondary": "#15303d",
            },
            {
                "label": "Clear Gold",
                "finish": "splatter",
                "base": "#e2e6ea",
                "secondary": "#b38d38",
            },
        ],
    )
    store.upsert_release_edition(
        101,
        edition_number="0042",
        edition_total=1000,
        edition_note="CANARY_EDITION_NOTE",
    )
    store.create_preorder(
        title="CANARY_PREORDER", price_usd=44.44, retailer="CANARY_PREORDER_SHOP"
    )
    receipt = store.get_or_create_purchase_receipt(
        sha256="deadbeef" * 8,
        filename="canary_receipt.pdf",
        content_type="application/pdf",
        file_ext=".pdf",
        local_filename="canary_receipt.pdf",
        byte_size=123,
    )
    store.upsert_release_receipt(release_id=101, receipt_id=int(receipt["id"]))
    return store, covers_dir, dist_dir, export_dir


def test_showcase_payload_strict_allowlist(tmp_path: Path) -> None:
    store, covers_dir, _, _ = _seed_store(tmp_path)
    payload, covers = build_showcase_payload(store, covers_dir=covers_dir, title="My Shelf")

    assert payload["title"] == "My Shelf"
    assert payload["total_records"] == 2
    assert payload["total_discs"] == 3
    assert [it["title"] for it in payload["items"]] == ["Zebra Soundtrack", "Alpha Score"]
    assert list(covers.keys()) == ["101.jpg"]

    zebra, alpha = payload["items"]
    assert zebra["purchase_date"] == "2026-05-05"
    assert alpha["purchase_date"] == "2026-01-01"
    assert zebra["cover_image"].startswith("./covers/101.jpg?v=")
    assert zebra["cover_palette"]["primary"] == "#274e6c"
    assert zebra["series"] == {"name": "Zebra Series", "media_type": "game"}
    assert len(zebra["pressing_override"]["discs"]) == 2
    assert zebra["edition"] == {"edition_number": "0042", "edition_total": 1000}
    assert alpha["edition"] is None
    assert zebra["disc_count"] == 2
    assert payload["facets"]["artists"] == ["Composer A", "Composer B"]
    assert payload["facets"]["series"] == ["Zebra Series"]

    forbidden_keys = {
        "purchase",
        "valuation",
        "lowest_price",
        "num_for_sale",
        "price_updated_at",
        "price_history",
        "receipts",
        "receipt_count",
        "notes",
        "notes_text",
        "edition_note",
        "rating",
        "date_added",
        "media_condition",
        "sleeve_condition",
        "folder_id",
        "instance_id",
        "community",
        "wantlist",
        "preorders",
        "retailers",
    }
    for item in payload["items"]:
        assert forbidden_keys.isdisjoint(item.keys())
        if isinstance(item.get("edition"), dict):
            assert forbidden_keys.isdisjoint(item["edition"].keys())
            assert set(item["edition"].keys()) == {"edition_number", "edition_total"}
    assert forbidden_keys.isdisjoint(payload["facets"].keys())

    raw = json.dumps(payload)
    for canary in (
        "987.65",
        "123.45",
        "CANARY_RETAILER",
        "CANARY_DISCOGS_NOTE",
        "CANARY_PURCHASE_NOTE",
        "CANARY_EDITION_NOTE",
        "CANARY_MEDIA_COND",
        "CANARY_SLEEVE_COND",
        "CANARY_PREORDER",
        "canary_receipt.pdf",
        "2026-06-06",
    ):
        assert canary not in raw


def test_showcase_total_discs_counts_only_vinyl_releases(tmp_path: Path) -> None:
    covers_dir = tmp_path / "data" / "covers"
    covers_dir.mkdir(parents=True)
    store = VinylStore(tmp_path / "data" / "vinyl.db")
    base = {"folder_id": 1, "date_added": "2026-01-01T00:00:00Z", "artists": ["A"]}
    store.upsert_releases_bulk(
        [
            {
                **base,
                "instance_id": 1,
                "release_id": 1,
                "title": "Double LP",
                "formats": [{"name": "Vinyl", "qty": "2", "descriptions": ["LP"]}],
            },
            {
                **base,
                "instance_id": 2,
                "release_id": 2,
                "title": "CD Album",
                "formats": [{"name": "CD", "qty": "1", "descriptions": ["Album"]}],
            },
            {
                **base,
                "instance_id": 3,
                "release_id": 3,
                "title": "Mixed Box",
                "formats": [
                    {"name": "Box Set", "qty": "1"},
                    {"name": "CD", "qty": "1"},
                    {"name": "Vinyl", "qty": "1", "descriptions": ["LP"]},
                ],
            },
        ]
    )

    payload, _ = build_showcase_payload(store, covers_dir=covers_dir)
    assert {it["title"] for it in payload["items"]} == {"Double LP", "Mixed Box"}
    assert payload["total_records"] == 2

    store.update_settings({"show_non_vinyl": True})
    payload, _ = build_showcase_payload(store, covers_dir=covers_dir)
    by_title = {it["title"]: it for it in payload["items"]}
    assert by_title["CD Album"]["disc_count"] == 1
    assert by_title["Mixed Box"]["disc_count"] == 1
    assert payload["total_discs"] == 3


def test_showcase_counts_multi_cd_sets_and_lathe_cuts(tmp_path: Path) -> None:
    store, covers_dir, dist_dir, export_dir = _seed_store(tmp_path)
    base = {"folder_id": 1, "date_added": "2026-01-01T00:00:00Z", "artists": ["A"]}
    store.upsert_releases_bulk(
        [
            {
                **base,
                "instance_id": 11,
                "release_id": 11,
                "title": "Double CD",
                "formats": [{"name": "CD", "qty": "2", "descriptions": ["Album"]}],
            },
            {
                **base,
                "instance_id": 12,
                "release_id": 12,
                "title": "Lathe Single",
                "formats": [
                    {"name": "Lathe Cut", "qty": "2", "descriptions": ["Single", "45 RPM"]}
                ],
            },
            {
                **base,
                "instance_id": 13,
                "release_id": 13,
                "title": "Download",
                "formats": [{"name": "File", "qty": "1", "descriptions": ["FLAC"]}],
            },
        ]
    )

    store.update_settings({"show_non_vinyl": True})
    payload, _ = build_showcase_payload(store, covers_dir=covers_dir)
    by_title = {it["title"]: it for it in payload["items"]}
    assert by_title["Double CD"]["disc_count"] == 2
    assert by_title["Lathe Single"]["disc_count"] == 2
    assert by_title["Download"]["disc_count"] == 1
    vinyl_discs = sum(
        it["disc_count"] for it in payload["items"] if it["title"] not in {"Double CD", "Download"}
    )
    assert payload["total_discs"] == vinyl_discs

    ShowcaseExporter(
        store, covers_dir=covers_dir, dist_dir=dist_dir, export_dir=export_dir
    ).export_now()
    def stub(rid: int) -> str:
        return (export_dir / "release" / str(rid) / "index.html").read_text("utf-8")

    assert 'name="description" content="2×CD' in stub(11)
    assert 'name="description" content="2×LP' in stub(12)
    assert 'name="description" content="Digital' in stub(13)

def test_showcase_exporter_syncs_and_prunes_stale_files(tmp_path: Path) -> None:
    store, covers_dir, dist_dir, export_dir = _seed_store(tmp_path)
    (export_dir / "covers").mkdir(parents=True)
    (export_dir / "covers" / "old.jpg").write_bytes(b"old")
    (export_dir / "assets").mkdir(parents=True)
    (export_dir / "assets" / "obsolete.js").write_text("old", "utf-8")

    exporter = ShowcaseExporter(
        store,
        covers_dir=covers_dir,
        dist_dir=dist_dir,
        export_dir=export_dir,
        title="Vinyl Archive",
        github_url="https://github.com/example/vinyl-management",
    )
    status = exporter.export_now()
    assert status["enabled"] is True
    assert status["bundle_synced"] is True
    assert status["record_count"] == 2
    assert status["cover_count"] == 1
    assert status["stub_count"] == 2
    assert status["last_error"] is None

    assert (export_dir / "index.html").is_file()
    assert (export_dir / "assets" / "app-v1.js").is_file()
    assert not (export_dir / "assets" / "obsolete.js").exists()
    assert (export_dir / "covers" / "101.jpg").read_bytes() == b"cover-bytes-101"
    assert not (export_dir / "covers" / "old.jpg").exists()

    json_text = (export_dir / "data" / "collection.json").read_text("utf-8")
    assert "CANARY_" not in json_text
    assert "987.65" not in json_text
    exported = json.loads(json_text)
    assert exported["github_url"] == "https://github.com/example/vinyl-management"

    bad_payload, _ = build_showcase_payload(
        store,
        covers_dir=covers_dir,
        github_url="javascript:alert(1)",
    )
    assert bad_payload["github_url"] is None


def test_showcase_release_stubs_with_public_url_and_pruning(tmp_path: Path) -> None:
    store, covers_dir, dist_dir, export_dir = _seed_store(tmp_path)
    store.replace_release_track_previews(
        101,
        {"status": "matched", "total_tracks": 2, "matched_tracks": 1},
        [
            {
                "track_index": 0,
                "position": "A1",
                "track_title": "Opening",
                "preview_url": "https://audio-ssl.itunes.apple.com/itunes-assets/sample.m4a",
            }
        ],
    )
    stale_dir = export_dir / "release" / "999"
    stale_dir.mkdir(parents=True)
    (stale_dir / "index.html").write_text("stale", "utf-8")
    stray_file = export_dir / "release" / "old.txt"
    stray_file.write_text("stale", "utf-8")

    exporter = ShowcaseExporter(
        store,
        covers_dir=covers_dir,
        dist_dir=dist_dir,
        export_dir=export_dir,
        title="Public Shelf",
        public_url="https://showcase.example.com/",
    )
    status = exporter.export_now()
    assert status["stub_count"] == 2
    assert not stale_dir.exists()
    assert not stray_file.exists()

    stub_101 = (export_dir / "release" / "101" / "index.html").read_text("utf-8")
    stub_202 = (export_dir / "release" / "202" / "index.html").read_text("utf-8")

    assert 'property="og:title" content="Zebra Soundtrack — Composer A"' in stub_101
    assert (
        "2×LP · 2024 · Edition #0042 / 1000 · Zebra Series · Video Game Music"
        " · 2 tracks · audio previews" in stub_101
    )
    assert "CANARY_EDITION_NOTE" not in stub_101
    assert (
        'property="og:image" content="https://showcase.example.com/covers/101.jpg?v=' in stub_101
    )
    assert 'name="twitter:card" content="summary_large_image"' in stub_101
    assert (
        'name="twitter:image" content="https://showcase.example.com/covers/101.jpg?v=' in stub_101
    )
    assert 'property="og:url" content="https://showcase.example.com/release/101/"' in stub_101
    assert 'rel="canonical" href="https://showcase.example.com/release/101/"' in stub_101
    assert 'name="theme-color" content="#274e6c"' in stub_101
    assert 'content="0;url=../../#/release/101"' in stub_101
    assert '#/release/101' in stub_101
    assert 'location.replace(p+"#/release/101"+location.search);' in stub_101

    assert 'property="og:title" content="Alpha Score — Composer B"' in stub_202
    assert 'property="og:image" content="https://example.invalid/discogs-202.jpg"' in stub_202
    assert 'property="og:url" content="https://showcase.example.com/release/202/"' in stub_202
    assert 'name="theme-color" content="#171411"' in stub_202
    assert "LP · 2021 · Soundtrack · 1 track" in stub_202
    assert "audio previews" not in stub_202

    for stub_html in (stub_101, stub_202):
        assert "/api/" not in stub_html
        for canary in (
            "987.65",
            "123.45",
            "CANARY_",
            "canary_receipt.pdf",
            "2026-06-06",
        ):
            assert canary not in stub_html

    # Relative fallback when public_url is None and safe escaping on hostile metadata
    store.upsert_releases_bulk(
        [
            {
                "instance_id": 1003,
                "release_id": 303,
                "folder_id": 7,
                "date_added": "2026-06-06T00:00:00Z",
                "title": 'Evil <script>"& Album',
                "artists": ["Various"],
                "year": 2023,
                "genres": [],
                "styles": [],
                "labels": [],
                "formats": [{"name": "Vinyl", "qty": "1", "descriptions": ["LP"]}],
                "cover_image": None,
                "thumb": None,
                "tracklist": [],
                "videos": [],
            }
        ]
    )
    rel_exporter = ShowcaseExporter(
        store,
        covers_dir=covers_dir,
        dist_dir=dist_dir,
        export_dir=export_dir,
        title='Shelf "<&"',
        public_url="javascript:alert(1)",
    )
    rel_status = rel_exporter.export_now()
    assert rel_status["stub_count"] == 3

    rel_101 = (export_dir / "release" / "101" / "index.html").read_text("utf-8")
    assert 'property="og:image" content="/covers/101.jpg?v=' in rel_101
    assert 'property="og:url"' not in rel_101
    assert 'rel="canonical"' not in rel_101

    rel_303 = (export_dir / "release" / "303" / "index.html").read_text("utf-8")
    assert "<script>alert" not in rel_303
    assert "&lt;script&gt;&quot;&amp; Album" in rel_303
    assert 'property="og:site_name" content="Shelf &quot;&lt;&amp;&quot;"' in rel_303
    assert 'property="og:title" content="Evil &lt;script&gt;&quot;&amp; Album"' in rel_303
    assert 'name="twitter:card" content="summary"' in rel_303
    assert 'property="og:image"' not in rel_303
    assert "/api/" not in rel_303


def test_showcase_api_endpoints(tmp_path: Path) -> None:
    store, _, dist_dir, export_dir = _seed_store(tmp_path)
    settings = Settings(
        data_dir=tmp_path / "data",
        db_path=tmp_path / "data" / "vinyl.db",
        static_dir=tmp_path / "missing-static",
        discogs_token=None,
        discogs_username=None,
        discogs_env_file=None,
        legacy_vinyl_dir=None,
        enable_scheduler=False,
        showcase_dist_dir=dist_dir,
        showcase_export_dir=export_dir,
        showcase_title="Public Shelf",
        showcase_public_url="https://showcase.example.com",
    )
    app = create_app(settings=settings, store=store)
    with TestClient(app) as client:
        st = client.get("/api/showcase/status")
        assert st.status_code == 200
        body = st.json()
        assert body["enabled"] is True
        assert body["record_count"] == 2
        assert body["stub_count"] == 2
        assert body["bundle_synced"] is True
        assert "showcase-site" not in json.dumps(body)

        rebuilt = client.post("/api/showcase/export")
        assert rebuilt.status_code == 200
        assert rebuilt.json()["record_count"] == 2
        assert (export_dir / "data" / "collection.json").is_file()

    # When disabled, POST returns 400
    disabled_settings = Settings(
        data_dir=tmp_path / "data",
        db_path=tmp_path / "data" / "vinyl.db",
        static_dir=tmp_path / "missing-static",
        discogs_token=None,
        discogs_username=None,
        discogs_env_file=None,
        legacy_vinyl_dir=None,
        enable_scheduler=False,
    )
    disabled_app = create_app(settings=disabled_settings, store=store)
    with TestClient(disabled_app) as client:
        assert client.get("/api/showcase/status").json()["enabled"] is False
        assert client.post("/api/showcase/export").status_code == 400


def _make_jpeg_bytes(size: int, color: tuple[int, int, int]) -> bytes:
    buf = io.BytesIO()
    img = Image.new("RGB", (size, size), color=color)
    img.save(buf, format="JPEG", quality=92)
    return buf.getvalue()


def test_showcase_true_palettes_and_thumbnails(tmp_path: Path) -> None:
    store, covers_dir, dist_dir, export_dir = _seed_store(tmp_path)
    data_dir = covers_dir.parent

    # Replace 101.jpg with a real >600px red JPEG and add a second local override (202)
    # without any row in cover_palettes or true_palettes_cache.json to test fallback extraction.
    (covers_dir / "101.jpg").write_bytes(_make_jpeg_bytes(700, (220, 40, 60)))
    (covers_dir / "202.jpg").write_bytes(_make_jpeg_bytes(640, (20, 140, 210)))
    override_202 = store.upsert_cover_override(
        202,
        source="itunes",
        source_url="https://example.invalid/hd-202.jpg",
        local_filename="202.jpg",
        content_type="image/jpeg",
        width=640,
        height=640,
    )
    override_101 = store.get_cover_override(101)
    assert override_101 is not None
    source_key_101, _ = effective_cover_url(
        101,
        "https://example.invalid/discogs-101.jpg",
        override_101,
    )
    assert source_key_101 is not None

    cache_path = data_dir / "true_palettes_cache.json"
    cache_payload = {
        "101": {
            "source_key": source_key_101,
            "raw_primary": "#cc2244",
            "raw_secondary": "#221118",
            "raw_accent": "#ff4466",
            "is_monochrome": False,
        }
    }
    cache_path.write_text(json.dumps(cache_payload), encoding="utf-8")
    before_cache = cache_path.read_text(encoding="utf-8")

    # Seed a stale thumbnail to verify pruning during export sync
    stale_thumb_dir = export_dir / "covers" / "thumbs"
    stale_thumb_dir.mkdir(parents=True)
    (stale_thumb_dir / "stale_w160.jpg").write_bytes(b"stale-thumb")

    payload, covers = build_showcase_payload(store, covers_dir=covers_dir, title="My Shelf")
    # covers_to_sync must keep ONLY top-level cover filenames
    assert sorted(covers.keys()) == ["101.jpg", "202.jpg"]
    # build_showcase_payload must NOT mutate true_palettes_cache.json
    assert cache_path.read_text(encoding="utf-8") == before_cache

    by_id = {item["release_id"]: item for item in payload["items"]}
    item_101 = by_id[101]
    item_202 = by_id[202]

    # 101 merges raw_* from cache while keeping ambient primary/secondary/accent intact
    assert item_101["cover_palette"] == {
        "primary": "#274e6c",
        "secondary": "#1a2836",
        "accent": "#d6a054",
        "is_monochrome": False,
        "raw_primary": "#cc2244",
        "raw_secondary": "#221118",
        "raw_accent": "#ff4466",
    }
    assert item_101["cover_image"].startswith("./covers/101.jpg?v=")
    assert item_101["cover_thumb_512"].startswith("./covers/thumbs/101_w512.jpg?v=")
    assert item_101["cover_thumb_160"].startswith("./covers/thumbs/101_w160.jpg?v=")

    # 202 uses in-memory fallback extraction from real local JPEG bytes
    assert item_202["cover_palette"] is not None
    assert item_202["cover_palette"]["raw_primary"].startswith("#")
    assert item_202["cover_palette"]["raw_accent"].startswith("#")
    assert item_202["cover_palette"]["primary"] == item_202["cover_palette"]["raw_primary"]
    assert item_202["cover_thumb_512"].startswith("./covers/thumbs/202_w512.jpg?v=")
    assert item_202["cover_thumb_160"].startswith("./covers/thumbs/202_w160.jpg?v=")

    # Mismatched source_key in cache must be ignored (falls back to live image extraction)
    cache_payload["101"]["source_key"] = "/api/covers/101/image?v=stale"
    cache_path.write_text(json.dumps(cache_payload), encoding="utf-8")
    payload_stale, _ = build_showcase_payload(store, covers_dir=covers_dir, title="My Shelf")
    stale_101 = next(i for i in payload_stale["items"] if i["release_id"] == 101)
    assert stale_101["cover_palette"]["raw_primary"] != "#cc2244"
    assert override_202["local_filename"] == "202.jpg"

    # Full export syncs thumbnails and prunes stale thumbnail files
    exporter = ShowcaseExporter(
        store,
        covers_dir=covers_dir,
        dist_dir=dist_dir,
        export_dir=export_dir,
        title="My Shelf",
    )
    status = exporter.export_now()
    assert status["cover_count"] == 2
    assert status["last_error"] is None
    assert (export_dir / "covers" / "thumbs" / "101_w160.jpg").is_file()
    assert (export_dir / "covers" / "thumbs" / "101_w512.jpg").is_file()
    assert (export_dir / "covers" / "thumbs" / "202_w160.jpg").is_file()
    assert (export_dir / "covers" / "thumbs" / "202_w512.jpg").is_file()
    assert not (export_dir / "covers" / "thumbs" / "stale_w160.jpg").exists()

    # Zero forbidden keys leaked on enriched payload
    forbidden_keys = {
        "purchase",
        "valuation",
        "lowest_price",
        "num_for_sale",
        "price_updated_at",
        "price_history",
        "receipts",
        "receipt_count",
        "notes",
        "notes_text",
        "edition_note",
        "rating",
        "date_added",
        "media_condition",
        "sleeve_condition",
        "folder_id",
        "instance_id",
        "community",
        "wantlist",
        "preorders",
        "retailers",
    }
    for item in payload["items"]:
        assert forbidden_keys.isdisjoint(item.keys())


def test_showcase_split_shelf_and_release_details_with_pruning(tmp_path: Path) -> None:
    store, covers_dir, dist_dir, export_dir = _seed_store(tmp_path)
    # Use a >1200px JPEG for 101 so cover_thumb_1200 is exercised too.
    (covers_dir / "101.jpg").write_bytes(_make_jpeg_bytes(1800, (180, 60, 40)))
    store.upsert_cover_override(
        101,
        source="itunes",
        source_url="https://example.invalid/hd-101.jpg",
        local_filename="101.jpg",
        content_type="image/jpeg",
        width=1800,
        height=1800,
    )

    # Seed stale release detail artifacts to verify atomic pruning.
    releases_dir = export_dir / "data" / "releases"
    releases_dir.mkdir(parents=True)
    stale_file = releases_dir / "999.json"
    stale_file.write_text('{"stale":true}', encoding="utf-8")
    stale_subdir = releases_dir / "old_dir"
    stale_subdir.mkdir()
    (stale_subdir / "junk.json").write_text("{}", encoding="utf-8")

    exporter = ShowcaseExporter(
        store,
        covers_dir=covers_dir,
        dist_dir=dist_dir,
        export_dir=export_dir,
        title="Split Shelf",
    )
    status = exporter.export_now()
    assert status["last_error"] is None
    assert status["record_count"] == 2

    collection_path = export_dir / "data" / "collection.json"
    shelf_path = export_dir / "data" / "shelf.json"
    detail_101_path = releases_dir / "101.json"
    detail_202_path = releases_dir / "202.json"

    assert collection_path.is_file()
    assert shelf_path.is_file()
    assert detail_101_path.is_file()
    assert detail_202_path.is_file()
    assert not stale_file.exists()
    assert not stale_subdir.exists()

    shelf_text = shelf_path.read_text("utf-8")
    detail_101_text = detail_101_path.read_text("utf-8")
    for text in (shelf_text, detail_101_text):
        assert "/api/" not in text
        for canary in ("987.65", "123.45", "CANARY_", "canary_receipt.pdf", "2026-06-06"):
            assert canary not in text

    shelf_payload = json.loads(shelf_text)
    collection_payload = json.loads(collection_path.read_text("utf-8"))
    detail_101 = json.loads(detail_101_text)
    detail_202 = json.loads(detail_202_path.read_text("utf-8"))

    assert shelf_payload["total_records"] == 2
    assert shelf_payload["total_discs"] == 3
    assert shelf_payload["facets"] == collection_payload["facets"]
    assert len(shelf_text.encode("utf-8")) < len(collection_path.read_bytes())

    detail_only_keys = {
        "tracklist",
        "videos",
        "inner_sleeves",
        "back_cover_image",
        "gatefold_image",
        "gatefold_center_image",
        "gatefold_right_image",
        "gatefold_panels",
        "media_art",
        "external_listen_url",
        "external_listen_label",
        "plex_url",
        "plex_app_url",
    }
    for shelf_item in shelf_payload["items"]:
        assert detail_only_keys.isdisjoint(shelf_item.keys())
        assert isinstance(shelf_item["track_titles"], list)

    shelf_101 = next(i for i in shelf_payload["items"] if i["release_id"] == 101)
    assert shelf_101["cover_thumb_1200"].startswith("./covers/thumbs/101_w1200.jpg?v=")
    thumb_1200 = export_dir / "covers" / "thumbs" / "101_w1200.jpg"
    assert thumb_1200.is_file()
    with Image.open(thumb_1200) as im1200:
        assert im1200.size == (1200, 1200)

    assert len(detail_101["tracklist"]) == 2
    assert detail_101["tracklist"][0]["title"] == "Opening"
    assert detail_101["videos"] == [{"title": "Trailer", "url": "https://example.invalid/video"}]
    assert len(detail_202["tracklist"]) == 1

    # Unchanged release detail file keeps its mtime on repeat export
    mtime_before = detail_101_path.stat().st_mtime_ns
    exporter.export_now()
    assert detail_101_path.stat().st_mtime_ns == mtime_before


def test_showcase_year_in_vinyl_sanitized_export_and_narrative_gate(tmp_path: Path) -> None:
    store, covers_dir, dist_dir, export_dir = _seed_store(tmp_path)
    # Add a 2025 release with an UNSAFE cached narrative (mentions spend/$)
    store.upsert_releases_bulk(
        [
            {
                "instance_id": 1003,
                "release_id": 303,
                "folder_id": 7,
                "date_added": "2025-07-14T00:00:00Z",
                "rating": 5,
                "title": "Past Era LP",
                "artists": ["Composer C"],
                "year": 2019,
                "genres": ["Electronic"],
                "styles": ["Ambient"],
                "labels": [{"name": "Warp", "catno": "WAP-303"}],
                "formats": [
                    {"name": "Vinyl", "qty": "1", "text": "Black", "descriptions": ["LP"]}
                ],
                "cover_image": "/api/covers/303/image",
                "thumb": "/api/covers/303/image",
                "lowest_price": 77.77,
                "num_for_sale": 0,
                "tracklist": [{"position": "A1", "title": "Drift", "duration": "4:00"}],
                "community": {"have": 50, "want": 180},
            }
        ]
    )
    store.upsert_purchase(
        303,
        price_usd=42.0,
        retailer="CANARY_SHOP_2025",
        purchase_date="2025-07-14",
        notes="CANARY_NOTE_2025",
    )
    store.upsert_cover_palette(
        303,
        source_key="303.jpg",
        primary="#c9535c",
        secondary="#201012",
        accent="#f0a0a0",
        is_monochrome=False,
    )
    # Safe narrative for 2026
    store.upsert_year_narrative(
        2026,
        "all",
        fingerprint="fp-2026",
        headline="Translucent Wax and Game Scores",
        summary="A crisp shelf year defined by numbered game soundtracks and clear sleeves.",
        highlights=["One numbered 2LP joined the collection."],
        model="secret/model-name",
    )
    # Unsafe narrative for 2025 (contains $ and spend)
    store.upsert_year_narrative(
        2025,
        "all",
        fingerprint="fp-2025",
        headline="Big Spend Year",
        summary="Spent $420 across two retailers.",
        highlights=["Strong market gain."],
        model="secret/model-name",
    )

    exporter = ShowcaseExporter(
        store,
        covers_dir=covers_dir,
        dist_dir=dist_dir,
        export_dir=export_dir,
        title="Year Showcase",
    )
    status = exporter.export_now()
    assert status["last_error"] is None

    year_path = export_dir / "data" / "year-in-vinyl.json"
    assert year_path.is_file()
    raw_text = year_path.read_text("utf-8")

    # Zero forbidden keys, paths, or canary values anywhere in exported year JSON
    for forbidden in (
        "ledger",
        "retailers",
        "preorders",
        "ratings",
        "price_usd",
        "market_value_usd",
        "gain_usd",
        "gain_pct",
        "spend_usd",
        "value_usd",
        "priced_count",
        "peak_spend_month",
        "wait_days",
        "used_fallback_date",
        "undated_count",
        "fallback_dated_count",
        "date_mode",
        "fingerprint",
        "llm_configured",
        "llm_model",
        "/api/",
        "987.65",
        "123.45",
        "77.77",
        "CANARY_",
        "secret/model-name",
        "Big Spend Year",
    ):
        assert forbidden not in raw_text, (
            f"Forbidden token leaked in year-in-vinyl.json: {forbidden}"
        )

    parsed = json.loads(raw_text)
    assert parsed["available_years"] == [2026, 2025]
    assert parsed["default_year"] == 2026

    y2026 = parsed["years"]["2026"]
    assert y2026["selected_year"] == 2026
    assert y2026["narrative"] is not None
    assert set(y2026["narrative"].keys()) == {"headline", "summary", "highlights", "created_at"}
    assert y2026["narrative"]["headline"] == "Translucent Wax and Game Scores"
    assert y2026["editions"]["lowest_numbered"]["edition_stamp"] == "#0042 / 1000"
    assert y2026["editions"]["lowest_numbered"]["cover_image"].startswith("./covers/")
    assert y2026["rarity"]["rarest_pickup"]["have"] == 999
    assert y2026["franchises"]["top_franchises"][0]["name"] == "Zebra Series"
    for month in y2026["months"]:
        assert set(month.keys()) == {"month", "label", "count", "discs"}

    y2025 = parsed["years"]["2025"]
    assert y2025["narrative"] is None
    assert y2025["rarity"]["off_market_count"] == 1
    # Any /api/ cover path on non-exported/fallback refs must be stripped to None
    assert y2025["first_pickup"]["cover_image"] is None


def test_showcase_release_stub_preserves_query_string_across_redirect(tmp_path: Path) -> None:
    store, covers_dir, dist_dir, export_dir = _seed_store(tmp_path)
    exporter = ShowcaseExporter(
        store,
        covers_dir=covers_dir,
        dist_dir=dist_dir,
        export_dir=export_dir,
        title="Public Shelf",
        public_url="https://showcase.example.com",
    )
    status = exporter.export_now()
    assert status["last_error"] is None

    for rid in (101, 202):
        stub_html = (export_dir / "release" / str(rid) / "index.html").read_text("utf-8")
        expected_script = (
            '<script>(function(){var p=location.pathname.replace('
            r'/\/release\/\d+\/?(?:index\.html)?$/,"/");'
            f'location.replace(p+"#/release/{rid}"+location.search);}})();</script>'
        )
        assert expected_script in stub_html

