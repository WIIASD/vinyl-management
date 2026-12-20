from __future__ import annotations

import json
from pathlib import Path

from app.db import VinylStore
from app.services.importer import import_legacy_json_dir
from app.services.valuation import compute_portfolio_stats


def _write_synthetic_fixture(src: Path) -> None:
    src.mkdir(parents=True, exist_ok=True)
    collection = {
        "synced_at": "2026-10-01T00:00:00Z",
        "username": "demo_user",
        "total_items": 3,
        "releases": [
            {
                "instance_id": 1,
                "release_id": 101,
                "folder_id": 1,
                "date_added": "2026-06-01T00:00:00Z",
                "rating": 5,
                "title": "Alpha OST",
                "artists": ["Composer A"],
                "year": 2024,
                "genres": ["Stage & Screen"],
                "styles": ["Soundtrack"],
                "labels": [{"name": "Label A", "catno": "LA-001"}],
                "formats": [{"name": "Vinyl", "qty": "2", "descriptions": ["LP"]}],
                "cover_image": "",
                "thumb": "",
                "master_id": 11,
                "tracklist": [{"position": "A1", "title": "Overture", "duration": "3:00"}],
                "identifiers": [],
                "community": {"have": 100, "want": 200, "rating": 4.8},
                "videos": [],
                "notes": [
                    {"field_id": 1, "value": "Mint (M)"},
                    {"field_id": 2, "value": "Near Mint (NM or M-)"},
                    {"field_id": 3, "value": "Demo Shop. Total 60.00$"},
                ],
                "marketplace": {"lowest_price": 120.0, "num_for_sale": 5},
            },
            {
                "instance_id": 2,
                "release_id": 102,
                "folder_id": 1,
                "date_added": "2026-06-02T00:00:00Z",
                "rating": 0,
                "title": "Beta LP",
                "artists": ["Artist B"],
                "year": 2020,
                "genres": ["Pop"],
                "styles": ["J-pop"],
                "labels": [],
                "formats": [{"name": "Vinyl", "qty": "1", "descriptions": ["LP"]}],
                "cover_image": "",
                "thumb": "",
                "master_id": None,
                "tracklist": [],
                "identifiers": [],
                "community": {},
                "videos": [],
                "notes": None,
                "marketplace": {"lowest_price": None, "num_for_sale": 0},
            },
            {
                "instance_id": 3,
                "release_id": 103,
                "folder_id": 1,
                "date_added": "2026-06-03T00:00:00Z",
                "rating": 4,
                "title": "Gamma Single",
                "artists": ["Artist C"],
                "year": 2019,
                "genres": ["Rock"],
                "styles": ["Indie Rock"],
                "labels": [],
                "formats": [{"name": "Vinyl", "qty": "1", "descriptions": ["Single"]}],
                "cover_image": "",
                "thumb": "",
                "master_id": None,
                "tracklist": [],
                "identifiers": [],
                "community": {},
                "videos": [],
                "notes": [],
                "marketplace": {"lowest_price": 0.5, "num_for_sale": 1},
            },
        ],
    }
    (src / "collection.json").write_text(json.dumps(collection), encoding="utf-8")

    purchases = {
        "101": {"price": 60.0, "retailer": "Demo Shop", "date": "2026-05-01", "notes": "Order #1"},
        "102": {"price": 40.0, "retailer": "Online Store", "date": None, "notes": "No date"},
        "103": {"price": 25.0, "retailer": "Local Shop", "date": "2026-05-10", "notes": ""},
    }
    (src / "purchases_db.json").write_text(json.dumps(purchases), encoding="utf-8")

    history_lines = [
        {
            "date": "2026-09-30",
            "release_id": 101,
            "title": "Alpha OST",
            "lowest_price": 115.0,
            "num_for_sale": 4,
        },
        {
            "date": "2026-09-30",
            "release_id": 102,
            "title": "Beta LP",
            "lowest_price": 55.0,
            "num_for_sale": 1,
        },
        {
            "date": "2026-10-01",
            "release_id": 101,
            "title": "Alpha OST",
            "lowest_price": 120.0,
            "num_for_sale": 5,
        },
        {
            "date": "2026-10-01",
            "release_id": 102,
            "title": "Beta LP",
            "lowest_price": None,
            "num_for_sale": 0,
        },
        {
            "date": "2026-10-01",
            "release_id": 103,
            "title": "Gamma Single",
            "lowest_price": 0.5,
            "num_for_sale": 1,
        },
    ]
    (src / "price_history.jsonl").write_text(
        "\n".join(json.dumps(row) for row in history_lines) + "\n", encoding="utf-8"
    )

    wantlist = {
        "synced_at": "2026-10-01T00:00:00Z",
        "wants": [
            {
                "want_id": 201,
                "date_added": "2026-01-01T00:00:00Z",
                "title": "Wanted Album",
                "artists": ["Composer W"],
                "year": 2022,
                "genres": ["Stage & Screen"],
                "styles": ["Score"],
                "labels": [],
                "formats": [],
            }
        ],
    }
    (src / "wantlist.json").write_text(json.dumps(wantlist), encoding="utf-8")

    preorders = {
        "preorders": [
            {
                "title": "Upcoming Vinyl",
                "price": 50.0,
                "retailer": "Demo Shop",
                "date": "2026-09-01",
                "notes": "Order PO-1",
            }
        ]
    }
    (src / "pending_preorders.json").write_text(json.dumps(preorders), encoding="utf-8")

    unassigned = {
        "unassigned": [
            {
                "title": "Unmatched Release",
                "price": 30.0,
                "retailer": "Local Shop",
                "date": "2026-08-01",
                "notes": "Pending Discogs entry",
            }
        ]
    }
    (src / "unassigned_purchases.json").write_text(json.dumps(unassigned), encoding="utf-8")


def test_import_legacy_json_dir_parity_and_idempotency(tmp_path: Path):
    src = tmp_path / "legacy"
    _write_synthetic_fixture(src)

    store = VinylStore(tmp_path / "vinyl.db")
    summary1 = import_legacy_json_dir(store, src)

    assert summary1.releases_imported == 3
    assert summary1.purchases_imported == 3
    assert summary1.price_snapshots_imported == 5
    assert summary1.wantlist_imported == 1
    assert summary1.preorders_imported == 1
    assert summary1.unassigned_imported == 1
    assert summary1.portfolio_snapshots_created == 1

    # Verify custom fields parsed from raw notes array
    r101 = store.get_release_by_id(101)
    assert r101["media_condition"] == "Mint (M)"
    assert r101["sleeve_condition"] == "Near Mint (NM or M-)"
    assert r101["notes_text"] == "Demo Shop. Total 60.00$"

    # Verify 4-tier valuation fallback parity (101=120 live, 102=55 history, 103=25 purchase floor)
    stats = compute_portfolio_stats(
        releases=store.list_releases(),
        purchases_by_rid=store.list_purchases(),
        last_known_prices=store.get_last_known_prices(floor=2.0),
        price_snapshots=store.list_price_snapshots(),
        portfolio_snapshots=store.list_portfolio_snapshots(),
        preorders=store.list_preorders(),
        unassigned=store.list_unassigned(),
        floor=2.0,
    )
    assert stats["total_records"] == 3
    assert stats["records_with_purchase"] == 3
    assert stats["total_cost_usd"] == 125.0
    assert stats["realtime_listings_usd"] == 120.5
    assert stats["fallback_value_usd"] == 200.0
    assert stats["traded_gain_usd"] == 75.0  # (120 + 55) - (60 + 40)
    assert stats["traded_gain_pct"] == 75.0

    # Re-importing must be 100% idempotent
    summary2 = import_legacy_json_dir(store, src)
    assert summary2.preorders_imported == 0
    assert summary2.unassigned_imported == 0
    assert summary2.portfolio_snapshots_created == 0
    assert len(store.list_preorders()) == 1
    assert len(store.list_unassigned()) == 1
    assert store.count_price_snapshots() == 5
