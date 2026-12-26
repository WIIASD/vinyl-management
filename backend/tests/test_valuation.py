from __future__ import annotations

from app.services.valuation import (
    compute_portfolio_stats,
    compute_release_valuation,
    extract_format_tags,
)


def test_four_tier_valuation_fallback():
    # Tier 1: live marketplace > floor
    v1 = compute_release_valuation(50.0, 40.0, 30.0, floor=2.0)
    assert v1.fallback_value == 50.0
    assert v1.value_source == "marketplace"
    assert v1.traded_market_value == 50.0
    assert v1.gain_usd == 20.0
    assert round(v1.gain_pct or 0.0, 1) == 66.7

    # Tier 2: junk marketplace <= floor falls back to last known history
    v2 = compute_release_valuation(0.34, 42.5, 30.0, floor=2.0)
    assert v2.fallback_value == 42.5
    assert v2.value_source == "history"
    assert v2.traded_market_value == 42.5
    assert v2.gain_usd == 12.5

    # Tier 3: no valid marketplace or history falls back to purchase price (traded=None)
    v3 = compute_release_valuation(None, 1.5, 65.0, floor=2.0)
    assert v3.fallback_value == 65.0
    assert v3.value_source == "purchase"
    assert v3.traded_market_value is None
    assert v3.gain_usd is None

    # Tier 4: nothing valid -> raw price as-is
    v4 = compute_release_valuation(1.25, None, None, floor=2.0)
    assert v4.fallback_value == 1.25
    assert v4.value_source == "raw"
    assert v4.traded_market_value is None


def test_extract_format_tags():
    formats = [
        {
            "name": "Vinyl",
            "qty": "2",
            "text": "Translucent Blue",
            "descriptions": ["LP", "Limited Edition"],
        },
        {"name": "Box Set", "qty": "1", "text": "", "descriptions": ["Deluxe Edition"]},
    ]
    tags = extract_format_tags(formats)
    assert "2×LP" in tags
    assert "Box Set" in tags
    assert "Limited Edition" in tags
    assert "Deluxe Edition" in tags
    assert "Colored Vinyl" in tags


def test_compute_portfolio_stats_and_flatline_detection():
    releases = [
        {
            "release_id": 1,
            "title": "Alpha OST",
            "artists": ["Composer A"],
            "year": 2024,
            "genres": ["Stage & Screen"],
            "styles": ["Soundtrack"],
            "formats": [{"name": "Vinyl", "qty": "2", "descriptions": ["LP"]}],
            "cover_image": None,
            "date_added": "2026-06-01T00:00:00Z",
            "lowest_price": 120.0,
        },
        {
            "release_id": 2,
            "title": "Beta LP",
            "artists": ["Artist B"],
            "year": 2020,
            "genres": ["Pop"],
            "styles": ["J-pop"],
            "formats": [{"name": "Vinyl", "qty": "1", "descriptions": ["LP"]}],
            "cover_image": None,
            "date_added": "2026-06-02T00:00:00Z",
            "lowest_price": None,
        },
        {
            "release_id": 3,
            "title": "Gamma EP",
            "artists": ["Artist C"],
            "year": 2019,
            "genres": ["Rock"],
            "styles": ["J-Rock"],
            "formats": [{"name": "Vinyl", "qty": "1", "descriptions": ["EP"]}],
            "cover_image": None,
            "date_added": "2026-06-03T00:00:00Z",
            "lowest_price": 15.0,
        },
    ]
    purchases = {
        1: {"price_usd": 60.0, "retailer": "Laced", "purchase_date": "2026-05-01"},
        2: {"price_usd": 40.0, "retailer": "Amazon", "purchase_date": None},
        3: {"price_usd": 30.0, "retailer": "Laced", "purchase_date": "2026-05-15"},
    }
    last_known = {1: 120.0, 2: 55.0, 3: 15.0}
    snaps = []
    for day in range(1, 10):
        d = f"2026-10-{day:02d}"
        snaps.append({"snapshot_date": d, "release_id": 1, "lowest_price": 120.0})
        snaps.append({"snapshot_date": d, "release_id": 2, "lowest_price": None})
        snaps.append({"snapshot_date": d, "release_id": 3, "lowest_price": 15.0})

    stats = compute_portfolio_stats(
        releases=releases,
        purchases_by_rid=purchases,
        last_known_prices=last_known,
        price_snapshots=snaps,
        portfolio_snapshots=[
            {
                "snapshot_date": "2026-10-09",
                "discogs_min_usd": 100.0,
                "discogs_median_usd": 150.0,
                "discogs_max_usd": 250.0,
            }
        ],
        preorders=[{"price_usd": 50.0, "status": "pending"}],
        unassigned=[{"price_usd": 20.0}],
        floor=2.0,
        limit=2,
    )

    assert stats["total_records"] == 3
    assert stats["total_cost_usd"] == 130.0
    assert stats["realtime_listings_usd"] == 135.0
    assert stats["fallback_value_usd"] == 190.0  # 120 + 55 (history) + 15
    assert stats["traded_gain_usd"] == 60.0  # 190 - 130
    assert stats["winners"][0]["release_id"] == 1
    assert stats["losers"][0]["release_id"] == 3
    assert stats["discogs_median_usd"] == 150.0
    assert stats["preorders_count"] == 1
    assert stats["unassigned_count"] == 1
    assert stats["records_missing_purchase_date"] == 1
    assert stats["acquisitions_by_month"] == [
        {"month": "2026-05", "count": 2, "spend_usd": 90.0},
        {"month": "2026-06", "count": 1, "spend_usd": 40.0},
    ]
    assert stats["acquisitions_confirmed_by_month"] == [
        {"month": "2026-05", "count": 2, "spend_usd": 90.0},
    ]
    assert stats["flatline_start"] == "2026-10-01"
    assert stats["flatline_end"] == "2026-10-09"


def test_series_handles_partial_and_portfolio_only_days():
    releases = [
        {"release_id": 1, "title": "Alpha", "lowest_price": 100.0},
        {"release_id": 2, "title": "Beta", "lowest_price": 50.0},
        {"release_id": 3, "title": "Gamma", "lowest_price": None},
    ]
    purchases = {
        1: {"price_usd": 60.0},
        2: {"price_usd": 40.0},
        3: {"price_usd": 30.0},
    }
    price_snapshots = [
        # Day 1: full snapshot (3 releases, 2 priced)
        {"snapshot_date": "2026-12-20", "release_id": 1, "lowest_price": 100.0},
        {"snapshot_date": "2026-12-20", "release_id": 2, "lowest_price": 50.0},
        {"snapshot_date": "2026-12-20", "release_id": 3, "lowest_price": None},
        # Day 2: partial snapshot (1 of 3) WITH full portfolio_snapshots totals
        {"snapshot_date": "2026-12-21", "release_id": 1, "lowest_price": 110.0},
        # Day 3: light-sync day (0 price_snapshots) WITH full portfolio_snapshots totals
        # Day 4: partial snapshot (1 of 3) WITHOUT portfolio_snapshots totals -> skip point,
        #        but still update running_last_known for release 3 (80.0)
        {"snapshot_date": "2026-12-23", "release_id": 3, "lowest_price": 80.0},
        # Day 5: full snapshot where release 3 is None -> should forward-fill 80.0 from Day 4
        {"snapshot_date": "2026-12-24", "release_id": 1, "lowest_price": 110.0},
        {"snapshot_date": "2026-12-24", "release_id": 2, "lowest_price": 50.0},
        {"snapshot_date": "2026-12-24", "release_id": 3, "lowest_price": None},
        # Day 6: legitimate collection shrink (3 -> 1) where ps.total_items == len(rows)
        {"snapshot_date": "2026-12-25", "release_id": 1, "lowest_price": 115.0},
    ]
    portfolio_snapshots = [
        {
            "snapshot_date": "2026-12-21",
            "total_items": 3,
            "total_cost_usd": 130.0,
            "fallback_value_usd": 190.0,
            "realtime_listings_usd": 160.0,
            "discogs_median_usd": 155.0,
        },
        {
            "snapshot_date": "2026-12-22",
            "total_items": 3,
            "total_cost_usd": 130.0,
            "fallback_value_usd": 195.0,
            "realtime_listings_usd": 165.0,
            "discogs_median_usd": 158.0,
        },
        {
            "snapshot_date": "2026-12-25",
            "total_items": 1,
            "total_cost_usd": 60.0,
            "fallback_value_usd": 115.0,
            "realtime_listings_usd": 115.0,
            "discogs_median_usd": 110.0,
        },
    ]

    stats = compute_portfolio_stats(
        releases=releases,
        purchases_by_rid=purchases,
        last_known_prices={1: 115.0, 2: 50.0, 3: 80.0},
        price_snapshots=price_snapshots,
        portfolio_snapshots=portfolio_snapshots,
        preorders=[],
        unassigned=[],
        floor=2.0,
    )

    by_day = {pt["date"]: pt for pt in stats["series"]}
    assert list(by_day.keys()) == [
        "2026-12-20",
        "2026-12-21",
        "2026-12-22",
        "2026-12-24",
        "2026-12-25",
    ]
    # 1. Partial price_snapshots day with full portfolio_snapshots uses full totals
    assert by_day["2026-12-21"] == {
        "date": "2026-12-21",
        "fallback_value": 190.0,
        "realtime_value": 160.0,
        "cost_basis": 130.0,
        "priced_count": 2,
        "item_count": 3,
        "discogs_min": None,
        "discogs_median": 155.0,
        "discogs_max": None,
    }
    # 2. Light-sync day with zero price_snapshots still appears from portfolio_snapshots
    assert by_day["2026-12-22"]["fallback_value"] == 195.0
    assert by_day["2026-12-22"]["realtime_value"] == 165.0
    assert by_day["2026-12-22"]["cost_basis"] == 130.0
    assert by_day["2026-12-22"]["priced_count"] == 2
    assert by_day["2026-12-22"]["item_count"] == 3
    # 3. Partial day without portfolio_snapshots is skipped, yet updates running_last_known
    assert "2026-12-23" not in by_day
    assert by_day["2026-12-24"]["fallback_value"] == 240.0  # 110 + 50 + 80 (from Day 4)
    assert by_day["2026-12-24"]["realtime_value"] == 160.0
    # 4. Legitimate shrink where portfolio_snapshots.total_items == len(rows) is preserved
    assert by_day["2026-12-25"]["item_count"] == 1
    assert by_day["2026-12-25"]["fallback_value"] == 115.0
