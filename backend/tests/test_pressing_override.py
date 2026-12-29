from __future__ import annotations

from pathlib import Path

from fastapi.testclient import TestClient

from app.config import Settings
from app.db import VinylStore
from app.main import create_app
from app.services.showcase_exporter import build_showcase_payload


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


def test_release_photos_and_per_side_showcase_art(tmp_path: Path):
    client, store = _build_client(tmp_path)
    front = "https://i.discogs.com/cover/h:600/w:600/front.jpg"
    back = "https://i.discogs.com/cover/back.jpg"
    private = "https://i.discogs.com/cover/other.jpg?token=private"

    class Photos:
        is_configured = True

        async def get_release(self, release_id):
            assert release_id == 9001
            return {
                "images": [
                    {"uri": front, "uri150": private},
                    {"uri": back},
                    {"uri": private},
                ]
            }

    client.app.state.discogs_client = Photos()
    assert client.get("/api/covers/9001/release-images").json() == [
        {"url": front, "thumbnail": front},
        {"url": back, "thumbnail": back},
    ]
    assert client.get("/api/covers/999/release-images").status_code == 404

    disc = {"base": "#111111", "secondary": "#aaaaaa", "front_image": front, "back_image": back}
    path = "/api/collection/9001/pressing"
    assert client.put(path, json={"discs": [disc]}).status_code == 200
    assert client.get(path).json()["override"]["discs"][0]["back_image"] == back
    payload, _ = build_showcase_payload(store, covers_dir=tmp_path)
    exported = payload["items"][0]["pressing_override"]["discs"][0]
    assert (exported["front_image"], exported["back_image"]) == (front, back)
    disc["back_image"] = private
    assert client.put(path, json={"discs": [disc]}).status_code == 422
    store.upsert_pressing_override(9001, "1lp", [disc])
    payload, _ = build_showcase_payload(store, covers_dir=tmp_path)
    assert payload["items"][0]["pressing_override"]["discs"][0]["back_image"] is None


def test_glow_override_round_trip(tmp_path: Path):
    client, _ = _build_client(tmp_path)
    disc = {"finish": "glow", "base": "#c96288", "secondary": "#f0aac2"}
    response = client.put("/api/collection/9001/pressing", json={"discs": [disc]})
    assert response.status_code == 200
    saved = client.get("/api/collection/9001").json()["pressing_override"]["discs"][0]
    assert {key: saved[key] for key in disc} == disc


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

    # 422 validation checks: invalid hex, invalid finish, empty discs, >64 discs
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
                for i in range(65)
            ],
        },
    )
    assert too_many.status_code == 422

    # 16-disc box set override persists cleanly across endpoints and reopen
    mega_discs = [
        {
            "label": f"LP {i + 1}",
            "finish": "solid",
            "base": "#2d5f94" if i % 2 == 0 else "#8f242c",
            "secondary": "#72a8db" if i % 2 == 0 else "#d65a62",
        }
        for i in range(16)
    ]
    mega_res = client.put(
        "/api/collection/9001/pressing",
        json={"packaging": "boxset", "discs": mega_discs},
    )
    assert mega_res.status_code == 200
    assert mega_res.json()["override"]["packaging"] == "boxset"
    assert len(mega_res.json()["override"]["discs"]) == 16
    saved_mega = client.get("/api/collection/9001/pressing").json()["override"]
    assert saved_mega["discs"][15]["label"] == "LP 16"
    payload_mega, _ = build_showcase_payload(_store, covers_dir=tmp_path)
    assert payload_mega["items"][0]["disc_count"] == 16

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
