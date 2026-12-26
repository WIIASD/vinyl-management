from __future__ import annotations

from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.db import VinylStore
from app.main import create_app
from app.services.note_parser import extract_edition_hint


class DummyDiscogs:
    is_configured = False


def _sample_release(
    release_id: int,
    instance_id: int,
    title: str,
    *,
    notes_text: str | None = None,
    formats: list[dict] | None = None,
    date_added: str = "2026-11-01T00:00:00Z",
) -> dict:
    return {
        "instance_id": instance_id,
        "release_id": release_id,
        "folder_id": 1,
        "date_added": date_added,
        "rating": 0,
        "title": title,
        "artists": ["Demo Composer"],
        "year": 2024,
        "genres": ["Stage & Screen"],
        "styles": ["Soundtrack"],
        "labels": [{"name": "Demo Label", "catno": f"DEMO-{release_id}"}],
        "formats": formats
        or [{"name": "Vinyl", "qty": "1", "text": "", "descriptions": ["LP"]}],
        "cover_image": None,
        "thumb": None,
        "tracklist": [],
        "identifiers": [],
        "community": {"have": 100, "want": 250, "rating": 4.5},
        "videos": [],
        "notes": [{"field_id": 3, "value": notes_text}] if notes_text else [],
        "notes_text": notes_text,
        "lowest_price": 50.0,
        "num_for_sale": 2,
        "details_fetched_at": "2026-11-01T00:00:00Z",
        "synced_at": "2026-11-01T00:00:00Z",
    }


def _build_client(tmp_path: Path) -> tuple[TestClient, VinylStore]:
    store = VinylStore(tmp_path / "vinyl.db")
    store.upsert_releases_bulk(
        [
            _sample_release(
                9001,
                2001,
                "Time Flies OST",
                notes_text="Mint jacket.",
                formats=[
                    {
                        "name": "Vinyl",
                        "qty": "2",
                        "text": "Gold",
                        "descriptions": ["LP", "Limited Edition", "Numbered"],
                    }
                ],
                date_added="2026-11-03T00:00:00Z",
            ),
            _sample_release(
                9002,
                2002,
                "Discogs Note Numbered",
                notes_text="Hand-numbered #0042 / 1000 on back.",
                date_added="2026-11-02T00:00:00Z",
            ),
            _sample_release(
                9003,
                2003,
                "Already Tracked LP",
                notes_text="No. 99 / 500",
                date_added="2026-11-01T00:00:00Z",
            ),
            _sample_release(
                9004,
                2004,
                "Plain LP",
                notes_text="Order No. 676165259; Raw per copy: ¥218",
                date_added="2026-10-30T00:00:00Z",
            ),
        ]
    )
    store.upsert_purchase(
        9001,
        price_usd=60.0,
        retailer="Xianyu",
        purchase_date="2026-10-01",
        notes="Split equally: ¥425 each (1.03). No.1311",
    )
    # Seed a second instance of release 9001 to verify backfill deduplicates by release_id
    store.upsert_release(
        _sample_release(
            9001,
            2005,
            "Time Flies OST",
            notes_text="Mint jacket.",
            formats=[
                {
                    "name": "Vinyl",
                    "qty": "2",
                    "text": "Gold",
                    "descriptions": ["LP", "Limited Edition", "Numbered"],
                }
            ],
            date_added="2026-10-29T00:00:00Z",
        )
    )
    store.upsert_release_edition(
        9003,
        edition_number="12",
        edition_total=500,
        edition_note="Existing manual entry",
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


@pytest.mark.parametrize(
    ("notes_text", "purchase_notes", "formats", "expected_num", "expected_total", "expected_src"),
    [
        (
            None,
            "Split equally: ¥425 each (1.03). No.1311",
            [{"name": "Vinyl", "descriptions": ["LP", "Numbered"]}],
            "1311",
            None,
            "purchase_notes",
        ),
        (
            "Copy No. 1311 / 2000",
            None,
            None,
            "1311",
            2000,
            "discogs_notes",
        ),
        (
            "Signed sleeve #0042 / 1000",
            None,
            None,
            "0042",
            1000,
            "discogs_notes",
        ),
        (
            "Copy 7 of 500",
            None,
            None,
            "7",
            500,
            "discogs_notes",
        ),
        (
            "Edition 05 / 250",
            None,
            None,
            "05",
            250,
            "discogs_notes",
        ),
        (
            "1311/2000",
            None,
            [{"name": "Vinyl", "descriptions": ["LP", "Numbered"]}],
            "1311",
            2000,
            "discogs_notes",
        ),
        (
            "Numbered #77",
            None,
            None,
            "77",
            None,
            "discogs_notes",
        ),
        (
            "Copy #009",
            None,
            None,
            "009",
            None,
            "discogs_notes",
        ),
        # Discogs notes take priority over purchase notes
        (
            "#0010 / 300",
            "No.99",
            None,
            "0010",
            300,
            "discogs_notes",
        ),
    ],
)
def test_extract_edition_hint_true_positives(
    notes_text: str | None,
    purchase_notes: str | None,
    formats: list[dict] | None,
    expected_num: str,
    expected_total: int | None,
    expected_src: str,
) -> None:
    hint = extract_edition_hint(notes_text, purchase_notes, formats)
    assert hint is not None
    assert hint["edition_number"] == expected_num
    assert hint["edition_total"] == expected_total
    assert hint["source"] == expected_src
    assert hint["matched_text"]


@pytest.mark.parametrize(
    ("notes_text", "purchase_notes", "formats"),
    [
        ("Order No. 676165259", None, None),
        ("Order #2003664", None, None),
        ("Order #SP88722", None, None),
        ("Order #547347-196989", None, None),
        ("Ref #547347-196989", None, None),
        ("38.9/2", None, [{"name": "Vinyl", "descriptions": ["Numbered"]}]),
        ("2026/04/21", None, [{"name": "Vinyl", "descriptions": ["Numbered"]}]),
        ("04/2026", None, [{"name": "Vinyl", "descriptions": ["Numbered"]}]),
        ("Vol. 2", None, None),
        ("Disc 1/3", None, [{"name": "Vinyl", "descriptions": ["Numbered"]}]),
        ("Disc #1/3", None, None),
        ("Cat No. 1234", None, None),
        ("Invoice #42 / 100", None, None),
        ("Raw per copy: ¥218", None, None),
        ("2x copies", None, None),
        ("USD 15/100", None, [{"name": "Vinyl", "descriptions": ["Numbered"]}]),
        ("$15/100", None, [{"name": "Vinyl", "descriptions": ["Numbered"]}]),
        ("¥500/1000", None, [{"name": "Vinyl", "descriptions": ["Numbered"]}]),
        ("1311/2000", None, [{"name": "Vinyl", "descriptions": ["LP"]}]),
        ("piano 42", None, None),
        ("catno. 1234", None, None),
        ("No. 5000 / 200", None, None),
        ("Order #42", None, [{"name": "Vinyl", "descriptions": ["Numbered"]}]),
        ("547347-196989", None, [{"name": "Vinyl", "descriptions": ["Numbered"]}]),
        ("No. 2nd pressing", None, None),
    ],
)
def test_extract_edition_hint_rejects_false_positives(
    notes_text: str | None,
    purchase_notes: str | None,
    formats: list[dict] | None,
) -> None:
    assert extract_edition_hint(notes_text, purchase_notes, formats) is None


def test_release_edition_store_persistence(tmp_path: Path) -> None:
    store = VinylStore(tmp_path / "store.db")
    assert store.get_release_edition(9001) is None
    assert store.list_release_editions() == {}
    assert store.delete_release_edition(9001) is False

    saved = store.upsert_release_edition(
        9001,
        edition_number="0042",
        edition_total=1000,
        edition_note="Hand-numbered gold foil",
    )
    assert saved["release_id"] == 9001
    assert saved["edition_number"] == "0042"
    assert saved["edition_total"] == 1000
    assert saved["edition_note"] == "Hand-numbered gold foil"
    assert saved["updated_at"]

    reopened = VinylStore(tmp_path / "store.db")
    fetched = reopened.get_release_edition(9001)
    assert fetched is not None
    assert fetched["edition_number"] == "0042"
    assert 9001 in reopened.list_release_editions()

    assert reopened.delete_release_edition(9001) is True
    assert reopened.delete_release_edition(9001) is False
    assert reopened.get_release_edition(9001) is None


def test_release_edition_api_crud_validation_and_hints(tmp_path: Path) -> None:
    client, store = _build_client(tmp_path)

    # 404 for unknown release
    assert client.get("/api/collection/999999/edition").status_code == 404
    assert (
        client.put("/api/collection/999999/edition", json={"edition_number": "10"}).status_code
        == 404
    )
    assert client.delete("/api/collection/999999/edition").status_code == 404

    # Detail shows edition_hint when no edition saved
    detail_before = client.get("/api/collection/9001").json()
    assert detail_before["edition"] is None
    assert detail_before["edition_hint"] == {
        "edition_number": "1311",
        "edition_total": None,
        "source": "purchase_notes",
        "matched_text": "No.1311",
    }
    original_notes = store.get_release_by_id(9001)["notes_text"]

    # Validation 422 cases
    assert client.put("/api/collection/9001/edition", json={}).status_code == 422
    assert (
        client.put("/api/collection/9001/edition", json={"edition_number": "   "}).status_code
        == 422
    )
    assert (
        client.put(
            "/api/collection/9001/edition",
            json={"edition_number": "1311/2000"},
        ).status_code
        == 422
    )
    assert (
        client.put(
            "/api/collection/9001/edition",
            json={"edition_number": "0"},
        ).status_code
        == 422
    )
    assert (
        client.put(
            "/api/collection/9001/edition",
            json={"edition_number": "2001", "edition_total": 2000},
        ).status_code
        == 422
    )
    assert (
        client.put(
            "/api/collection/9001/edition",
            json={"edition_number": "42\x00"},
        ).status_code
        == 422
    )
    assert (
        client.put(
            "/api/collection/9001/edition",
            json={"edition_number": "A" * 25},
        ).status_code
        == 422
    )
    assert (
        client.put(
            "/api/collection/9001/edition",
            json={"edition_total": 0},
        ).status_code
        == 422
    )
    assert (
        client.put(
            "/api/collection/9001/edition",
            json={"edition_total": 1_000_001},
        ).status_code
        == 422
    )

    # Save valid edition (strips leading No. / # prefix, preserves zero-padding)
    put_res = client.put(
        "/api/collection/9001/edition",
        json={
            "edition_number": "  No. #0311 ",
            "edition_total": 2000,
            "edition_note": "  Back sleeve foil stamp  ",
        },
    )
    assert put_res.status_code == 200
    edition = put_res.json()["edition"]
    assert edition["edition_number"] == "0311"
    assert edition["edition_total"] == 2000
    assert edition["edition_note"] == "Back sleeve foil stamp"

    # Never mutates Discogs notes
    assert store.get_release_by_id(9001)["notes_text"] == original_notes

    # Collection & GET edition reflect saved record; detail clears edition_hint
    col_items = {it["release_id"]: it for it in client.get("/api/collection").json()["items"]}
    assert col_items[9001]["edition"]["edition_number"] == "0311"
    assert client.get("/api/collection/9001/edition").json()["edition"]["edition_total"] == 2000
    detail_after = client.get("/api/collection/9001").json()
    assert detail_after["edition"]["edition_number"] == "0311"
    assert detail_after["edition_hint"] is None

    # Allow alphanumeric promo copy labels (e.g. "AP 3")
    ap_res = client.put(
        "/api/collection/9001/edition",
        json={"edition_number": "AP 3", "edition_total": 25},
    )
    assert ap_res.status_code == 200
    assert ap_res.json()["edition"]["edition_number"] == "AP 3"

    # Allow edition_total only (copy number unknown)
    total_only = client.put(
        "/api/collection/9001/edition",
        json={"edition_number": None, "edition_total": 1000},
    )
    assert total_only.status_code == 200
    assert total_only.json()["edition"]["edition_number"] is None
    assert total_only.json()["edition"]["edition_total"] == 1000

    # Delete clears edition and restores hint on detail
    del_res = client.delete("/api/collection/9001/edition")
    assert del_res.status_code == 200
    assert del_res.json() == {"release_id": 9001, "edition": None}
    assert client.delete("/api/collection/9001/edition").status_code == 200
    assert client.get("/api/collection/9001").json()["edition_hint"]["edition_number"] == "1311"


def test_editions_backfill_dry_run_apply_and_idempotency(tmp_path: Path) -> None:
    client, store = _build_client(tmp_path)

    # Dry run scans unique un-tracked releases (9001, 9002, 9004 = 3; skips already-tracked 9003)
    dry = client.post("/api/collection/editions/backfill")
    assert dry.status_code == 200
    dry_body = dry.json()
    assert dry_body["dry_run"] is True
    assert dry_body["scanned"] == 3
    assert dry_body["matched"] == 2
    assert dry_body["applied"] == 0
    by_id = {c["release_id"]: c for c in dry_body["candidates"]}
    assert set(by_id.keys()) == {9001, 9002}
    assert by_id[9001]["edition_number"] == "1311"
    assert by_id[9001]["edition_total"] is None
    assert by_id[9001]["source"] == "purchase_notes"
    assert by_id[9002]["edition_number"] == "0042"
    assert by_id[9002]["edition_total"] == 1000
    assert by_id[9002]["source"] == "discogs_notes"
    assert store.get_release_edition(9001) is None

    # Apply backfill persists matches and preserves existing edition 9003
    applied = client.post("/api/collection/editions/backfill?dry_run=false")
    assert applied.status_code == 200
    app_body = applied.json()
    assert app_body["dry_run"] is False
    assert app_body["scanned"] == 3
    assert app_body["matched"] == 2
    assert app_body["applied"] == 2

    assert store.get_release_edition(9001)["edition_number"] == "1311"
    assert store.get_release_edition(9001)["edition_note"] is None
    assert store.get_release_edition(9002)["edition_number"] == "0042"
    assert store.get_release_edition(9002)["edition_total"] == 1000
    assert store.get_release_edition(9003)["edition_number"] == "12"
    assert store.get_release_edition(9003)["edition_note"] == "Existing manual entry"
    assert store.get_release_edition(9004) is None

    # Idempotent second run scans only remaining un-tracked 9004
    second = client.post("/api/collection/editions/backfill?dry_run=false")
    assert second.status_code == 200
    assert second.json()["scanned"] == 1
    assert second.json()["matched"] == 0
    assert second.json()["applied"] == 0
