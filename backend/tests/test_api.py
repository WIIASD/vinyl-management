from __future__ import annotations

from pathlib import Path

from fastapi.testclient import TestClient

from app.config import Settings
from app.db import VinylStore
from app.main import create_app
from app.services.discogs_client import DiscogsError


class MockDiscogs:
    is_configured = True

    def __init__(self) -> None:
        self.updated_instances: list[tuple] = []
        self.updated_fields: list[tuple] = []
        self.deleted_instances: list[tuple] = []
        self.deleted_wants: list[tuple] = []
        self.stats_price = 80.0
        self.stats_for_sale = 2

    async def update_instance(
        self, username, folder_id, release_id, instance_id, *, rating=None, new_folder_id=None
    ):
        self.updated_instances.append(
            (username, folder_id, release_id, instance_id, rating, new_folder_id)
        )

    async def update_custom_field(
        self, username, folder_id, release_id, instance_id, field_id, value
    ):
        self.updated_fields.append((username, folder_id, release_id, instance_id, field_id, value))

    async def delete_instance(self, username, folder_id, release_id, instance_id):
        self.deleted_instances.append((username, folder_id, release_id, instance_id))

    async def delete_wantlist_item(self, username, release_id):
        self.deleted_wants.append((username, release_id))

    async def get_collection_folders(self, username):
        return [
            {"id": 0, "name": "All", "count": 1},
            {"id": 1, "name": "Uncategorized", "count": 1},
        ]

    async def get_collection_fields(self, username):
        return []

    async def get_collection_releases(self, username):
        return []

    async def get_wantlist(self, username):
        return []

    async def get_collection_value(self, username):
        return {"minimum": 50.0, "median": 75.0, "maximum": 100.0}

    async def get_marketplace_stats(self, release_id, currency="USD", *, priority="high"):
        return {
            "lowest_price": self.stats_price,
            "num_for_sale": self.stats_for_sale,
            "blocked_from_sale": False,
        }

    async def get_release(self, release_id: int):
        if hasattr(self, "releases_map") and release_id in self.releases_map:
            return self.releases_map[release_id]
        raise DiscogsError(f"Release {release_id} not found", status_code=404)

    async def get_master(self, master_id: int):
        if hasattr(self, "masters_map") and master_id in self.masters_map:
            return self.masters_map[master_id]
        raise DiscogsError(f"Master {master_id} not found", status_code=404)


def _build_client(tmp_path: Path):
    store = VinylStore(tmp_path / "vinyl.db")
    store.upsert_release(
        {
            "instance_id": 1001,
            "release_id": 5001,
            "folder_id": 1,
            "date_added": "2026-10-01T00:00:00Z",
            "rating": 0,
            "title": "Nier Automata OST",
            "artists": ["Keiichi Okabe"],
            "year": 2025,
            "genres": ["Stage & Screen"],
            "styles": ["Video Game Music"],
            "labels": [{"name": "Square Enix", "catno": "SQEX-1"}],
            "formats": [{"name": "Vinyl", "qty": "2", "descriptions": ["LP", "Limited Edition"]}],
            "cover_image": "https://example.com/cover.jpg",
            "thumb": "https://example.com/thumb.jpg",
            "tracklist": [
                {"position": "A1", "title": "City Ruins", "duration": "4:00", "type": "track"}
            ],
            "identifiers": [],
            "community": {"have": 500, "want": 1200, "rating": 4.9},
            "videos": [],
            "notes": [{"field_id": 3, "value": "Laced. Total 85.00$"}],
            "lowest_price": 120.0,
            "num_for_sale": 3,
            "details_fetched_at": "2026-10-01T00:00:00Z",
            "synced_at": "2026-10-01T00:00:00Z",
        }
    )
    store.replace_wantlist(
        [
            {
                "want_id": 7001,
                "release_id": 7001,
                "date_added": "2025-01-01T00:00:00Z",
                "title": "Wanted OST",
                "artists": ["Yuki Kajiura"],
                "year": 2017,
                "genres": ["Stage & Screen"],
                "styles": ["Anison"],
                "labels": [],
                "formats": [],
            }
        ]
    )
    mock_discogs = MockDiscogs()
    settings = Settings(
        data_dir=tmp_path,
        db_path=tmp_path / "vinyl.db",
        static_dir=tmp_path / "nonexistent",
        discogs_token="fake-token",
        discogs_username="demo_user",
        discogs_env_file=None,
        legacy_vinyl_dir=None,
        enable_scheduler=False,
    )
    app = create_app(settings=settings, store=store, discogs_client=mock_discogs)
    return TestClient(app), mock_discogs


def test_full_api_lifecycle(tmp_path: Path):
    client, mock_discogs = _build_client(tmp_path)

    # Health & collection
    r = client.get("/api/health")
    assert r.status_code == 200
    assert r.json()["total_records"] == 1
    assert r.json()["discogs_configured"] is True

    col = client.get("/api/collection").json()
    assert col["total"] == 1
    assert col["items"][0]["purchase"] is None

    # Purchase inbox should surface release 5001 with parsed hint
    inbox = client.get("/api/purchases/inbox").json()
    assert len(inbox) == 1
    assert inbox[0]["hint"]["suggested_price_usd"] == 85.0
    assert inbox[0]["hint"]["suggested_retailer"] == "Laced Records"

    # Update purchase
    r = client.put(
        "/api/collection/5001/purchase",
        json={
            "price_usd": 85.0,
            "retailer": "Laced Records",
            "purchase_date": "2026-09-20",
            "notes": "Ordered",
        },
    )
    assert r.status_code == 200
    assert client.get("/api/purchases/inbox").json() == []

    # Detail & stats
    detail = client.get("/api/collection/5001").json()
    assert detail["valuation"]["gain_usd"] == 35.0

    stats = client.get("/api/stats").json()
    assert stats["total_cost_usd"] == 85.0
    assert stats["fallback_value_usd"] == 120.0

    # Discogs live edit (mocked)
    r = client.patch(
        "/api/collection/5001/discogs",
        json={
            "rating": 5,
            "media_condition": "Mint (M)",
            "sleeve_condition": "Near Mint (NM or M-)",
            "notes_text": "Mint copy",
        },
    )
    assert r.status_code == 200
    assert r.json()["rating"] == 5
    assert r.json()["media_condition"] == "Mint (M)"
    assert mock_discogs.updated_instances == [("demo_user", 1, 5001, 1001, 5, None)]
    assert len(mock_discogs.updated_fields) == 3

    # Preorder CRUD + order_type toggle + arrive
    po = client.post(
        "/api/preorders",
        json={
            "title": "Test Preorder",
            "price_usd": 55.0,
            "retailer": "Mondo",
            "order_date": "2026-08-01",
        },
    ).json()
    assert po["order_type"] == "order"
    assert client.get("/api/preorders").json()[0]["title"] == "Test Preorder"
    assert (
        client.patch(f"/api/preorders/{po['id']}", json={"order_type": "preorder"}).json()[
            "order_type"
        ]
        == "preorder"
    )
    assert (
        client.patch(f"/api/preorders/{po['id']}", json={"order_type": "order"}).json()[
            "order_type"
        ]
        == "order"
    )
    assert (
        client.patch(f"/api/preorders/{po['id']}", json={"order_type": "invalid"}).status_code
        == 422
    )
    r = client.post(
        f"/api/preorders/{po['id']}/arrive",
        json={"release_id": 5001, "price_usd": 59.0, "remove_preorder": True},
    )
    assert r.status_code == 200
    assert r.json()["price_usd"] == 59.0
    assert client.get("/api/preorders").json() == []

    # Unassigned CRUD + assign
    ua = client.post(
        "/api/unassigned",
        json={"title": "Unassigned Item", "price_usd": 42.0, "retailer": "Amazon"},
    ).json()
    r = client.post(f"/api/unassigned/{ua['id']}/assign", json={"release_id": 5001})
    assert r.status_code == 200
    assert r.json()["price_usd"] == 42.0
    assert client.get("/api/unassigned").json() == []

    # Wantlist monitor status, watch config, refresh & alert ack flow
    wl_status = client.get("/api/wantlist/status").json()
    assert wl_status["total_count"] == 1
    assert wl_status["priced_count"] == 0

    r = client.patch(
        "/api/wantlist/7001/watch",
        json={"priority": "high", "target_price_usd": 75.0, "notes": "NM+ with OBI"},
    )
    assert r.status_code == 200
    assert r.json()["priority"] == "high"
    assert r.json()["target_price_usd"] == 75.0

    # First check is silent baseline ($100)
    mock_discogs.stats_price = 100.0
    r = client.post("/api/wantlist/7001/refresh")
    assert r.status_code == 200
    assert r.json()["lowest_price"] == 100.0
    assert client.get("/api/wantlist/alerts").json() == []

    # Second check drops below target ($70 <= $75) -> target_hit alert (when restock-only is off)
    patch_r = client.patch("/api/settings", json={"wantlist_restock_only_alerts": False})
    assert patch_r.status_code == 200
    mock_discogs.stats_price = 70.0
    r = client.post("/api/wantlist/7001/refresh")
    assert r.status_code == 200
    assert r.json()["is_target_hit"] is True
    alerts = client.get("/api/wantlist/alerts?unacknowledged_only=true").json()
    assert len(alerts) == 1
    assert alerts[0]["alert_type"] == "target_hit"

    # Acknowledge single alert
    assert client.post(f"/api/wantlist/alerts/{alerts[0]['id']}/ack").status_code == 200
    assert client.get("/api/wantlist/alerts?unacknowledged_only=true").json() == []

    # Ack-all endpoint works cleanly
    assert client.post("/api/wantlist/alerts/ack-all").json() == {"acknowledged": 0}

    # Wantlist list & delete
    assert len(client.get("/api/wantlist").json()) == 1
    assert client.delete("/api/wantlist/7001").status_code == 204
    assert mock_discogs.deleted_wants == [("demo_user", 7001)]
    assert client.get("/api/wantlist").json() == []

    # Settings & exports
    r = client.patch(
        "/api/settings", json={"price_refresh_mode": "weekly", "fx_rates": {"CNY": 0.145}}
    )
    assert r.status_code == 200
    assert r.json()["price_refresh_mode"] == "weekly"
    assert r.json()["fx_rates"]["CNY"] == 0.145
    assert r.json()["fx_rates"]["JPY"] == 0.0068

    exp_json = client.get("/api/export/json")
    assert exp_json.status_code == 200
    assert "5001" in exp_json.json()["purchases_db"]

    exp_csv = client.get("/api/export/csv")
    assert exp_csv.status_code == 200
    assert "Nier Automata OST" in exp_csv.text

    # Delete release from Discogs (keep purchase record)
    assert client.delete("/api/collection/5001?delete_purchase=false").status_code == 204
    assert mock_discogs.deleted_instances == [("demo_user", 1, 5001, 1001)]
    assert client.get("/api/collection").json()["total"] == 0


def test_collection_api_returns_sort_names_for_collection_artists(tmp_path: Path):
    client, _ = _build_client(tmp_path)
    store = client.app.state.store
    store.upsert_musicbrainz_artist("Keiichi Okabe", "mb-ko", "Okabe, Keiichi")
    store.upsert_musicbrainz_artist("Departed Artist", "mb-da", "Artist, Departed")
    store.set_artist_website("Keiichi Okabe", "https://monaca.jp/")
    store.set_artist_website("Departed Artist", "https://departed.example/")

    col = client.get("/api/collection").json()

    assert col["artist_sort_names"] == {"Keiichi Okabe": "Okabe, Keiichi"}
    assert col["artist_websites"] == {"Keiichi Okabe": "https://monaca.jp/"}


def test_non_vinyl_releases_are_opt_in_and_never_in_pressing_breakdown(tmp_path: Path):
    client, _ = _build_client(tmp_path)
    store = client.app.state.store
    store.upsert_release(
        {
            "instance_id": 1002,
            "release_id": 5002,
            "folder_id": 1,
            "date_added": "2026-10-02T00:00:00Z",
            "title": "Nier Automata OST (CD)",
            "artists": ["Keiichi Okabe"],
            "formats": [{"name": "CD", "qty": "3", "descriptions": ["Album"]}],
        }
    )

    assert client.get("/api/settings").json()["show_non_vinyl"] is False
    col = client.get("/api/collection").json()
    assert [it["release_id"] for it in col["items"]] == [5001]
    assert client.get("/api/stats").json()["total_records"] == 1

    r = client.patch("/api/settings", json={"show_non_vinyl": True})
    assert r.status_code == 200
    assert r.json()["show_non_vinyl"] is True
    col = client.get("/api/collection").json()
    assert sorted(it["release_id"] for it in col["items"]) == [5001, 5002]
    stats = client.get("/api/stats").json()
    assert stats["total_records"] == 2
    breakdown = stats["pressing_breakdown"]
    assert breakdown["total_discs"] == 2
    assert [(b["label"], b["count"]) for b in breakdown["by_disc_config"]] == [("2×LP", 1)]


def test_archive_title_fallback_persistence_and_showcase_export(tmp_path: Path, monkeypatch):
    from app.auth import hash_password

    data_dir = tmp_path / "data"
    covers_dir = data_dir / "covers"
    dist_dir = tmp_path / "showcase-dist"
    export_dir = tmp_path / "showcase-site"
    covers_dir.mkdir(parents=True)
    (dist_dir / "assets").mkdir(parents=True)
    (dist_dir / "index.html").write_text("<html><title>Showcase</title></html>", "utf-8")

    store = VinylStore(data_dir / "vinyl.db")
    store.upsert_release(
        {
            "instance_id": 2001,
            "release_id": 6001,
            "folder_id": 1,
            "date_added": "2026-10-01T00:00:00Z",
            "title": "Test Album",
            "artists": ["Composer X"],
            "year": 2025,
            "genres": ["Soundtrack"],
            "styles": [],
            "labels": [],
            "formats": [{"name": "Vinyl", "qty": "1", "descriptions": ["LP"]}],
            "tracklist": [],
            "videos": [],
        }
    )

    # 1. Both DB and SHOWCASE_TITLE empty -> defaults to "Vinyl Archive"
    default_settings = Settings(
        data_dir=data_dir,
        db_path=data_dir / "vinyl.db",
        static_dir=tmp_path / "nonexistent",
        discogs_token=None,
        discogs_username="demo_user",
        discogs_env_file=None,
        legacy_vinyl_dir=None,
        enable_scheduler=False,
        showcase_title="",
    )
    default_app = create_app(settings=default_settings, store=store, discogs_client=MockDiscogs())
    with TestClient(default_app) as default_client:
        assert default_client.get("/api/settings").json()["archive_title"] == "Vinyl Archive"
        assert default_client.get("/api/auth/status").json()["archive_title"] == "Vinyl Archive"
        assert (
            default_client.get("/api/sync/status").json()["settings"]["archive_title"]
            == "Vinyl Archive"
        )

    # 2. SHOWCASE_TITLE set and DB empty -> falls back to env default
    env_settings = Settings(
        data_dir=data_dir,
        db_path=data_dir / "vinyl.db",
        static_dir=tmp_path / "nonexistent",
        discogs_token=None,
        discogs_username="demo_user",
        discogs_env_file=None,
        legacy_vinyl_dir=None,
        enable_scheduler=False,
        showcase_title="Env Shelf",
        showcase_dist_dir=dist_dir,
        showcase_export_dir=export_dir,
        showcase_public_url="https://showcase.example.com",
    )
    app = create_app(
        settings=env_settings,
        store=store,
        discogs_client=MockDiscogs(),
    )
    exporter = app.state.showcase_exporter
    schedule_calls = 0

    def _spy_schedule(delay_seconds: float = 2.0) -> None:
        nonlocal schedule_calls
        schedule_calls += 1

    monkeypatch.setattr(exporter, "schedule_export", _spy_schedule)
    with TestClient(app) as client:
        assert store.get_settings()["archive_title"] == ""
        assert client.get("/api/settings").json()["archive_title"] == "Env Shelf"
        assert client.get("/api/auth/status").json()["archive_title"] == "Env Shelf"

        # Unrelated setting update does NOT schedule export or shadow empty DB value
        r = client.patch("/api/settings", json={"price_floor_usd": 4.5})
        assert r.status_code == 200
        assert r.json()["archive_title"] == "Env Shelf"
        assert schedule_calls == 0
        assert store.get_settings()["archive_title"] == ""

        # Saving back the unchanged env default while DB is empty still does NOT shadow it
        r = client.patch("/api/settings", json={"archive_title": "Env Shelf", "price_floor_usd": 5})
        assert r.status_code == 200
        assert r.json()["archive_title"] == "Env Shelf"
        assert schedule_calls == 0
        assert store.get_settings()["archive_title"] == ""

        # Custom title is trimmed/collapsed, persisted, returned, triggers export, and exported
        r = client.patch("/api/settings", json={"archive_title": "  My   Vinyl\nRoom  "})
        assert r.status_code == 200
        assert r.json()["archive_title"] == "My Vinyl Room"
        assert schedule_calls == 1
        assert store.get_settings()["archive_title"] == "My Vinyl Room"
        assert client.get("/api/settings").json()["archive_title"] == "My Vinyl Room"
        assert client.get("/api/auth/status").json()["archive_title"] == "My Vinyl Room"
        assert (
            client.get("/api/sync/status").json()["settings"]["archive_title"] == "My Vinyl Room"
        )

        exporter.export_now()
        import json

        payload = json.loads((export_dir / "data" / "collection.json").read_text("utf-8"))
        assert payload["title"] == "My Vinyl Room"
        stub = (export_dir / "release" / "6001" / "index.html").read_text("utf-8")
        assert "<title>Test Album — Composer X | My Vinyl Room</title>" in stub
        assert 'property="og:site_name" content="My Vinyl Room"' in stub

        # Clearing resets back to SHOWCASE_TITLE fallback and triggers export
        r = client.patch("/api/settings", json={"archive_title": "   "})
        assert r.status_code == 200
        assert r.json()["archive_title"] == "Env Shelf"
        assert schedule_calls == 2
        assert store.get_settings()["archive_title"] == ""
        assert client.get("/api/auth/status").json()["archive_title"] == "Env Shelf"

    # 3. Auth enabled branches (unauthenticated status + login) include resolved title
    store.update_settings({"archive_title": "Auth Room"})
    pw_hash = hash_password("pass-1234", iterations=10_000)
    auth_settings = Settings(
        data_dir=data_dir,
        db_path=data_dir / "vinyl.db",
        static_dir=tmp_path / "nonexistent",
        discogs_token=None,
        discogs_username="demo_user",
        discogs_env_file=None,
        legacy_vinyl_dir=None,
        enable_scheduler=False,
        auth_username="admin",
        auth_password_hash=pw_hash,
    )
    auth_app = create_app(settings=auth_settings, store=store, discogs_client=MockDiscogs())
    with TestClient(auth_app) as auth_client:
        assert auth_client.get("/api/auth/status").json()["archive_title"] == "Auth Room"
        login_res = auth_client.post(
            "/api/auth/login", json={"username": "admin", "password": "pass-1234"}
        )
        assert login_res.status_code == 200
        assert login_res.json()["archive_title"] == "Auth Room"


def test_sandbox_discogs_lookup_read_only(tmp_path: Path):
    client, mock_discogs = _build_client(tmp_path)
    sample_release = {
        "id": 13803602,
        "title": "Celeste Piano Collections",
        "artists": [{"name": "Lena Raine"}],
        "year": 2019,
        "genres": ["Stage & Screen"],
        "styles": ["Soundtrack"],
        "labels": [{"name": "Materia Collective", "catno": "MCCD-001"}],
        "formats": [
            {"name": "CD", "qty": "2", "text": "Digipak", "descriptions": ["Album", "Digipak"]}
        ],
        "images": [
            {
                "type": "secondary",
                "uri": "https://i.discogs.com/secondary.jpg",
                "uri150": "https://i.discogs.com/secondary-150.jpg",
            },
            {
                "type": "primary",
                "uri": "https://i.discogs.com/primary.jpg",
                "uri150": "https://i.discogs.com/primary-150.jpg",
            },
        ],
        "thumb": "https://i.discogs.com/thumb.jpg",
        "master_id": 42,
        "lowest_price": 24.5,
        "num_for_sale": 7,
        "tracklist": [
            {"position": "1-1", "title": "First Steps", "duration": "3:12", "type_": "track"},
            {"position": "2-1", "title": "Resurrections", "duration": "4:20", "type_": "track"},
        ],
        "identifiers": [{"type": "Barcode", "value": "123456"}],
        "community": {"have": 400, "want": 900, "rating": {"average": 4.85}},
        "videos": [{"title": "Preview", "uri": "https://www.youtube.com/watch?v=abc"}],
    }
    mock_discogs.releases_map = {13803602: sample_release}
    mock_discogs.masters_map = {
        42: {"id": 42, "main_release": 13803602},
        99: {"id": 99},
    }

    before_count = client.get("/api/health").json()["total_records"]
    assert before_count == 1

    valid_refs = [
        "https://www.discogs.com/release/13803602-Lena-Raine-Celeste-Piano-Collections?utm_source=test",
        "https://www.discogs.com/zh/release/13803602-Artist-Title",
        "https://www.discogs.com/sell/release/13803602?ev=rb",
        "https://www.discogs.com/master/42-Celeste-Piano-Collections",
        "13803602",
        "[r13803602]",
        "[m42]",
    ]
    for ref in valid_refs:
        resp = client.get("/api/collection/sandbox/discogs", params={"ref": ref})
        assert resp.status_code == 200, (
            f"Expected 200 for {ref}, got {resp.status_code}: {resp.text}"
        )
        data = resp.json()
        assert data["release_id"] == 13803602
        assert data["instance_id"] == 13803602
        assert data["folder_id"] == 0
        assert data["date_added"] is None
        assert data["rating"] == 0
        assert data["title"] == "Celeste Piano Collections"
        assert data["artists"] == ["Lena Raine"]
        assert data["cover_image"] == "https://i.discogs.com/primary.jpg"
        assert data["discogs_cover_image"] == "https://i.discogs.com/primary.jpg"
        assert data["cover_source"] == "discogs"
        assert data["thumb"] == "https://i.discogs.com/thumb.jpg"
        assert data["master_id"] == 42
        assert data["formats"][0]["qty"] == "2"
        assert data["track_titles"] == ["First Steps", "Resurrections"]
        assert data["tracklist"][0]["type"] == "track"
        assert data["community"]["rating"] == 4.85
        assert data["videos"][0]["url"] == "https://www.youtube.com/watch?v=abc"
        assert data["valuation"]["fallback_value"] == 24.5
        assert data["price_history"] == []
        assert data["receipts"] == []

    # Invalid references rejected cleanly (SSRF-safe)
    for bad_ref in [
        "https://evil.example/release/123",
        "https://discogs.com.evil.example/release/123",
        "not-a-discogs-ref",
        "0",
        "[r13803602",
    ]:
        resp = client.get("/api/collection/sandbox/discogs", params={"ref": bad_ref})
        assert resp.status_code == 422, f"Expected 422 for {bad_ref}, got {resp.status_code}"

    # Discogs 404 & master without main_release
    assert (
        client.get("/api/collection/sandbox/discogs", params={"ref": "99999999"}).status_code == 404
    )
    assert client.get("/api/collection/sandbox/discogs", params={"ref": "[m99]"}).status_code == 404

    # Missing Discogs token returns 503
    mock_discogs.is_configured = False
    assert (
        client.get("/api/collection/sandbox/discogs", params={"ref": "13803602"}).status_code == 503
    )

    # Zero SQLite writes
    after_count = client.get("/api/health").json()["total_records"]
    assert after_count == before_count
    assert client.get("/api/collection").json()["total"] == 1
    assert client.get("/api/collection/13803602").status_code == 404
