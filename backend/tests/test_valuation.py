from __future__ import annotations

from app.services.valuation import (
    _classify_release_pressing,
    compute_portfolio_stats,
    compute_pressing_breakdown,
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


def test_extract_format_tags_gates_vinyl_heuristics_and_keeps_unofficial():
    cd_tags = extract_format_tags(
        [
            {
                "name": "CD",
                "qty": "1",
                "text": "Clear Tray, Gold Picture Sleeve, Unofficial Release",
                "descriptions": ["Album", "Picture Disc"],
            }
        ]
    )
    assert "Colored Vinyl" not in cd_tags
    assert "Picture Disc" not in cd_tags
    assert "Unofficial" in cd_tags

    tape_tags = extract_format_tags(
        [{"name": "Cassette", "qty": "1", "text": "Blue Shell, Unofficial", "descriptions": []}]
    )
    assert "Colored Vinyl" not in tape_tags
    assert "Unofficial" in tape_tags

    vinyl_tags = extract_format_tags(
        [{"name": "Vinyl", "qty": "1", "text": "Picture Disc, Unofficial", "descriptions": ["LP"]}]
    )
    assert "Picture Disc" in vinyl_tags
    assert "Unofficial" in vinyl_tags


def test_non_vinyl_rarity_and_pressing_classification_never_emit_classic_black():
    cd_single = {
        "release_id": 201,
        "title": "Harbor Echoes (CD)",
        "artists": ["Demo Quartet"],
        "year": 2024,
        "formats": [{"name": "CD", "qty": "1", "text": "Jewel Case", "descriptions": ["Album"]}],
        "community": {"have": 12, "want": 24},
        "num_for_sale": 1,
        "lowest_price": 18.0,
    }
    cd_double = {
        "release_id": 202,
        "title": "Harbor Echoes Deluxe",
        "artists": ["Demo Quartet"],
        "year": 2025,
        "formats": [{"name": "CD", "qty": "2", "text": "Digipak", "descriptions": ["Album"]}],
        "community": {"have": 8, "want": 30},
        "num_for_sale": 0,
        "lowest_price": None,
    }
    cassette = {
        "release_id": 203,
        "title": "Night Loop Tape",
        "artists": ["Synth Trio"],
        "year": 2023,
        "formats": [
            {"name": "Cassette", "qty": "1", "text": "Amber Shell", "descriptions": ["Album"]}
        ],
        "community": {"have": 5, "want": 10},
        "num_for_sale": 0,
        "lowest_price": None,
    }
    digital = {
        "release_id": 204,
        "title": "Studio Sketch FLAC",
        "artists": ["Synth Trio"],
        "year": 2025,
        "formats": [{"name": "File", "qty": "1", "text": "24-bit FLAC", "descriptions": ["FLAC"]}],
        "community": {"have": 20, "want": 15},
        "num_for_sale": None,
        "lowest_price": None,
    }

    assert _classify_release_pressing(cd_double) == ("", "2×CD", 2, [])
    assert _classify_release_pressing(cassette) == ("", "Cassette", 1, [])
    assert _classify_release_pressing(digital) == ("", "Digital", 1, [])

    stats = compute_portfolio_stats(
        releases=[cd_single, cd_double, cassette, digital],
        purchases_by_rid={},
        last_known_prices={},
        price_snapshots=[],
        portfolio_snapshots=[],
        preorders=[],
        unassigned=[],
    )
    labels = {r["release_id"]: r["pressing_label"] for r in stats["rarest_pressings"]}
    assert labels == {
        201: "CD",
        202: "2×CD",
        203: "Cassette",
        204: "Digital",
    }
    assert all("Classic Black" not in label for label in labels.values())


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


def test_glow_pressing_breakdown_from_formats_and_overrides():
    breakdown = compute_pressing_breakdown(
        [
            {"release_id": 1, "formats": [{"name": "Vinyl", "text": "Glow In The Dark"}]},
            {"release_id": 2, "formats": [{"name": "Vinyl", "text": "Blue Glow-in-the-Dark"}]},
            {"release_id": 3, "formats": [{"name": "Vinyl", "descriptions": ["LP", "GITD"]}]},
            {"release_id": 4, "formats": [{"name": "Vinyl", "text": "Black"}]},
            {"release_id": 5, "formats": [{"name": "Vinyl", "text": "Day Glow Orange"}]},
        ],
        pressing_overrides={4: {"discs": [{"finish": "glow"}]}},
    )
    assert breakdown["colored_count"] == 5
    assert [(b["label"], b["count"]) for b in breakdown["by_finish"]] == [
        ("Glow in the Dark", 4),
        ("Solid Colored", 1),
    ]


def test_compute_pressing_breakdown_all_finishes_configs_traits_and_overrides():
    releases = [
        # 1. Liquid-Filled via format text, Box Set + Vinyl qty 4 -> 4 discs (not 5)
        {
            "release_id": 1,
            "title": "Liquid Box",
            "formats": [
                {
                    "name": "Box Set",
                    "qty": "1",
                    "descriptions": ["Deluxe Edition", "Limited Edition"],
                },
                {
                    "name": "Vinyl",
                    "qty": "4",
                    "text": "Magenta Transparent, Blue Liquid Filled",
                    "descriptions": ["LP", "Numbered"],
                },
            ],
        },
        # 2. Picture Disc via description, 7" single, 45 RPM
        {
            "release_id": 2,
            "title": "Pic Seven",
            "formats": [
                {
                    "name": "Vinyl",
                    "qty": "1",
                    "text": "",
                    "descriptions": ['7"', "Single", "45 RPM", "Picture Disc"],
                }
            ],
        },
        # 3. Splatter via format text, 4xLP+, 180g + Gatefold in All Media
        {
            "release_id": 3,
            "title": "Splatter Quad",
            "formats": [
                {"name": "All Media", "qty": "1", "text": "180 gram, Gatefold", "descriptions": []},
                {
                    "name": "Vinyl",
                    "qty": "4",
                    "text": "Clear With Blue & White Splatter",
                    "descriptions": ["LP", "Remastered"],
                },
            ],
        },
        # 4. Marble / Swirl / Galaxy via format text, 3xLP, Reissue
        {
            "release_id": 4,
            "title": "Swirl Triple",
            "formats": [
                {
                    "name": "Vinyl",
                    "qty": "3",
                    "text": "Gold Metallic Marble",
                    "descriptions": ["LP", "Reissue"],
                }
            ],
        },
        # 5. Translucent / Clear via pressing override (overrides plain black format), 2xLP
        {
            "release_id": 5,
            "title": "Override Smoke",
            "formats": [{"name": "Vinyl", "qty": "2", "text": "", "descriptions": ["LP"]}],
        },
        # 6. Solid Colored via Silver Nugget (no literal 'color' word), 1xLP, Repress + Etched
        {
            "release_id": 6,
            "title": "Silver Single",
            "formats": [
                {
                    "name": "Vinyl",
                    "qty": "1",
                    "text": "Silver Nugget",
                    "descriptions": ["LP", "Repress", "Etched"],
                }
            ],
        },
        # 7. Classic Black, 1xLP, tracked edition makes it count as Numbered
        {
            "release_id": 7,
            "title": "Black Standard",
            "formats": [
                {
                    "name": "Vinyl",
                    "qty": "1",
                    "text": "180g",
                    "descriptions": ["LP", "Special Edition"],
                }
            ],
        },
    ]
    pressing_overrides = {
        5: {
            "release_id": 5,
            "packaging": "2lp",
            "discs": [
                {"label": "Disc 1", "finish": "smoke", "base": "#c4c9cf", "secondary": "#2c313a"},
                {"label": "Disc 2", "finish": "black", "base": "#151619", "secondary": "#2a2d33"},
            ],
        }
    }
    release_editions = {
        7: {"release_id": 7, "edition_number": "42", "edition_total": 500},
    }

    pb = compute_pressing_breakdown(
        releases,
        pressing_overrides=pressing_overrides,
        release_editions=release_editions,
    )

    assert pb["total_discs"] == 4 + 1 + 4 + 3 + 2 + 1 + 1  # 16
    assert pb["colored_count"] == 6
    assert pb["standard_black_count"] == 1
    assert [b["label"] for b in pb["by_finish"]] == [
        "Liquid-Filled",
        "Picture Disc",
        "Splatter",
        "Marble / Swirl / Galaxy",
        "Translucent / Clear",
        "Solid Colored",
        "Classic Black",
    ]
    assert all(b["count"] == 1 for b in pb["by_finish"])

    configs = {b["label"]: b["count"] for b in pb["by_disc_config"]}
    assert configs == {
        "Box Set": 1,
        "4×LP+": 1,
        "3×LP": 1,
        "2×LP": 1,
        "1×LP": 2,
        '7" / 10"': 1,
    }

    traits = {b["label"]: b["count"] for b in pb["by_edition_trait"]}
    assert traits["Limited Edition"] == 1
    assert traits["Numbered"] == 2  # rel 1 (desc) + rel 7 (release_editions)
    assert traits["Box Set"] == 1
    assert traits["Deluxe / Special"] == 2  # rel 1 (Deluxe) + rel 7 (Special Edition)
    assert traits["180g Heavyweight"] == 2  # rel 3 + rel 7
    assert traits["Gatefold"] == 1
    assert traits["45 RPM"] == 1
    assert traits["Remastered / Etched"] == 2  # rel 3 + rel 6
    assert traits["Reissue / Repress"] == 2  # rel 4 + rel 6


def test_rarity_and_demand_insights_and_edition_stamps():
    releases = [
        {
            "release_id": 10,
            "title": "Ultra Rare",
            "artists": ["A"],
            "year": 2024,
            "formats": [{"name": "Vinyl", "qty": "2", "text": "Clear", "descriptions": ["LP"]}],
            "community": {"have": 3, "want": 30},  # excluded from preferred have>=5 demand pool
            "num_for_sale": 0,
            "lowest_price": None,
        },
        {
            "release_id": 20,
            "title": "Grail Press",
            "artists": ["B"],
            "year": 2023,
            "formats": [{"name": "Vinyl", "qty": "1", "text": "Red", "descriptions": ["LP"]}],
            "community": {"have": 10, "want": 50},  # ratio 5.0
            "num_for_sale": 0,
            "lowest_price": None,
        },
        {
            "release_id": 30,
            "title": "Hot Demand",
            "artists": ["C"],
            "year": 2022,
            "formats": [{"name": "Vinyl", "qty": "1", "text": "", "descriptions": ["LP"]}],
            "community": {"have": 20, "want": 40},  # ratio 2.0
            "num_for_sale": 5,
            "lowest_price": 45.0,
        },
        {
            "release_id": 40,
            "title": "Common LP",
            "artists": ["D"],
            "year": 2021,
            "formats": [{"name": "Vinyl", "qty": "1", "text": "", "descriptions": ["LP"]}],
            "community": {"have": 200, "want": 80},  # ratio 0.4
            "num_for_sale": None,  # unknown, must NOT count as off-market
            "lowest_price": 25.0,
        },
        {
            "release_id": 50,
            "title": "Untracked",
            "artists": ["E"],
            "year": 2025,
            "formats": [{"name": "Vinyl", "qty": "1", "text": "", "descriptions": ["LP"]}],
            "community": {"have": 0, "want": 12},
            "num_for_sale": 1,
            "lowest_price": 30.0,
        },
    ]
    editions = {
        10: {"release_id": 10, "edition_number": "42", "edition_total": 500},
        20: {"release_id": 20, "edition_number": "77", "edition_total": None},
        30: {"release_id": 30, "edition_number": None, "edition_total": 300},
    }

    stats = compute_portfolio_stats(
        releases=releases,
        purchases_by_rid={},
        last_known_prices={20: 150.0},
        price_snapshots=[],
        portfolio_snapshots=[],
        preorders=[],
        unassigned=[],
        limit=10,
        release_editions=editions,
    )

    assert [r["release_id"] for r in stats["rarest_pressings"]] == [10, 20, 30, 40]
    assert stats["rarest_pressings"][0]["edition_stamp"] == "#42 / 500"
    assert stats["rarest_pressings"][0]["pressing_label"] == "2×LP · Translucent / Clear"
    assert stats["rarest_pressings"][1]["edition_stamp"] == "#77"
    assert stats["rarest_pressings"][1]["display_price"] == 150.0
    assert stats["rarest_pressings"][2]["edition_stamp"] == "Ltd. 300"
    assert stats["rarest_pressings"][3]["edition_stamp"] is None

    # have >= 5 preferred pool excludes release 10 (have=3)
    assert [r["release_id"] for r in stats["highest_demand"]] == [20, 30, 40]
    assert stats["highest_demand"][0]["want_have_ratio"] == 5.0

    assert stats["rarity_summary"] == {
        "tracked_count": 4,
        "median_have": 15,  # median of [3, 10, 20, 200]
        "high_demand_count": 3,  # rel 10, 20, 30
        "off_market_count": 2,  # rel 10, 20 (rel 40 has None)
        "numbered_count": 3,  # rel 10, 20, 30
    }

    # Fallback when no release has have >= 5
    small_stats = compute_portfolio_stats(
        releases=[
            {
                "release_id": 99,
                "title": "Micro Press",
                "formats": [{"name": "Vinyl", "qty": "1", "descriptions": ["LP"]}],
                "community": {"have": 2, "want": 9},
                "num_for_sale": 0,
            }
        ],
        purchases_by_rid={},
        last_known_prices={},
        price_snapshots=[],
        portfolio_snapshots=[],
        preorders=[],
        unassigned=[],
    )
    assert [r["release_id"] for r in small_stats["highest_demand"]] == [99]
    assert small_stats["highest_demand"][0]["want_have_ratio"] == 4.5
