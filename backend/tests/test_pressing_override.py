from __future__ import annotations

from pathlib import Path

from fastapi.testclient import TestClient

from app.config import Settings
from app.db import VinylStore
from app.main import create_app


class DummyDiscogs:
    is_configured = False


def _build_client(tmp_path: Path) -> tuple[TestClient, VinylStore]:
    store = VinylStore(tmp_path / "vinyl.db")
    store.upsert_release(
        {
            "instance_id": 2001,
            "release_id": 9001,
            "folder_id": 1,
            "date_added": "2026-11-01T00:00:00Z",
            "rating": 0,
            "title": "Sample OST",
            "artists": ["Demo Composer"],
            "year": 2024,
            "genres": ["Stage & Screen"],
            "styles": ["Soundtrack"],
            "labels": [{"name": "Demo Label", "catno": "DEMO-01"}],
            "formats": [{"name": "Vinyl", "qty": "1", "text": "", "descriptions": ["LP"]}],
            "cover_image": None,
            "thumb": None,
            "tracklist": [],
            "identifiers": [],
            "community": {"have": 100, "want": 250, "rating": 4.5},
            "videos": [],
            "notes": [],
            "lowest_price": 50.0,
            "num_for_sale": 2,
            "details_fetched_at": "2026-11-01T00:00:00Z",
            "synced_at": "2026-11-01T00:00:00Z",
        }
    )
    settings = Settings(
        data_dir=tmp_path,
        db_path=tmp_path / "vinyl.db",
        static_dir=tmp_path / "nonexistent",
        discogs_token="",
        discogs_username="",
        discogs_env_file=None,
        legacy_vinyl_dir=None,
        enable_scheduler=False,
    )
    app = create_app(settings=settings, store=store, discogs_client=DummyDiscogs())
    return TestClient(app), store


def test_pressing_override_store_persistence(tmp_path: Path):
    store = VinylStore(tmp_path / "store.db")
    assert store.get_pressing_override(9001) is None
    assert store.list_pressing_overrides() == {}
    assert store.delete_pressing_override(9001) is False

    saved = store.upsert_pressing_override(
        9001,
        "2lp",
        [
            {
                "label": "Emerald Smoke",
                "finish": "smoke",
                "base": "#2d6e45",
                "secondary": "#0f1115",
                "tertiary": "#2c313a",
                "label_color": "#d4b47c",
            },
            {
                "label": "Clear Oil",
                "finish": "liquid",
                "base": "#c4c9cf",
                "secondary": "#121418",
                "tertiary": "#3e4552",
                "label_color": None,
            },
        ],
    )
    assert saved["release_id"] == 9001
    assert saved["packaging"] == "2lp"
    assert len(saved["discs"]) == 2
    assert saved["updated_at"]

    # Re-open SQLite file to verify persistence
    reopened = VinylStore(tmp_path / "store.db")
    fetched = reopened.get_pressing_override(9001)
    assert fetched is not None
    assert fetched["discs"][0]["finish"] == "smoke"
    assert fetched["discs"][1]["finish"] == "liquid"
    assert 9001 in reopened.list_pressing_overrides()

    assert reopened.delete_pressing_override(9001) is True
    assert reopened.delete_pressing_override(9001) is False
    assert reopened.get_pressing_override(9001) is None


def test_pressing_override_api_lifecycle_and_validation(tmp_path: Path):
    client, _store = _build_client(tmp_path)

    # Missing release -> 404 across GET/PUT/DELETE
    assert client.get("/api/collection/999999/pressing").status_code == 404
    assert (
        client.put(
            "/api/collection/999999/pressing",
            json={
                "packaging": "1lp",
                "discs": [
                    {
                        "label": "Red",
                        "finish": "solid",
                        "base": "#a82d31",
                        "secondary": "#dc625e",
                    }
                ],
            },
        ).status_code
        == 404
    )
    assert client.delete("/api/collection/999999/pressing").status_code == 404

    # Initially empty override
    initial = client.get("/api/collection/9001/pressing")
    assert initial.status_code == 200
    assert initial.json() == {"release_id": 9001, "override": None}

    # Collection & detail include null override
    col = client.get("/api/collection").json()
    assert col["items"][0]["pressing_override"] is None
    detail = client.get("/api/collection/9001").json()
    assert detail["pressing_override"] is None

    # 422 validation checks: invalid hex, invalid finish, empty discs, >8 discs
    bad_hex = client.put(
        "/api/collection/9001/pressing",
        json={
            "packaging": "1lp",
            "discs": [{"label": "Bad", "finish": "solid", "base": "red", "secondary": "#dc625e"}],
        },
    )
    assert bad_hex.status_code == 422

    bad_opt_hex = client.put(
        "/api/collection/9001/pressing",
        json={
            "packaging": "1lp",
            "discs": [
                {
                    "label": "BadOpt",
                    "finish": "splatter",
                    "base": "#111111",
                    "secondary": "#eeeeee",
                    "tertiary": "#12345",
                }
            ],
        },
    )
    assert bad_opt_hex.status_code == 422

    bad_finish = client.put(
        "/api/collection/9001/pressing",
        json={
            "packaging": "1lp",
            "discs": [
                {
                    "label": "Bad",
                    "finish": "sparkle",
                    "base": "#111111",
                    "secondary": "#222222",
                }
            ],
        },
    )
    assert bad_finish.status_code == 422

    empty_discs = client.put(
        "/api/collection/9001/pressing",
        json={"packaging": "1lp", "discs": []},
    )
    assert empty_discs.status_code == 422

    too_many = client.put(
        "/api/collection/9001/pressing",
        json={
            "packaging": "boxset",
            "discs": [
                {"label": f"D{i}", "finish": "solid", "base": "#111111", "secondary": "#222222"}
                for i in range(9)
            ],
        },
    )
    assert too_many.status_code == 422

    # Save valid override (uppercase hex normalized to lowercase, label trimmed)
    saved_res = client.put(
        "/api/collection/9001/pressing",
        json={
            "packaging": "2lp",
            "discs": [
                {
                    "label": "  Green Smoke  ",
                    "finish": "smoke",
                    "base": "#2D6E45",
                    "secondary": "#0F1115",
                    "tertiary": "#2C313A",
                    "label_color": "#D4B47C",
                },
                {
                    "label": "Oil Liquid",
                    "finish": "liquid",
                    "base": "#C4C9CF",
                    "secondary": "#121418",
                    "tertiary": "#3E4552",
                    "label_color": "",
                },
            ],
        },
    )
    assert saved_res.status_code == 200
    body = saved_res.json()
    assert body["release_id"] == 9001
    ov = body["override"]
    assert ov is not None
    assert ov["packaging"] == "2lp"
    assert ov["discs"][0]["label"] == "Green Smoke"
    assert ov["discs"][0]["base"] == "#2d6e45"
    assert ov["discs"][0]["label_color"] == "#d4b47c"
    assert ov["discs"][1]["finish"] == "liquid"
    assert ov["discs"][1]["label_color"] is None

    # Included in GET pressing, GET collection, and GET detail
    get_res = client.get("/api/collection/9001/pressing").json()
    assert get_res["override"]["packaging"] == "2lp"
    col_ov = client.get("/api/collection").json()["items"][0]["pressing_override"]
    assert col_ov["discs"][0]["finish"] == "smoke"
    detail_ov = client.get("/api/collection/9001").json()["pressing_override"]
    assert detail_ov["discs"][1]["finish"] == "liquid"

    # Update existing override cleanly
    upd_res = client.put(
        "/api/collection/9001/pressing",
        json={
            "packaging": None,
            "discs": [
                {
                    "label": "Gold Metallic",
                    "finish": "metallic",
                    "base": "#b38d38",
                    "secondary": "#e6c970",
                }
            ],
        },
    )
    assert upd_res.status_code == 200
    assert upd_res.json()["override"]["packaging"] is None
    assert len(upd_res.json()["override"]["discs"]) == 1

    # Picture disc finish is accepted and persisted
    pic_res = client.put(
        "/api/collection/9001/pressing",
        json={
            "packaging": "1lp",
            "discs": [
                {
                    "label": "Picture Disc",
                    "finish": "picture",
                    "base": "#d8d4cc",
                    "secondary": "#23252b",
                }
            ],
        },
    )
    assert pic_res.status_code == 200
    assert pic_res.json()["override"]["discs"][0]["finish"] == "picture"
    pic_fetched = client.get("/api/collection/9001/pressing").json()["override"]
    assert pic_fetched["discs"][0]["finish"] == "picture"

    # DELETE resets cleanly back to Discogs fallback (idempotent)
    del_res = client.delete("/api/collection/9001/pressing")
    assert del_res.status_code == 200
    assert del_res.json() == {"release_id": 9001, "override": None}
    assert client.delete("/api/collection/9001/pressing").status_code == 200
    assert client.get("/api/collection").json()["items"][0]["pressing_override"] is None
    assert client.get("/api/collection/9001").json()["pressing_override"] is None
