from __future__ import annotations

from pathlib import Path

from fastapi.testclient import TestClient

from app.config import Settings
from app.db import VinylStore
from app.main import create_app
from app.services.discogs_client import DiscogsError


class FakeDiscogs:
    def __init__(self, *, configured: bool = True) -> None:
        self.is_configured = configured
        self.releases_map: dict[int, dict] = {}
        self.search_items: list[dict] = []
        self.added_to_collection: list[tuple[str, int, int]] = []
        self.deleted_wants: list[tuple[str, int]] = []
        self.fail_get_release_ids: set[int] = set()
        self.fail_delete_want_ids: set[int] = set()
        self.next_instance_id = 9001

    async def get_release(self, release_id: int) -> dict:
        if release_id in self.fail_get_release_ids:
            raise DiscogsError("Temporary Discogs timeout", status_code=502)
        if release_id in self.releases_map:
            return self.releases_map[release_id]
        raise DiscogsError(f"Release {release_id} not found", status_code=404)

    async def search_releases(self, query: str, *, per_page: int = 12) -> list[dict]:
        return self.search_items[:per_page]

    async def add_to_collection(self, username: str, folder_id: int, release_id: int) -> dict:
        self.added_to_collection.append((username, folder_id, release_id))
        iid = self.next_instance_id
        self.next_instance_id += 1
        return {"instance_id": iid, "resource_url": f"https://api.discogs.com/r/{iid}"}

    async def delete_wantlist_item(self, username: str, release_id: int) -> None:
        if release_id in self.fail_delete_want_ids:
            raise DiscogsError("Wantlist delete failed", status_code=500)
        self.deleted_wants.append((username, release_id))

    async def get_collection_folders(self, username: str) -> list[dict]:
        return [
            {"id": 0, "name": "All", "count": 1},
            {"id": 1, "name": "Uncategorized", "count": 1},
            {"id": 2, "name": "Soundtracks", "count": 0},
        ]

    async def get_collection_fields(self, username: str) -> list[dict]:
        return []

    async def get_collection_releases(self, username: str) -> list[dict]:
        return []

    async def get_wantlist(self, username: str) -> list[dict]:
        return []

    async def get_collection_value(self, username: str) -> dict:
        return {"minimum": None, "median": None, "maximum": None}


def _make_client(tmp_path: Path, *, configured: bool = True):
    store = VinylStore(tmp_path / "vinyl.db")
    store.upsert_release(
        {
            "instance_id": 1001,
            "release_id": 5001,
            "folder_id": 1,
            "date_added": "2026-10-01T00:00:00Z",
            "rating": 0,
            "title": "Existing Shelf LP",
            "artists": ["Shelf Artist"],
            "year": 2024,
            "genres": ["Electronic"],
            "styles": ["Ambient"],
            "labels": [{"name": "Test Label", "catno": "TL-001"}],
            "formats": [{"name": "Vinyl", "qty": "2", "descriptions": ["LP", "Limited Edition"]}],
            "cover_image": "https://i.discogs.com/existing.jpg",
            "thumb": "https://i.discogs.com/existing-thumb.jpg",
        }
    )
    store.replace_wantlist(
        [
            {
                "want_id": 8001,
                "release_id": 7001,
                "date_added": "2026-10-02T00:00:00Z",
                "title": "Wanted Soundtrack LP",
                "artists": ["Composer A"],
                "year": 2025,
                "genres": ["Stage & Screen"],
                "styles": ["Soundtrack"],
                "labels": [{"name": "OST Records", "catno": "OST-77"}],
                "formats": [{"name": "Vinyl", "qty": "2", "descriptions": ["LP", "Gatefold"]}],
                "cover_image": "https://i.discogs.com/wanted.jpg",
                "thumb": "https://i.discogs.com/wanted-thumb.jpg",
                "synced_at": "2026-10-02T00:00:00Z",
            }
        ]
    )
    discogs = FakeDiscogs(configured=configured)
    discogs.releases_map[34441960] = {
        "id": 34441960,
        "title": "Pressed Order OST",
        "artists": [{"name": "Composer B (2)"}],
        "year": 2026,
        "genres": ["Stage & Screen"],
        "styles": ["Video Game Music"],
        "labels": [{"name": "Mondo", "catno": "MOND-999"}],
        "formats": [{"name": "Vinyl", "qty": "2", "descriptions": ["LP", "Colored"]}],
        "images": [
            {
                "type": "primary",
                "uri": "https://i.discogs.com/pressed.jpg",
                "uri150": "https://i.discogs.com/pressed-150.jpg",
            }
        ],
        "thumb": "https://i.discogs.com/pressed-thumb.jpg",
        "master_id": 12345,
        "tracklist": [
            {"position": "A1", "title": "Opening", "duration": "3:20", "type_": "track"}
        ],
        "identifiers": [{"type": "Barcode", "value": "999888"}],
        "community": {"have": 100, "want": 250, "rating": {"average": 4.7}},
        "videos": [{"title": "Trailer", "uri": "https://www.youtube.com/watch?v=xyz"}],
        "lowest_price": 45.0,
        "num_for_sale": 3,
    }
    discogs.releases_map[7001] = {
        "id": 7001,
        "title": "Wanted Soundtrack LP",
        "artists": [{"name": "Composer A"}],
        "year": 2025,
        "genres": ["Stage & Screen"],
        "styles": ["Soundtrack"],
        "labels": [{"name": "OST Records", "catno": "OST-77"}],
        "formats": [{"name": "Vinyl", "qty": "2", "descriptions": ["LP", "Gatefold"]}],
        "images": [
            {
                "type": "primary",
                "uri": "https://i.discogs.com/wanted.jpg",
                "uri150": "https://i.discogs.com/wanted-150.jpg",
            }
        ],
        "thumb": "https://i.discogs.com/wanted-thumb.jpg",
        "tracklist": [{"position": "A1", "title": "Theme", "duration": "4:00", "type_": "track"}],
        "identifiers": [],
        "community": {"have": 50, "want": 300, "rating": {"average": 4.9}},
        "videos": [],
    }
    discogs.search_items = [
        {
            "release_id": 5001,
            "title": "Shelf Artist - Existing Shelf LP",
            "year": 2024,
            "thumb": "https://i.discogs.com/existing-thumb.jpg",
            "cover_image": "https://i.discogs.com/existing.jpg",
            "format_summary": "Vinyl · LP",
            "catno": "TL-001",
            "label": "Test Label",
            "country": "US",
        },
        {
            "release_id": 7001,
            "title": "Composer A - Wanted Soundtrack LP",
            "year": 2025,
            "thumb": "https://i.discogs.com/wanted-thumb.jpg",
            "cover_image": "https://i.discogs.com/wanted.jpg",
            "format_summary": "2xLP · Gatefold",
            "catno": "OST-77",
            "label": "OST Records",
            "country": "Japan",
        },
    ]

    settings = Settings(
        data_dir=tmp_path / "data",
        db_path=tmp_path / "vinyl.db",
        static_dir=tmp_path / "nonexistent",
        discogs_token="tok" if configured else None,
        discogs_username="demo_user",
        discogs_env_file=None,
        legacy_vinyl_dir=None,
        enable_scheduler=False,
    )
    app = create_app(settings=settings, store=store, discogs_client=discogs)
    return TestClient(app), store, discogs


def test_lookup_parses_urls_and_rejects_masters(tmp_path: Path):
    client, _, _ = _make_client(tmp_path)

    for ref in (
        "34441960",
        "https://www.discogs.com/release/34441960-Composer-B-Pressed-Order-OST",
        "https://www.discogs.com/en/release/34441960-Pressed?utm_source=test",
    ):
        r = client.get("/api/purchases/discogs/lookup", params={"q": ref})
        assert r.status_code == 200, f"{ref} -> {r.status_code} {r.text}"
        data = r.json()
        assert data["release_id"] == 34441960
        assert data["title"] == "Pressed Order OST"
        assert data["artists"] == ["Composer B"]
        assert data["catno"] == "MOND-999"
        assert data["label"] == "Mondo"
        assert data["in_collection"] is False
        assert data["in_wantlist"] is False

    # Master URL rejected with 400 and helpful message
    r_master = client.get(
        "/api/purchases/discogs/lookup",
        params={"q": "https://www.discogs.com/master/12345-Some-Album"},
    )
    assert r_master.status_code == 400
    assert "Master" in r_master.json()["detail"]

    # Invalid input rejected with 400
    assert client.get("/api/purchases/discogs/lookup", params={"q": "not-a-url"}).status_code == 400

    # Local annotation flags
    assert (
        client.get("/api/purchases/discogs/lookup", params={"q": "7001"}).json()["in_wantlist"]
        is True
    )
    assert (
        client.get("/api/purchases/discogs/lookup", params={"q": "5001"}).json()["in_collection"]
        is True
    )


def test_lookup_and_search_unconfigured_fallback(tmp_path: Path):
    client, _, _ = _make_client(tmp_path, configured=False)

    # Local wantlist fallback works even when Discogs token is unconfigured
    r_local = client.get("/api/purchases/discogs/lookup", params={"q": "7001"})
    assert r_local.status_code == 200
    assert r_local.json()["title"] == "Wanted Soundtrack LP"
    assert r_local.json()["in_wantlist"] is True

    # Absent locally + unconfigured -> 503
    assert client.get("/api/purchases/discogs/lookup", params={"q": "34441960"}).status_code == 503

    # Search unconfigured -> 503
    assert (
        client.get("/api/purchases/discogs/search", params={"q": "soundtrack"}).status_code == 503
    )


def test_search_annotates_collection_and_wantlist_and_validates_query(tmp_path: Path):
    client, _, _ = _make_client(tmp_path)

    assert client.get("/api/purchases/discogs/search", params={"q": "a"}).status_code == 400

    r = client.get("/api/purchases/discogs/search", params={"q": "OST"})
    assert r.status_code == 200
    results = r.json()
    assert len(results) == 2
    assert results[0]["release_id"] == 5001
    assert results[0]["in_collection"] is True
    assert results[0]["in_wantlist"] is False
    assert results[1]["release_id"] == 7001
    assert results[1]["in_collection"] is False
    assert results[1]["in_wantlist"] is True


def test_link_unlink_and_meta_persistence(tmp_path: Path):
    client, store, _ = _make_client(tmp_path)

    po = client.post(
        "/api/preorders",
        json={
            "title": "My Preorder",
            "price_usd": 52.0,
            "retailer": "Mondo",
            "order_date": "2026-10-10",
            "order_type": "preorder",
        },
    ).json()
    assert po["linked_release_id"] is None
    assert po["linked_release"] is None

    # Link via URL
    r_link = client.post(
        f"/api/preorders/{po['id']}/link",
        json={"url_or_id": "https://www.discogs.com/release/34441960-Pressed-Order-OST"},
    )
    assert r_link.status_code == 200
    linked = r_link.json()
    assert linked["linked_release_id"] == 34441960
    assert linked["linked_release"]["title"] == "Pressed Order OST"
    assert linked["linked_release"]["catno"] == "MOND-999"
    assert linked["linked_release"]["in_collection"] is False

    # Persists on GET /api/preorders
    listed = client.get("/api/preorders").json()
    assert listed[0]["linked_release"]["title"] == "Pressed Order OST"

    # Unlink clears both linked_release_id and linked_release_meta_json
    r_unlink = client.post(f"/api/preorders/{po['id']}/link", json={})
    assert r_unlink.status_code == 200
    assert r_unlink.json()["linked_release_id"] is None
    assert r_unlink.json()["linked_release"] is None
    raw = store.get_preorder(po["id"])
    assert raw is not None
    assert raw["linked_release_id"] is None
    assert raw["linked_release_meta"] is None


def test_arrive_add_to_discogs_carries_receipt_and_removes_wantlist(tmp_path: Path):
    client, store, discogs = _make_client(tmp_path)

    receipt = store.get_or_create_purchase_receipt(
        sha256="abc123",
        filename="receipt.png",
        content_type="image/png",
        file_ext=".png",
        local_filename="receipt.png",
        byte_size=123,
    )
    po = client.post(
        "/api/preorders",
        json={
            "title": "Wanted Soundtrack LP",
            "price_usd": 64.5,
            "retailer": "CDJapan",
            "order_date": "2026-10-05",
            "order_number": "ORD-77",
            "receipt_id": receipt["id"],
            "order_type": "preorder",
            "linked_release_id": 7001,
            "linked_release_meta": {"release_id": 7001, "title": "Wanted Soundtrack LP"},
        },
    ).json()

    r = client.post(
        f"/api/preorders/{po['id']}/arrive",
        json={
            "add_to_discogs": True,
            "folder_id": 2,
            "remove_from_wantlist": True,
        },
    )
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["added_to_discogs"] is True
    assert body["discogs_instance_id"] == 9001
    assert body["removed_from_wantlist"] is True
    assert body["warnings"] == []
    assert body["release_id"] == 7001
    assert body["price_usd"] == 64.5

    assert discogs.added_to_collection == [("demo_user", 2, 7001)]
    assert discogs.deleted_wants == [("demo_user", 7001)]
    assert store.get_release_by_id(7001) is not None
    assert store.get_release_by_id(7001)["folder_id"] == 2
    assert store.get_wantlist_item(7001) is None
    assert len(store.list_release_receipts(7001)) == 1
    assert store.get_preorder(po["id"])["status"] == "arrived"


def test_arrive_duplicate_guard_and_allow_duplicate(tmp_path: Path):
    client, _, discogs = _make_client(tmp_path)

    po = client.post(
        "/api/preorders",
        json={
            "title": "Second Copy",
            "price_usd": 35.0,
            "retailer": "Bandcamp",
            "linked_release_id": 5001,
        },
    ).json()

    # Duplicate guard rejects 409 without allow_duplicate
    r_conflict = client.post(
        f"/api/preorders/{po['id']}/arrive",
        json={"add_to_discogs": True, "folder_id": 1},
    )
    assert r_conflict.status_code == 409
    assert discogs.added_to_collection == []

    # Opt-in allow_duplicate=True succeeds
    r_ok = client.post(
        f"/api/preorders/{po['id']}/arrive",
        json={"add_to_discogs": True, "folder_id": 1, "allow_duplicate": True},
    )
    assert r_ok.status_code == 200
    assert r_ok.json()["added_to_discogs"] is True
    assert discogs.added_to_collection == [("demo_user", 1, 5001)]


def test_arrive_non_fatal_warnings_on_get_release_and_wantlist_errors(tmp_path: Path):
    client, store, discogs = _make_client(tmp_path)
    discogs.fail_get_release_ids.add(7001)
    discogs.fail_delete_want_ids.add(7001)

    po = client.post(
        "/api/preorders",
        json={
            "title": "Wanted Soundtrack LP",
            "price_usd": 49.0,
            "retailer": "Mondo",
            "linked_release_id": 7001,
            "linked_release_meta": {
                "release_id": 7001,
                "title": "Wanted Soundtrack LP",
                "artists": ["Composer A"],
                "year": 2025,
                "label": "OST Records",
                "catno": "OST-77",
            },
        },
    ).json()

    r = client.post(
        f"/api/preorders/{po['id']}/arrive",
        json={"add_to_discogs": True, "folder_id": 1, "remove_from_wantlist": True},
    )
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["added_to_discogs"] is True
    assert body["removed_from_wantlist"] is False
    assert len(body["warnings"]) == 2
    assert store.get_release_by_id(7001) is not None
    assert store.get_release_by_id(7001)["title"] == "Wanted Soundtrack LP"
