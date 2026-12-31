from __future__ import annotations

from pathlib import Path
from typing import Any

from fastapi.testclient import TestClient

from app.config import Settings
from app.db import VinylStore
from app.main import create_app
from app.services.llm_client import LLMError
from app.services.year_in_vinyl import (
    _build_narrative_prompt_payload,
    compute_year_in_vinyl,
    is_narrative_public_safe,
    parse_date_parts,
)


class FakeLLMClient:
    def __init__(self, *, configured: bool = True, fail: bool = False) -> None:
        self.api_key = "fake-key" if configured else None
        self.default_model = "fake/liner-model"
        self.fail = fail
        self.calls: list[list[dict[str, Any]]] = []

    @property
    def is_configured(self) -> bool:
        return bool(self.api_key)

    async def chat_json(self, messages, **_kwargs):
        self.calls.append(messages)
        if self.fail:
            raise LLMError("upstream boom")
        return (
            {
                "headline": "Amber Wax and Collector Pressings",
                "summary": (
                    "A focused year anchored by colored soundtracks and one quiet spring pause."
                ),
                "highlights": [
                    "Colored pressings outnumbered classic black sleeves.",
                    "A rare off-market soundtrack joined the shelf.",
                ],
            },
            {"model": self.default_model},
        )


def _make_release(
    rid: int,
    *,
    title: str,
    artists: list[str],
    date_added: str | None = "2026-01-10T12:00:00Z",
    year: int | None = 2024,
    rating: int = 0,
    styles: list[str] | None = None,
    genres: list[str] | None = None,
    labels: list[dict[str, str]] | None = None,
    formats: list[dict[str, Any]] | None = None,
    tracklist: list[dict[str, str]] | None = None,
    community: dict[str, Any] | None = None,
    lowest_price: float | None = None,
    num_for_sale: int | None = None,
    cover_image: str | None = None,
) -> dict[str, Any]:
    return {
        "instance_id": rid * 10,
        "release_id": rid,
        "folder_id": 1,
        "date_added": date_added,
        "rating": rating,
        "title": title,
        "artists": artists,
        "year": year,
        "genres": genres if genres is not None else ["Stage & Screen"],
        "styles": styles if styles is not None else ["Soundtrack"],
        "labels": labels
        if labels is not None
        else [{"name": "Press Lab (2)", "catno": f"PL-{rid}"}],
        "formats": formats
        if formats is not None
        else [{"name": "Vinyl", "qty": "1", "text": "Red Splatter", "descriptions": ["LP"]}],
        "cover_image": cover_image or f"https://example.invalid/{rid}.jpg",
        "thumb": None,
        "master_id": None,
        "tracklist": tracklist if tracklist is not None else [],
        "identifiers": [],
        "community": community if community is not None else {},
        "videos": [],
        "notes": [],
        "media_condition": None,
        "sleeve_condition": None,
        "notes_text": "SECRET RAW NOTE DO NOT SEND TO LLM",
        "lowest_price": lowest_price,
        "num_for_sale": num_for_sale,
        "price_updated_at": None,
        "details_fetched_at": None,
        "synced_at": None,
    }


def _build_app(tmp_path: Path, *, llm: FakeLLMClient | None = None):
    store = VinylStore(tmp_path / "vinyl.db")
    settings = Settings(
        db_path=tmp_path / "vinyl.db",
        data_dir=tmp_path,
        static_dir=tmp_path / "static",
        discogs_token="",
        discogs_username="",
        discogs_env_file=None,
        legacy_vinyl_dir=None,
        enable_scheduler=False,
    )
    app = create_app(
        settings=settings,
        store=store,
        llm_client=llm or FakeLLMClient(configured=False),  # type: ignore[arg-type]
    )
    return store, app


def test_parse_date_parts_handles_valid_and_malformed():
    assert parse_date_parts("2026-03-14") == (2026, 3, 14, "2026-03-14")
    assert parse_date_parts("2026-03-14T22:15:00Z") == (2026, 3, 14, "2026-03-14")
    assert parse_date_parts("2026-03-14T22:15:00+09:00") == (2026, 3, 14, "2026-03-14")
    assert parse_date_parts("2026-07") == (2026, 7, None, "2026-07")
    assert parse_date_parts("2025") == (2025, None, None, "2025")
    assert parse_date_parts("2026-02-30") == (0, None, None, None)
    assert parse_date_parts("not-a-date") == (0, None, None, None)
    assert parse_date_parts(None) == (0, None, None, None)


def test_compute_year_in_vinyl_full_metrics_and_edge_cases():
    releases = [
        # 2025 release establishing returning artist & returning retailer
        _make_release(
            100,
            title="Harbor Echo",
            artists=["Mina Sato (2)"],
            date_added="2025-05-01T00:00:00Z",
            year=2020,
            rating=4,
            formats=[{"name": "Vinyl", "qty": "1", "text": "Black", "descriptions": ["LP"]}],
            community={"have": 400, "want": 100},
            lowest_price=30.0,
            num_for_sale=4,
        ),
        # 2026 vinyl #1 (returning artist, new retailer, JPY, #014/500, 180g gatefold 2LP)
        _make_release(
            201,
            title="Starlight Pulse",
            artists=["Mina Sato"],
            date_added="2026-01-20T00:00:00Z",
            year=2025,
            rating=5,
            formats=[
                {
                    "name": "Vinyl",
                    "qty": "2",
                    "text": "Crimson Splatter, 180g, Gatefold",
                    "descriptions": ["LP", "Limited Edition", "Numbered"],
                }
            ],
            tracklist=[
                {"position": "", "title": "Side One Heading", "duration": "", "type": "heading"},
                {"position": "A1", "title": "Dawn", "duration": "3:30", "type": "track"},
                {"position": "B1", "title": "Dusk", "duration": "4:00", "type": "track"},
                {"position": "C1", "title": "Orbit", "duration": "bad", "type": "track"},
                {"position": "D1", "title": "Long Finale", "duration": "1:00:00", "type": "track"},
            ],
            community={"have": 120, "want": 360},
            lowest_price=110.0,
            num_for_sale=0,
        ),
        # 2026 vinyl #2 (fallback date_added, new artist, A/P artist proof, Box Set 200g trifold)
        _make_release(
            202,
            title="Cobalt Signal Box",
            artists=["Tomasz K."],
            date_added="2026-04-10T10:00:00Z",
            year=1999,
            rating=4,
            formats=[
                {
                    "name": "Vinyl",
                    "qty": "1",
                    "text": "Cobalt Galaxy, 200g, Trifold Box Set",
                    "descriptions": ["Box Set", "LP", "Numbered"],
                }
            ],
            tracklist=[
                {"position": "A1", "title": "Intro", "duration": "2:00", "type": "track"},
            ],
            community={"have": 300, "want": 150},
            lowest_price=40.0,
            num_for_sale=3,
        ),
        # 2026 vinyl #3 (new month Jul after dry spell, classic black)
        _make_release(
            203,
            title="Cedar Rain",
            artists=["Nora Holm"],
            date_added="2026-07-19T10:00:00Z",
            year=2026,
            rating=5,
            formats=[{"name": "Vinyl", "qty": "1", "text": "Black", "descriptions": ["LP"]}],
            community={"have": 500, "want": 50},
            lowest_price=28.0,
            num_for_sale=5,
        ),
        # 2026 CD (included when passed in shelf releases, excluded from vinyl width/weight)
        _make_release(
            204,
            title="Starlight Pulse Extras",
            artists=["Mina Sato"],
            date_added="2026-08-05T10:00:00Z",
            year=2026,
            rating=0,
            formats=[{"name": "CD", "qty": "2", "text": "", "descriptions": ["Album"]}],
            community={"have": 200, "want": 100},
            lowest_price=20.0,
            num_for_sale=2,
        ),
        # Undated release (malformed date_added, no purchase)
        _make_release(
            205,
            title="Ghost Entry",
            artists=["Unknown"],
            date_added="not-a-date",
        ),
    ]
    purchases = {
        100: {
            "release_id": 100,
            "price_usd": 25.0,
            "retailer": "Harbor Wax",
            "purchase_date": "2025-05-02",
            "currency": "USD",
        },
        201: {
            "release_id": 201,
            "price_usd": 50.0,
            "retailer": "Kyoto Shop",
            "purchase_date": "2026-01-15",
            "currency": "JPY",
        },
        202: {
            "release_id": 202,
            "price_usd": 80.0,
            "retailer": "Harbor Wax",
            "purchase_date": None,
            "currency": "EUR",
        },
        203: {
            "release_id": 203,
            "price_usd": 20.0,
            "retailer": "Signal Direct",
            "purchase_date": "2026-07-19",
            "currency": "USD",
        },
        204: {
            "release_id": 204,
            "price_usd": 15.0,
            "retailer": "Kyoto Shop",
            "purchase_date": "2026-08-05",
            "currency": "JPY",
        },
    }
    preorders = [
        {
            "id": 1,
            "title": "Starlight Pulse",
            "price_usd": 50.0,
            "retailer": "Kyoto Shop",
            "order_date": "2025-10-01",
            "status": "arrived",
            "linked_release_id": 201,
            "updated_at": "2026-01-15T12:00:00Z",
        },
        # Invalid wait (>1800 days) should be ignored
        {
            "id": 2,
            "title": "Ancient Order",
            "price_usd": 30.0,
            "retailer": "Old Shop",
            "order_date": "2018-01-01",
            "status": "arrived",
            "linked_release_id": None,
            "updated_at": "2026-02-01T12:00:00Z",
        },
    ]
    series = {
        201: {"series_name": "Starlight Saga", "media_type": "anime"},
        204: {"series_name": "Starlight Saga", "media_type": "anime"},
        202: {"series_name": "Cobalt Gear", "media_type": "game"},
    }
    editions = {
        201: {"edition_number": "014", "edition_total": 500},
        202: {"edition_number": "A/P", "edition_total": 25},
    }
    cover_palettes = {
        201: {
            "primary": "#cc3344",
            "secondary": "#221111",
            "accent": "#ee5566",
            "is_monochrome": False,
        },
        202: {
            "primary": "#2244aa",
            "secondary": "#111828",
            "accent": "#5588ee",
            "is_monochrome": False,
        },
        203: {
            "primary": "#444444",
            "secondary": "#222222",
            "accent": "#aaaaaa",
            "is_monochrome": True,
        },
    }

    res = compute_year_in_vinyl(
        releases,
        purchases,
        {},
        preorders,
        release_series=series,
        release_editions=editions,
        cover_palettes=cover_palettes,
        year=2026,
        confirmed_only=False,
        floor=2.0,
    )

    assert res["available_years"] == [2026, 2025]
    assert res["selected_year"] == 2026
    assert res["undated_count"] == 1
    assert res["fallback_dated_count"] == 1

    # Footprint: 3 vinyl (2+1+1 = 4 LPs) + 1 CD release (2 CDs) = 6 discs
    fp = res["footprint"]
    assert fp["total_records"] == 4
    assert fp["total_discs"] == 6
    assert fp["vinyl_count"] == 3
    assert fp["non_vinyl_count"] == 1
    assert fp["unit_counts"] == ["4 LPs", "2 CDs"]

    # Match exact shelfFacts.ts constants for the 3 vinyl releases:
    # 201: 2 * (180+10) + 220 + 8 = 608g, 2 * (2.0+0.2) + 3.5 + 0.15 = 8.05mm
    # 202: 1 * (200+10) + 330 + 8 + 500 = 1048g, 1 * (2.2+0.2) + 5.0 + 0.15 + 15.0 = 22.55mm
    # 203: 1 * (140+10) + 110 + 8 = 268g, 1 * (1.6+0.2) + 2.0 + 0.15 = 3.95mm
    expected_g = 608 + 1048 + 268
    expected_cm = round((8.05 + 22.55 + 3.95) / 10.0, 1)
    assert fp["weight_kg"] == round(expected_g / 1000.0, 2)
    assert fp["shelf_width_cm"] == expected_cm
    assert fp["kallax_cubes"] == round(expected_cm / 33.0, 2)

    # Rhythm: Jan (1), Apr (1), Jul (1), Aug (1) -> streak=2 (Jul-Aug),
    # dry spell Apr 10 -> Jul 19 = 100 days
    assert res["active_months"] == 4
    assert res["longest_month_streak"] == 2
    assert res["longest_dry_spell_days"] == 100
    assert res["first_pickup"]["release_id"] == 201
    assert res["last_pickup"]["release_id"] == 204

    # Listening: heading skipped, "bad" skipped, 3:30 + 4:00 + 1:00:00 + 2:00 = 4170s
    assert res["listening"]["total_tracks"] == 5
    assert res["listening"]["timed_tracks"] == 4
    assert res["listening"]["total_duration_seconds"] == 4170
    # Sides: 201 has A,B,C,D (4), 202 has A (1), 203 fallback 1*2 (2), 204 is CD (0) -> 7
    assert res["listening"]["total_sides"] == 7

    # Palette swatches
    assert {s["key"] for s in res["palette_swatches"]} == {"crimson", "cobalt", "mono"}

    # Pressing (vinyl only: 2 colored, 1 classic black)
    assert res["pressing"]["colored_count"] == 2
    assert res["pressing"]["classic_black_count"] == 1
    assert res["pressing"]["colored_pct"] == 66.7

    # New vs returning artists
    assert res["taste"]["new_artists_count"] == 2  # Tomasz K., Nora Holm
    assert res["taste"]["returning_artists_count"] == 1  # Mina Sato
    assert res["taste"]["oldest_release"]["release_id"] == 202
    assert res["taste"]["newest_release"]["year"] == 2026

    # Ledger
    ledger = res["ledger"]
    assert ledger is not None
    assert ledger["priced_count"] == 4
    assert ledger["total_spend_usd"] == 165.0
    assert ledger["priciest_pickup"]["release_id"] == 202
    assert ledger["best_bargain"]["release_id"] == 204
    assert ledger["biggest_gainer"]["release_id"] == 201
    assert {c["code"] for c in ledger["currencies"]} == {"JPY", "EUR", "USD"}

    # Retailers (Kyoto Shop & Signal Direct are new; Harbor Wax returned from 2025)
    retailers = res["retailers"]
    assert retailers is not None
    assert retailers["new_retailers_count"] == 2
    ret_map = {r["label"]: r for r in retailers["top_retailers"]}
    assert ret_map["Harbor Wax"]["is_new"] is False
    assert ret_map["Kyoto Shop"]["is_new"] is True

    # Franchises
    assert res["franchises"]["tagged_count"] == 3
    assert res["franchises"]["top_franchises"][0]["name"] == "Starlight Saga"

    # Editions: ignores "A/P", picks 014
    assert res["editions"]["numbered_count"] == 2
    assert res["editions"]["tracked_number_count"] == 2
    assert res["editions"]["lowest_numbered"]["release_id"] == 201

    # Preorder wait: 2025-10-01 -> 2026-01-15 = 106 days
    assert res["preorders"]["arrived_count"] == 1
    assert res["preorders"]["avg_wait_days"] == 106.0
    assert res["preorders"]["longest_wait"]["wait_days"] == 106

    # Rarity & ratings
    assert res["rarity"]["rarest_pickup"]["release_id"] == 201
    assert res["rarity"]["most_wanted_pickup"]["release_id"] == 201
    assert res["rarity"]["off_market_count"] == 1
    assert res["ratings"]["rated_count"] == 3
    assert res["ratings"]["five_star_count"] == 2

    # Confirmed-only mode drops fallback record 202
    conf = compute_year_in_vinyl(
        releases,
        purchases,
        {},
        preorders,
        year=2026,
        confirmed_only=True,
        floor=2.0,
    )
    assert conf["footprint"]["total_records"] == 3
    assert conf["fallback_dated_count"] == 0
    assert conf["undated_count"] == 2  # 202 + 205

    # Empty requested year keeps available_years intact
    empty = compute_year_in_vinyl(releases, purchases, {}, preorders, year=2019)
    assert empty["available_years"] == [2026, 2025]
    assert empty["selected_year"] == 2019
    assert empty["footprint"]["total_records"] == 0
    assert empty["ledger"] is None


def test_compute_year_in_vinyl_discogs_only_omits_tier_b():
    releases = [
        _make_release(
            301,
            title="Plain Pressing",
            artists=["Solo Artist"],
            date_added="2026-06-01T00:00:00Z",
            formats=[{"name": "Vinyl", "qty": "1", "text": "Black", "descriptions": ["LP"]}],
            community={},
        )
    ]
    res = compute_year_in_vinyl(releases, {}, {}, [], year=2026)
    assert res["footprint"]["total_records"] == 1
    assert res["rarity"] is None
    assert res["ledger"] is None
    assert res["retailers"] is None
    assert res["franchises"] is None
    assert res["editions"] is None
    assert res["preorders"] is None
    assert res["ratings"] is None
    assert res["longest_dry_spell_days"] is None


def test_year_in_vinyl_api_and_narrative_lifecycle(tmp_path: Path):
    llm = FakeLLMClient(configured=True)
    store, app = _build_app(tmp_path, llm=llm)
    store.upsert_release(
        _make_release(
            401,
            title="Horizon LP",
            artists=["Echo Trio"],
            date_added="2026-03-01T00:00:00Z",
            community={"have": 150, "want": 200},
            lowest_price=60.0,
            num_for_sale=2,
        )
    )
    store.upsert_purchase(401, price_usd=40.0, retailer="Northside", purchase_date="2026-03-01")

    with TestClient(app) as client:
        # Cross-origin CSRF blocked on POST
        csrf_resp = client.post(
            "/api/stats/year-in-vinyl/2026/narrative",
            json={"confirmed_only": False, "force": False},
            headers={"Origin": "https://evil.example"},
        )
        assert csrf_resp.status_code == 403

        # Empty year returns 400
        empty_resp = client.post(
            "/api/stats/year-in-vinyl/2020/narrative",
            json={"confirmed_only": False, "force": False},
        )
        assert empty_resp.status_code == 400

        # GET recap before narrative exists
        r1 = client.get("/api/stats/year-in-vinyl")
        assert r1.status_code == 200
        body1 = r1.json()
        assert body1["selected_year"] == 2026
        assert body1["narrative"] is None
        assert body1["llm_configured"] is True

        # Generate narrative
        gen1 = client.post(
            "/api/stats/year-in-vinyl/2026/narrative",
            json={"confirmed_only": False, "force": False},
        )
        assert gen1.status_code == 200
        assert gen1.json()["headline"] == "Amber Wax and Collector Pressings"
        assert gen1.json()["stale"] is False
        assert len(llm.calls) == 1
        # Verify privacy: raw Discogs notes and financial/retailer/preorder fields stay local
        sent_text = str(llm.calls[0])
        assert "SECRET RAW NOTE DO NOT SEND TO LLM" not in sent_text
        assert "Northside" not in sent_text
        assert "retailer_count" not in sent_text
        assert "cohort_gain_pct" not in sent_text
        assert "longest_preorder_wait_days" not in sent_text

        # Cache hit avoids calling LLM again
        gen2 = client.post(
            "/api/stats/year-in-vinyl/2026/narrative",
            json={"confirmed_only": False, "force": False},
        )
        assert gen2.status_code == 200
        assert len(llm.calls) == 1

        # Mutating collection makes cached narrative stale
        store.upsert_release(
            _make_release(
                402,
                title="Second Horizon LP",
                artists=["Echo Trio"],
                date_added="2026-09-01T00:00:00Z",
            )
        )
        r2 = client.get("/api/stats/year-in-vinyl?year=2026")
        assert r2.status_code == 200
        assert r2.json()["narrative"]["stale"] is True

        # Force regenerate clears stale
        gen3 = client.post(
            "/api/stats/year-in-vinyl/2026/narrative",
            json={"confirmed_only": False, "force": True},
        )
        assert gen3.status_code == 200
        assert gen3.json()["stale"] is False
        assert len(llm.calls) == 2

        # LLM error maps to 502
        llm.fail = True
        err_resp = client.post(
            "/api/stats/year-in-vinyl/2026/narrative",
            json={"confirmed_only": False, "force": True},
        )
        assert err_resp.status_code == 502


def test_year_in_vinyl_narrative_unconfigured_returns_503(tmp_path: Path):
    store, app = _build_app(tmp_path, llm=FakeLLMClient(configured=False))
    store.upsert_release(
        _make_release(501, title="Solo LP", artists=["Solo"], date_added="2026-04-01T00:00:00Z")
    )
    with TestClient(app) as client:
        resp = client.post(
            "/api/stats/year-in-vinyl/2026/narrative",
            json={"confirmed_only": False, "force": False},
        )
        assert resp.status_code == 503


def test_narrative_prompt_payload_excludes_private_fields():
    summary = {
        "selected_year": 2026,
        "date_mode": "all",
        "footprint": {"total_records": 3, "total_discs": 5, "unit_counts": ["5 LPs"]},
        "pressing": {"colored_pct": 66.7, "top_finish": "Splatter"},
        "active_months": 2,
        "peak_month": {"label": "May", "count": 2, "spend_usd": 120.0},
        "longest_month_streak": 2,
        "longest_dry_spell_days": 30,
        "first_pickup": {"title": "First LP"},
        "last_pickup": {"title": "Last LP"},
        "palette_swatches": [{"label": "Crimson & Rose", "count": 2}],
        "taste": {
            "top_styles": [{"label": "Soundtrack"}],
            "top_artists": [{"label": "Composer A", "count": 2, "is_new": True}],
            "new_artists_count": 2,
            "oldest_release": {"year": 1999},
            "newest_release": {"year": 2026},
            "median_release_year": 2022,
        },
        "rarity": {
            "rarest_pickup": {"title": "Rare LP", "have": 40, "want": 120},
            "off_market_count": 1,
        },
        "franchises": {"top_franchises": [{"name": "Starlight Saga"}]},
        "editions": {"lowest_numbered": {"title": "Rare LP", "edition_stamp": "#004 / 100"}},
        "ledger": {
            "currencies": [{"code": "USD"}],
            "cohort_gain_pct": 42.5,
            "biggest_gainer": {"title": "Secret Gainer"},
        },
        "retailers": {"total_retailers": 3, "new_retailers_count": 2},
        "preorders": {"longest_wait": {"wait_days": 145}},
    }
    prompt_payload = _build_narrative_prompt_payload(summary)
    assert prompt_payload["rarest_pickup"]["title"] == "Rare LP"
    assert prompt_payload["lowest_numbered"]["stamp"] == "#004 / 100"
    assert prompt_payload["top_franchises"] == ["Starlight Saga"]
    for private_key in (
        "retailer_count",
        "new_retailers_count",
        "currencies",
        "cohort_gain_pct",
        "biggest_gainer",
        "longest_preorder_wait_days",
        "spend_usd",
    ):
        assert private_key not in prompt_payload


def test_is_narrative_public_safe_filters_financial_and_retailer_terms():
    clean = {
        "headline": "Amber Sleeves and Rare Pressings",
        "summary": (
            "Against a quiet spring, colored wax dominated the shelf with numbered "
            "soundtrack editions and costume-drama scores."
        ),
        "highlights": [
            "Splatter pressings outnumbered classic black records.",
            "Median release year settled in the 2020s.",
        ],
    }
    assert is_narrative_public_safe(clean) is True
    assert is_narrative_public_safe(None) is False
    assert is_narrative_public_safe({}) is False
    assert is_narrative_public_safe({"headline": "", "summary": "", "highlights": []}) is False

    unsafe_samples = [
        {"headline": "Spending Surge", "summary": "Good year.", "highlights": []},
        {"headline": "Good year", "summary": "Paid $450 total.", "highlights": []},
        {"headline": "Good year", "summary": "Imported at €40.", "highlights": []},
        {"headline": "Good year", "summary": "Found for £30.", "highlights": []},
        {"headline": "Good year", "summary": "Ordered in ¥5000.", "highlights": []},
        {"headline": "Good year", "summary": "Top USD haul.", "highlights": []},
        {"headline": "Good year", "summary": "Big gain this year.", "highlights": []},
        {"headline": "Good year", "summary": "Fine.", "highlights": ["A great bargain pickup."]},
        {"headline": "Good year", "summary": "New retailer added.", "highlights": []},
        {"headline": "Good year", "summary": "A long preorder wait.", "highlights": []},
        {"headline": "Good year", "summary": "A long pre-order wait.", "highlights": []},
        {"headline": "Good year", "summary": "Filed every receipt.", "highlights": []},
    ]
    for sample in unsafe_samples:
        assert is_narrative_public_safe(sample) is False, f"Expected unsafe: {sample}"
