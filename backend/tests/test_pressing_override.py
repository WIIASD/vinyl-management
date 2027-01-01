from __future__ import annotations

import asyncio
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


def test_release_photos_cancel_slow_discogs_lookup_and_allow_retry(tmp_path: Path, monkeypatch):
    client, _ = _build_client(tmp_path)

    class SlowPhotos:
        is_configured = True
        cancelled = False

        async def get_release(self, release_id):
            if self.cancelled:
                return {"images": []}
            try:
                await asyncio.sleep(1)
            finally:
                self.cancelled = True
            raise AssertionError("Discogs lookup was not cancelled")

    monkeypatch.setattr("app.routers.covers.PHOTO_LOOKUP_TIMEOUT", 0.01)
    client.app.state.discogs_client = SlowPhotos()
    response = client.get("/api/covers/9001/release-images")
    assert response.status_code == 504
    assert "timed out" in response.json()["detail"]
    assert client.get("/api/covers/9001/release-images").json() == []


def test_back_cover_choice_reaches_release_detail_and_showcase(tmp_path: Path):
    client, store = _build_client(tmp_path)
    back = "https://i.discogs.com/cover/back.jpg"
    found = "https://i.discogs.com/cover/barcode.jpg"
    path = "/api/covers/9001/back"

    def shown() -> tuple[str | None, bool, str | None]:
        detail = client.get("/api/collection/9001").json()
        payload, _ = build_showcase_payload(store, covers_dir=tmp_path)
        return (
            detail["back_cover_image"],
            detail["back_cover_automatic"],
            payload["items"][0]["back_cover_image"],
        )

    assert shown() == (None, False, None)
    # The photo scan found a barcode on one of the release's Discogs photos.
    empty_art: dict[str, list[str]] = {"labels": [], "discs": [], "shells": []}
    store.upsert_media_art(9001, source_key="k", art=empty_art, back_cover=found)
    assert shown() == (found, True, found)
    store.update_settings({"media_art_enabled": False})
    assert shown() == (None, False, None)
    store.update_settings({"media_art_enabled": True})

    saved = client.put(path, json={"image_url": back}).json()
    assert saved["release_id"] == 9001 and saved["back_cover_image"] == back
    assert shown() == (back, False, back)

    bad = "https://i.discogs.com/cover/back.jpg?token=private"
    assert client.put(path, json={"image_url": bad}).status_code == 422
    assert client.put("/api/covers/999/back", json={"image_url": back}).status_code == 404

    # Removed by the owner, it stays removed even though a barcode photo was found.
    assert client.put(path, json={"image_url": None}).json()["back_cover_image"] is None
    assert shown() == (None, False, None)


def test_gatefold_is_independent_of_back_cover_and_exported_safely(tmp_path: Path):
    client, store = _build_client(tmp_path)
    path = "/api/covers/9001/gatefold"
    image = "https://i.discogs.com/demo/spread.jpg"
    back = "https://i.discogs.com/demo/back.jpg"
    store.set_back_cover(9001, back)
    assert client.get("/api/collection/9001").json()["gatefold_image"] is None
    assert client.put(path, json={"image_url": image}).json()["gatefold_image"] == image
    assert client.get("/api/collection/9001").json()["gatefold_image"] == image
    payload, _ = build_showcase_payload(store, covers_dir=tmp_path)
    assert payload["items"][0]["gatefold_image"] == image
    assert payload["items"][0]["back_cover_image"] == back

    invalid = "https://example.org/other.jpg"
    assert client.put(path, json={"image_url": invalid}).status_code == 422
    assert client.put("/api/covers/999/gatefold", json={"image_url": image}).status_code == 404
    store.set_gatefold_interior(9001, invalid)
    payload, _ = build_showcase_payload(store, covers_dir=tmp_path)
    assert payload["items"][0]["gatefold_image"] is None

    assert client.put(path, json={"image_url": None}).json()["gatefold_image"] is None
    assert store.get_gatefold_interior(9001) == ("", None, None, 2)
    assert store.get_back_cover(9001) == back


def test_gatefold_pair_round_trip_and_replacement(tmp_path: Path):
    client, store = _build_client(tmp_path)
    path = "/api/covers/9001/gatefold"
    left = "https://i.discogs.com/demo/left.jpg"
    right = "https://i.discogs.com/demo/right.jpg"
    pair = {"image_url": left, "right_image_url": right}

    def check_images(first: str | None, second: str | None):
        payload, _ = build_showcase_payload(store, covers_dir=tmp_path)
        for item in (client.get("/api/collection/9001").json(), payload["items"][0]):
            assert (item["gatefold_image"], item["gatefold_right_image"]) == (first, second)

    assert client.put(path, json=pair).json() == {
        "release_id": 9001,
        "gatefold_image": left,
        "gatefold_center_image": None,
        "gatefold_right_image": right,
        "gatefold_panels": 2,
        "gatefold_automatic": False,
        "inner_sleeves": [
            {"front": None, "back": None, "front_override": False, "back_override": False}
        ],
    }
    invalid = right + "?token=private"
    for bad in (
        {"right_image_url": right},
        {**pair, "right_image_url": invalid},
        {**pair, "right_image_url": left},
    ):
        assert client.put(path, json=bad).status_code == 422
    check_images(left, right)
    store.set_gatefold_interior(9001, left, invalid)
    payload, _ = build_showcase_payload(store, covers_dir=tmp_path)
    assert payload["items"][0]["gatefold_image"] is None
    assert payload["items"][0]["gatefold_right_image"] is None

    spread = "https://i.discogs.com/demo/spread.jpg"
    assert client.put(path, json={"image_url": spread}).status_code == 200
    check_images(spread, None)
    assert client.put(path, json=pair).status_code == 200
    assert client.put(path, json={"image_url": None}).status_code == 200
    check_images(None, None)


def test_gatefold_migration_preserves_existing_spread(tmp_path: Path):
    store = VinylStore(tmp_path / "vinyl.db")
    image = "https://i.discogs.com/demo/spread.jpg"
    with store.connect() as conn:
        conn.execute("DROP TABLE gatefold_interiors")
        conn.execute(
            "CREATE TABLE gatefold_interiors (release_id INTEGER PRIMARY KEY, "
            "image_url TEXT NOT NULL, updated_at TEXT NOT NULL)"
        )
        conn.execute("INSERT INTO gatefold_interiors VALUES (9001, ?, '2026-01-01')", (image,))
    store.init_db()
    store.init_db()
    assert store.get_gatefold_interior(9001) == (image, None, None, 2)


def test_both_gatefold_panels_exclude_automatic_but_not_chosen_sleeves(tmp_path: Path):
    client, store = _build_client(tmp_path)
    left = "https://i.discogs.com/demo/left.jpg"
    right = "https://i.discogs.com/demo/right.jpg"
    store.upsert_media_art(9001, source_key="scan", art={}, inner_sleeves=[left, right])
    path = "/api/covers/9001/gatefold"
    saved = client.put(path, json={"image_url": left, "right_image_url": right}).json()
    detail = client.get("/api/collection/9001").json()
    payload, _ = build_showcase_payload(store, covers_dir=tmp_path)
    for item in (saved, detail, payload["items"][0]):
        sleeve = item["inner_sleeves"][0]
        assert sleeve["front"] is None and sleeve["back"] is None

    pick = "/api/covers/9001/inner-sleeves/1/back"
    assert client.put(pick, json={"image_url": right}).json()[0]["back"] == right
    assert client.put(pick, json={"automatic": True}).json()[0]["back"] is None
    restored = client.put(path, json={"image_url": left}).json()["inner_sleeves"][0]
    assert restored["front"] is None and restored["back"] == right


def test_inner_sleeves_keep_disc_positions_and_owner_choices_across_scans(tmp_path: Path):
    client, store = _build_client(tmp_path)
    store.upsert_pressing_override(9001, "2lp", [{"base": "#111111", "secondary": "#555555"}] * 2)
    path = "/api/covers/9001/inner-sleeves/2"
    photo = "https://i.discogs.com/demo/inside.jpg"
    found = [f"https://i.discogs.com/demo/{n}.jpg" for n in range(4)]
    front = client.put(f"{path}/front", json={"image_url": photo}).json()
    assert front[0]["front"] is None
    assert front[1]["front"] == photo and front[1]["front_override"]
    assert client.put(f"{path}/back", json={"image_url": None}).status_code == 200
    store.upsert_media_art(9001, source_key="scan", art={}, inner_sleeves=found)
    sleeves = client.get("/api/collection/9001").json()["inner_sleeves"]
    assert sleeves[0]["front"] == found[0] and not sleeves[0]["front_override"]
    assert sleeves[1]["front"] == photo and sleeves[1]["back"] is None
    payload, _ = build_showcase_payload(store, covers_dir=tmp_path)
    assert payload["items"][0]["inner_sleeves"] == [
        {"front": found[0], "back": found[1]},
        {"front": photo, "back": None},
    ]
    restored = client.put(f"{path}/back", json={"automatic": True}).json()
    assert restored[1]["back"] == found[3] and not restored[1]["back_override"]
    gatefold = client.put("/api/covers/9001/gatefold", json={"image_url": found[0]}).json()
    assert gatefold["inner_sleeves"][0]["front"] is None
    jacket = client.put("/api/covers/9001/back", json={"image_url": found[1]}).json()
    assert jacket["inner_sleeves"][0]["back"] is None
    assert client.get("/api/collection/9001").json()["inner_sleeves"][0]["front"] is None
    payload, _ = build_showcase_payload(store, covers_dir=tmp_path)
    assert payload["items"][0]["inner_sleeves"][0] == {"front": None, "back": None}
    store.update_settings({"media_art_enabled": False})
    hidden = client.get("/api/collection/9001").json()["inner_sleeves"]
    assert hidden[1]["back"] is None and hidden[1]["front"] == photo


def test_automatic_jacket_back_is_not_an_inner_sleeve_in_updates_detail_or_showcase(tmp_path: Path):
    client, store = _build_client(tmp_path)
    back = "https://i.discogs.com/demo/jacket.jpg"
    front = "https://i.discogs.com/demo/front.jpg"
    store.upsert_media_art(
        9001, source_key="scan", art={}, back_cover=back, inner_sleeves=[front, back]
    )
    path = "/api/covers/9001/inner-sleeves/1/back"
    assert client.put(path, json={"automatic": True}).json()[0]["back"] is None
    detail = client.get("/api/collection/9001").json()
    assert detail["back_cover_image"] == back and detail["back_cover_automatic"]
    assert detail["inner_sleeves"][0]["back"] is None
    payload, _ = build_showcase_payload(store, covers_dir=tmp_path)
    item = payload["items"][0]
    assert item["back_cover_image"] == back
    assert item["inner_sleeves"] == [{"front": front, "back": None}]
    assert client.put(path, json={"image_url": back}).json()[0]["back"] == back


def test_inner_sleeve_validates_vinyl_disc_face_and_public_url(tmp_path: Path):
    client, store = _build_client(tmp_path)
    path = "/api/covers/9001/inner-sleeves"
    bad = "https://i.discogs.com/demo/inside.jpg?token=private"
    assert client.put(f"{path}/1/front", json={"image_url": bad}).status_code == 422
    for slot in ("0/front", "2/back", "1/spine"):
        assert client.put(f"{path}/{slot}", json={"image_url": None}).status_code == 422
    assert client.put("/api/covers/999/inner-sleeves/1/back", json={}).status_code == 404
    store.set_inner_sleeve_pick(9001, 1, "back", bad)
    payload, _ = build_showcase_payload(store, covers_dir=tmp_path)
    assert payload["items"][0]["inner_sleeves"][0]["back"] is None
    release = store.get_release_by_id(9001)
    store.upsert_release({**release, "formats": [{"name": "CD", "qty": "1"}]})
    assert client.put(f"{path}/1/front", json={"image_url": None}).status_code == 422
    assert client.get("/api/collection/9001").json()["inner_sleeves"] == []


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


def test_single_sided_and_side_art_mode_round_trip_and_sanitization(tmp_path: Path):
    client, store = _build_client(tmp_path)
    back = "https://i.discogs.com/cover/etched-back.jpg"
    path = "/api/collection/9001/pressing"

    # Round-trip with back_art_mode="full"
    res_full = client.put(
        path,
        json={
            "packaging": "1lp",
            "discs": [
                {
                    "label": "Clear",
                    "finish": "translucent",
                    "base": "#c4c9cf",
                    "secondary": "#f0f2f5",
                    "back_image": back,
                    "single_sided": True,
                    "front_art_mode": "label",
                    "back_art_mode": "full",
                }
            ],
        },
    )
    assert res_full.status_code == 200
    saved_full = client.get(path).json()["override"]["discs"][0]
    assert saved_full["single_sided"] is True
    assert saved_full["front_art_mode"] == "label"
    assert saved_full["back_art_mode"] == "full"
    assert saved_full["back_image"] == back

    payload, _ = build_showcase_payload(store, covers_dir=tmp_path)
    exported_full = payload["items"][0]["pressing_override"]["discs"][0]
    assert exported_full["single_sided"] is True
    assert exported_full["front_art_mode"] == "label"
    assert exported_full["back_art_mode"] == "full"

    # Round-trip with back_art_mode="blank"
    res_blank = client.put(
        path,
        json={
            "packaging": "1lp",
            "discs": [
                {
                    "label": "Clear",
                    "finish": "translucent",
                    "base": "#c4c9cf",
                    "secondary": "#f0f2f5",
                    "single_sided": True,
                    "front_art_mode": "label",
                    "back_art_mode": "blank",
                }
            ],
        },
    )
    assert res_blank.status_code == 200
    saved_blank = client.get(path).json()["override"]["discs"][0]
    assert saved_blank["single_sided"] is True
    assert saved_blank["front_art_mode"] == "label"
    assert saved_blank["back_art_mode"] == "blank"

    # Invalid art mode values rejected with 422
    for field in ("front_art_mode", "back_art_mode"):
        bad = client.put(
            path,
            json={
                "discs": [
                    {
                        "base": "#111111",
                        "secondary": "#aaaaaa",
                        field: "etched",
                    }
                ]
            },
        )
        assert bad.status_code == 422

    # Invalid DB values are sanitized to None in showcase export
    store.upsert_pressing_override(
        9001,
        "1lp",
        [
            {
                "label": "Tampered",
                "finish": "solid",
                "base": "#111111",
                "secondary": "#aaaaaa",
                "single_sided": 1,
                "front_art_mode": "etched",
                "back_art_mode": "bogus",
            }
        ],
    )
    payload_sanitized, _ = build_showcase_payload(store, covers_dir=tmp_path)
    exported_san = payload_sanitized["items"][0]["pressing_override"]["discs"][0]
    assert exported_san["single_sided"] is True
    assert exported_san["front_art_mode"] is None
    assert exported_san["back_art_mode"] is None

    # Legacy DB rows without the 3 new keys deserialize cleanly with defaults
    store.upsert_pressing_override(
        9001,
        "1lp",
        [
            {
                "label": "Legacy",
                "finish": "black",
                "base": "#151619",
                "secondary": "#2a2d33",
            }
        ],
    )
    legacy = client.get(path).json()["override"]["discs"][0]
    assert legacy["single_sided"] is False
    assert legacy["front_art_mode"] is None
    assert legacy["back_art_mode"] is None
