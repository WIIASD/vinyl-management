from __future__ import annotations

import json
from pathlib import Path

from fastapi.testclient import TestClient

from app.config import Settings
from app.db import VinylStore
from app.main import create_app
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
