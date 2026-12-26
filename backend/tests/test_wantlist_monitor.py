from __future__ import annotations

import asyncio
from datetime import datetime, timedelta, timezone
from pathlib import Path

from app.db import VinylStore
from app.services.wantlist_monitor import WantlistMonitorService, evaluate_wantlist_alert


class FakeSyncState:
    is_running = False


class FakeStatsClient:
    def __init__(self, stats_sequence: dict[int, list[dict]]) -> None:
        self.is_configured = True
        self._seq = {k: list(v) for k, v in stats_sequence.items()}
        self.calls: list[tuple[int, str]] = []

    async def get_marketplace_stats(
        self,
        release_id: int,
        currency: str = "USD",
        *,
        priority: str = "high",
    ) -> dict:
        self.calls.append((release_id, priority))
        items = self._seq[release_id]
        if len(items) > 1:
            return items.pop(0)
        return items[0]


def test_evaluate_alert_rules_and_cooldown():
    now = datetime(2026, 12, 20, 12, 0, tzinfo=timezone.utc)

    # Target hit
    d = evaluate_wantlist_alert(
        old_price=150.0,
        new_price=110.0,
        old_num_for_sale=3,
        new_num_for_sale=4,
        prev_all_time_low=140.0,
        target_price_usd=120.0,
        alert_on_back_in_stock=True,
        drop_pct_threshold=15.0,
        last_alerted_price=None,
        last_alerted_at=None,
        cooldown_hours=24,
        now_dt=now,
    )
    assert d is not None and d.alert_type == "target_hit"

    # Junk price <= floor ignored for price rules
    d_junk = evaluate_wantlist_alert(
        old_price=100.0,
        new_price=1.5,
        old_num_for_sale=2,
        new_num_for_sale=2,
        prev_all_time_low=100.0,
        target_price_usd=50.0,
        alert_on_back_in_stock=True,
        drop_pct_threshold=15.0,
        last_alerted_price=None,
        last_alerted_at=None,
        cooldown_hours=24,
        floor=2.0,
        now_dt=now,
    )
    assert d_junk is None

    # Back in stock bypasses cooldown
    recent = (now - timedelta(hours=2)).isoformat()
    d_stock = evaluate_wantlist_alert(
        old_price=None,
        new_price=180.0,
        old_num_for_sale=0,
        new_num_for_sale=1,
        prev_all_time_low=180.0,
        target_price_usd=None,
        alert_on_back_in_stock=True,
        drop_pct_threshold=15.0,
        last_alerted_price=180.0,
        last_alerted_at=recent,
        cooldown_hours=24,
        now_dt=now,
    )
    assert d_stock is not None and d_stock.alert_type == "back_in_stock"

    # Cooldown suppresses minor drop, allows meaningful lower drop (>= $1 and >= 3%)
    d_suppressed = evaluate_wantlist_alert(
        old_price=100.0,
        new_price=98.0,
        old_num_for_sale=2,
        new_num_for_sale=2,
        prev_all_time_low=100.0,
        target_price_usd=100.0,
        alert_on_back_in_stock=True,
        drop_pct_threshold=15.0,
        last_alerted_price=100.0,
        last_alerted_at=recent,
        cooldown_hours=24,
        now_dt=now,
    )
    assert d_suppressed is None

    d_lower = evaluate_wantlist_alert(
        old_price=100.0,
        new_price=95.0,
        old_num_for_sale=2,
        new_num_for_sale=2,
        prev_all_time_low=100.0,
        target_price_usd=100.0,
        alert_on_back_in_stock=True,
        drop_pct_threshold=15.0,
        last_alerted_price=100.0,
        last_alerted_at=recent,
        cooldown_hours=24,
        now_dt=now,
    )
    assert d_lower is not None and d_lower.alert_type == "target_hit"

    # Silent suppresses everything
    d_silent = evaluate_wantlist_alert(
        old_price=150.0,
        new_price=80.0,
        old_num_for_sale=0,
        new_num_for_sale=3,
        prev_all_time_low=150.0,
        target_price_usd=100.0,
        alert_on_back_in_stock=True,
        drop_pct_threshold=15.0,
        last_alerted_price=None,
        last_alerted_at=None,
        cooldown_hours=24,
        silent=True,
        now_dt=now,
    )
    assert d_silent is None


async def test_change_only_events_and_replace_wantlist_preserves_tracking(tmp_path: Path):
    store = VinylStore(tmp_path / "vinyl.db")
    base_item = {
        "want_id": 1001,
        "release_id": 1001,
        "date_added": "2026-01-01T00:00:00Z",
        "title": "Grail OST",
        "artists": ["Composer"],
        "year": 2024,
        "genres": ["Stage & Screen"],
        "styles": ["Soundtrack"],
        "labels": [],
        "formats": [],
    }
    store.replace_wantlist([base_item])
    store.update_settings({"wantlist_restock_only_alerts": False})
    store.upsert_wantlist_watch(1001, {"priority": "high", "target_price_usd": 100.0})

    client = FakeStatsClient(
        {
            1001: [
                {"lowest_price": 150.0, "num_for_sale": 3, "blocked_from_sale": False},
                {"lowest_price": 150.0, "num_for_sale": 3, "blocked_from_sale": False},
                {"lowest_price": 95.0, "num_for_sale": 2, "blocked_from_sale": False},
            ]
        }
    )
    monitor = WantlistMonitorService(store, client, FakeSyncState(), enable_scheduler=False)

    # First check is auto-silenced baseline -> 1 event, 0 alerts
    item1, alert1 = await monitor.check_single(1001)
    assert alert1 is None
    assert item1["lowest_price"] == 150.0
    assert len(store.list_wantlist_price_events(1001)) == 1

    # Identical second check -> still 1 event (change-only compression), 0 alerts
    _, alert2 = await monitor.check_single(1001)
    assert alert2 is None
    assert len(store.list_wantlist_price_events(1001)) == 1

    # Third check drops below target -> 2 events, target_hit alert created
    item3, alert3 = await monitor.check_single(1001)
    assert alert3 is not None
    assert alert3["alert_type"] == "target_hit"
    assert item3["prev_lowest_price"] == 150.0
    assert item3["all_time_low"] == 95.0
    assert item3["all_time_high"] == 150.0
    assert len(store.list_wantlist_price_events(1001)) == 2

    # replace_wantlist must preserve tracked price stats AND watch config
    updated_meta = dict(base_item, title="Grail OST (Remastered)")
    store.replace_wantlist([updated_meta])
    after_sync = store.get_wantlist_item(1001)
    assert after_sync["title"] == "Grail OST (Remastered)"
    assert after_sync["lowest_price"] == 95.0
    assert after_sync["all_time_low"] == 95.0
    assert after_sync["priority"] == "high"
    assert after_sync["target_price_usd"] == 100.0


def test_due_items_priority_and_paused_skip(tmp_path: Path):
    store = VinylStore(tmp_path / "vinyl.db")
    store.replace_wantlist(
        [
            {"want_id": 1, "release_id": 1, "title": "Normal Item"},
            {"want_id": 2, "release_id": 2, "title": "High Item"},
            {"want_id": 3, "release_id": 3, "title": "Paused Item"},
        ]
    )
    store.upsert_wantlist_watch(2, {"priority": "high"})
    store.upsert_wantlist_watch(3, {"priority": "paused"})

    now = datetime(2026, 12, 20, 12, 0, tzinfo=timezone.utc)
    # High checked 6m ago (due), normal checked 10m ago (not due)
    store.record_wantlist_price_check(
        1,
        lowest_price=50.0,
        num_for_sale=2,
        blocked_from_sale=False,
        checked_at=(now - timedelta(minutes=10)).isoformat(),
    )
    store.record_wantlist_price_check(
        2,
        lowest_price=60.0,
        num_for_sale=1,
        blocked_from_sale=False,
        checked_at=(now - timedelta(minutes=6)).isoformat(),
    )

    monitor = WantlistMonitorService(
        store, FakeStatsClient({}), FakeSyncState(), enable_scheduler=False
    )
    due = monitor.get_due_items(now_dt=now)
    assert [d["release_id"] for d in due] == [2]


async def test_client_priority_lock_allows_sequential_requests():
    # Smoke test that DiscogsClient lock serializes concurrent calls cleanly
    import httpx

    from app.services.discogs_client import DiscogsClient

    order: list[str] = []

    async def noop_sleep(_: float) -> None:
        await asyncio.sleep(0)

    def handler(request: httpx.Request) -> httpx.Response:
        order.append(request.url.path)
        return httpx.Response(
            200,
            json={"num_for_sale": 1, "lowest_price": {"value": 10.0}, "blocked_from_sale": False},
        )

    client = DiscogsClient(
        "fake-token",
        min_interval_seconds=0.0,
        transport=httpx.MockTransport(handler),
        sleep_fn=noop_sleep,
    )
    await asyncio.gather(
        client.get_marketplace_stats(1, priority="background"),
        client.get_marketplace_stats(2, priority="high"),
    )
    assert sorted(order) == ["/marketplace/stats/1", "/marketplace/stats/2"]


def test_new_low_alert_requires_meaningful_drop():
    now = datetime(2026, 12, 20, 12, 0, tzinfo=timezone.utc)

    # Below both thresholds: $300 -> $296 (-$4, -1.3%) -> None
    d_noise = evaluate_wantlist_alert(
        old_price=300.0,
        new_price=296.0,
        old_num_for_sale=2,
        new_num_for_sale=2,
        prev_all_time_low=300.0,
        target_price_usd=None,
        alert_on_back_in_stock=True,
        drop_pct_threshold=15.0,
        last_alerted_price=None,
        last_alerted_at=None,
        cooldown_hours=24,
        now_dt=now,
    )
    assert d_noise is None

    # Meets $5 only: $200 -> $194 (-$6, -3.0%) -> None
    d_abs_only = evaluate_wantlist_alert(
        old_price=200.0,
        new_price=194.0,
        old_num_for_sale=2,
        new_num_for_sale=2,
        prev_all_time_low=200.0,
        target_price_usd=None,
        alert_on_back_in_stock=True,
        drop_pct_threshold=15.0,
        last_alerted_price=None,
        last_alerted_at=None,
        cooldown_hours=24,
        now_dt=now,
    )
    assert d_abs_only is None

    # Meets 5% only: $40 -> $37 (-$3, -7.5%) -> None
    d_pct_only = evaluate_wantlist_alert(
        old_price=40.0,
        new_price=37.0,
        old_num_for_sale=2,
        new_num_for_sale=2,
        prev_all_time_low=40.0,
        target_price_usd=None,
        alert_on_back_in_stock=True,
        drop_pct_threshold=15.0,
        last_alerted_price=None,
        last_alerted_at=None,
        cooldown_hours=24,
        now_dt=now,
    )
    assert d_pct_only is None

    # Exact boundary: $100 -> $95 (-$5, -5.0%) -> new_low
    d_boundary = evaluate_wantlist_alert(
        old_price=100.0,
        new_price=95.0,
        old_num_for_sale=2,
        new_num_for_sale=2,
        prev_all_time_low=100.0,
        target_price_usd=None,
        alert_on_back_in_stock=True,
        drop_pct_threshold=15.0,
        last_alerted_price=None,
        last_alerted_at=None,
        cooldown_hours=24,
        now_dt=now,
    )
    assert d_boundary is not None and d_boundary.alert_type == "new_low"

    # Clearly exceeds both thresholds: $200 -> $189 (-$11, -5.5%) -> new_low
    d_clear = evaluate_wantlist_alert(
        old_price=200.0,
        new_price=189.0,
        old_num_for_sale=2,
        new_num_for_sale=2,
        prev_all_time_low=200.0,
        target_price_usd=None,
        alert_on_back_in_stock=True,
        drop_pct_threshold=15.0,
        last_alerted_price=None,
        last_alerted_at=None,
        cooldown_hours=24,
        now_dt=now,
    )
    assert d_clear is not None and d_clear.alert_type == "new_low"


def test_enrich_wantlist_item_tracked_low_rules():
    from app.routers.wantlist import _enrich_wantlist_item

    base = {
        "want_id": 1,
        "release_id": 1,
        "title": "Test LP",
        "artists": ["Artist"],
        "genres": [],
        "styles": [],
        "labels": [],
        "formats": [],
    }

    # First observation (ath == atl, count == 1)
    first = _enrich_wantlist_item(
        {**base, "lowest_price": 80.0, "all_time_low": 80.0, "all_time_high": 80.0},
        floor=2.0,
        price_event_count=1,
        tracking_since="2026-10-01T00:00:00Z",
    )
    assert first.is_all_time_low is False
    assert first.price_event_count == 1
    assert first.tracking_since == "2026-10-01T00:00:00Z"

    # Flat price across multiple observations
    flat = _enrich_wantlist_item(
        {**base, "lowest_price": 80.0, "all_time_low": 80.0, "all_time_high": 80.0},
        floor=2.0,
        price_event_count=4,
        tracking_since="2026-10-01T00:00:00Z",
    )
    assert flat.is_all_time_low is False

    # Tiny noise drop (< $2 and < 5%)
    noise = _enrich_wantlist_item(
        {**base, "lowest_price": 98.5, "all_time_low": 98.5, "all_time_high": 100.0},
        floor=2.0,
        price_event_count=2,
        tracking_since="2026-10-01T00:00:00Z",
    )
    assert noise.is_all_time_low is False

    # Spread exists, but only 1 priced observation
    single_obs = _enrich_wantlist_item(
        {**base, "lowest_price": 70.0, "all_time_low": 70.0, "all_time_high": 100.0},
        floor=2.0,
        price_event_count=1,
        tracking_since="2026-10-01T00:00:00Z",
    )
    assert single_obs.is_all_time_low is False

    # Genuine drop >= $2.00 with >= 2 observations
    genuine_abs = _enrich_wantlist_item(
        {**base, "lowest_price": 98.0, "all_time_low": 98.0, "all_time_high": 100.0},
        floor=2.0,
        price_event_count=2,
        tracking_since="2026-10-01T00:00:00Z",
    )
    assert genuine_abs.is_all_time_low is True

    # Genuine drop >= 5% (even < $2.00) with >= 2 observations
    genuine_pct = _enrich_wantlist_item(
        {**base, "lowest_price": 19.0, "all_time_low": 19.0, "all_time_high": 20.0},
        floor=2.0,
        price_event_count=2,
        tracking_since="2026-10-01T00:00:00Z",
    )
    assert genuine_pct.is_all_time_low is True

    # Current price above tracked low
    rebounded = _enrich_wantlist_item(
        {**base, "lowest_price": 95.0, "all_time_low": 80.0, "all_time_high": 100.0},
        floor=2.0,
        price_event_count=3,
        tracking_since="2026-10-01T00:00:00Z",
    )
    assert rebounded.is_all_time_low is False


def test_wantlist_endpoints_expose_tracking_metadata_and_tracked_low(tmp_path: Path):
    from fastapi.testclient import TestClient

    from app.config import Settings
    from app.main import create_app

    store = VinylStore(tmp_path / "vinyl.db")
    store.replace_wantlist(
        [
            {"want_id": 10, "release_id": 10, "title": "First Obs LP"},
            {"want_id": 20, "release_id": 20, "title": "Flat LP"},
            {"want_id": 30, "release_id": 30, "title": "Noise Drop LP"},
            {"want_id": 40, "release_id": 40, "title": "Genuine Low LP"},
        ]
    )

    # First obs (unpriced event + 1 priced event) -> count=1, tracking_since=earliest row
    store.record_wantlist_price_check(
        10, lowest_price=None, num_for_sale=0, blocked_from_sale=False,
        checked_at="2026-10-01T00:00:00Z",
    )
    store.record_wantlist_price_check(
        10, lowest_price=50.0, num_for_sale=1, blocked_from_sale=False,
        checked_at="2026-10-05T00:00:00Z",
    )

    # Flat LP (stock changed, price stayed $60, plus a junk floor row)
    store.record_wantlist_price_check(
        20, lowest_price=60.0, num_for_sale=1, blocked_from_sale=False,
        checked_at="2026-10-02T00:00:00Z",
    )
    store.record_wantlist_price_check(
        20, lowest_price=1.5, num_for_sale=2, blocked_from_sale=False,
        checked_at="2026-10-03T00:00:00Z",
    )
    store.record_wantlist_price_check(
        20, lowest_price=60.0, num_for_sale=2, blocked_from_sale=False,
        checked_at="2026-10-06T00:00:00Z",
    )

    # Noise Drop LP ($100 -> $98.50)
    store.record_wantlist_price_check(
        30, lowest_price=100.0, num_for_sale=2, blocked_from_sale=False,
        checked_at="2026-10-04T00:00:00Z",
    )
    store.record_wantlist_price_check(
        30, lowest_price=98.5, num_for_sale=2, blocked_from_sale=False,
        checked_at="2026-10-10T00:00:00Z",
    )

    # Genuine Low LP ($95 -> $80)
    store.record_wantlist_price_check(
        40, lowest_price=95.0, num_for_sale=3, blocked_from_sale=False,
        checked_at="2026-10-01T12:00:00Z",
    )
    store.record_wantlist_price_check(
        40, lowest_price=80.0, num_for_sale=2, blocked_from_sale=False,
        checked_at="2026-10-12T12:00:00Z",
    )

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
    app = create_app(settings=settings, store=store, discogs_client=FakeStatsClient({}))
    client = TestClient(app)

    items = {i["release_id"]: i for i in client.get("/api/wantlist").json()}
    assert items[10]["price_event_count"] == 1
    assert items[10]["tracking_since"] == "2026-10-01T00:00:00Z"
    assert items[10]["is_all_time_low"] is False

    assert items[20]["price_event_count"] == 2  # excludes junk $1.50 row
    assert items[20]["tracking_since"] == "2026-10-02T00:00:00Z"
    assert items[20]["is_all_time_low"] is False

    assert items[30]["price_event_count"] == 2
    assert items[30]["is_all_time_low"] is False

    assert items[40]["price_event_count"] == 2
    assert items[40]["tracking_since"] == "2026-10-01T12:00:00Z"
    assert items[40]["is_all_time_low"] is True

    detail = client.get("/api/wantlist/40").json()
    assert detail["price_event_count"] == 2
    assert detail["tracking_since"] == "2026-10-01T12:00:00Z"
    assert detail["is_all_time_low"] is True
    assert len(detail["price_events"]) == 2


async def test_restock_only_alerts_default_and_priority(tmp_path: Path):
    store = VinylStore(tmp_path / "vinyl.db")
    settings = store.get_settings()
    assert settings["wantlist_restock_only_alerts"] is True
    assert settings["wantlist_grail_tracked_low_alerts"] is True

    store.replace_wantlist(
        [
            {"want_id": 500, "release_id": 500, "title": "Grail In Stock LP"},
            {"want_id": 501, "release_id": 501, "title": "OOS Grail LP"},
            {"want_id": 502, "release_id": 502, "title": "Grail FX Wobble LP"},
            {"want_id": 503, "release_id": 503, "title": "Normal In Stock LP"},
            {"want_id": 504, "release_id": 504, "title": "Paused In Stock LP"},
            {"want_id": 505, "release_id": 505, "title": "Grail Disabled Check LP"},
        ]
    )
    store.upsert_wantlist_watch(500, {"priority": "high", "target_price_usd": 120.0})
    store.upsert_wantlist_watch(501, {"priority": "high", "target_price_usd": 120.0})
    store.upsert_wantlist_watch(502, {"priority": "high", "target_price_usd": 195.0})
    store.upsert_wantlist_watch(503, {"priority": "normal", "target_price_usd": 120.0})
    store.upsert_wantlist_watch(504, {"priority": "paused", "target_price_usd": 120.0})
    store.upsert_wantlist_watch(505, {"priority": "high", "target_price_usd": 120.0})

    client = FakeStatsClient(
        {
            500: [
                {"lowest_price": 150.0, "num_for_sale": 3, "blocked_from_sale": False},
                # Price drops below target AND hits new low while staying in stock (3 -> 2)
                {"lowest_price": 90.0, "num_for_sale": 2, "blocked_from_sale": False},
            ],
            501: [
                {"lowest_price": None, "num_for_sale": 0, "blocked_from_sale": False},
                # Restock below target price must fire back_in_stock (NOT target_hit)
                {"lowest_price": 95.0, "num_for_sale": 1, "blocked_from_sale": False},
                # Staying in stock (1 -> 2) must NOT re-alert
                {"lowest_price": 95.0, "num_for_sale": 2, "blocked_from_sale": False},
                # Selling out again (2 -> 0) produces no alert
                {"lowest_price": None, "num_for_sale": 0, "blocked_from_sale": False},
                # Restock (0 -> 1) with price=None bypasses cooldown and fires back_in_stock
                {"lowest_price": None, "num_for_sale": 1, "blocked_from_sale": False},
            ],
            502: [
                {"lowest_price": 200.0, "num_for_sale": 2, "blocked_from_sale": False},
                # FX wobble (-$6, -3.0%) stays suppressed
                {"lowest_price": 194.0, "num_for_sale": 2, "blocked_from_sale": False},
            ],
            503: [
                {"lowest_price": 150.0, "num_for_sale": 3, "blocked_from_sale": False},
                {"lowest_price": 90.0, "num_for_sale": 2, "blocked_from_sale": False},
            ],
            504: [
                {"lowest_price": 150.0, "num_for_sale": 3, "blocked_from_sale": False},
                {"lowest_price": 90.0, "num_for_sale": 2, "blocked_from_sale": False},
            ],
            505: [
                {"lowest_price": 150.0, "num_for_sale": 3, "blocked_from_sale": False},
                {"lowest_price": 90.0, "num_for_sale": 2, "blocked_from_sale": False},
            ],
        }
    )
    monitor = WantlistMonitorService(store, client, FakeSyncState(), enable_scheduler=False)

    # 500: baseline silenced, then Grail $150 -> $90 fires new_low (NOT target_hit/price_drop)
    _, a0 = await monitor.check_single(500)
    assert a0 is None
    _, a1 = await monitor.check_single(500)
    assert a1 is not None
    assert a1["alert_type"] == "new_low"
    assert a1["old_price"] == 150.0
    assert a1["new_price"] == 90.0

    # 502: Grail FX wobble ($200 -> $194) stays None
    assert (await monitor.check_single(502))[1] is None
    assert (await monitor.check_single(502))[1] is None

    # 503 (normal) and 504 (paused) dropping $150 -> $90 stay None under defaults
    assert (await monitor.check_single(503))[1] is None
    assert (await monitor.check_single(503))[1] is None
    assert (await monitor.check_single(504))[1] is None
    assert (await monitor.check_single(504))[1] is None

    # 501: baseline (0 copies) silenced
    _, r0 = await monitor.check_single(501)
    assert r0 is None

    # 0 -> 1 with price <= target_price_usd emits back_in_stock
    _, r1 = await monitor.check_single(501)
    assert r1 is not None
    assert r1["alert_type"] == "back_in_stock"
    assert r1["num_for_sale"] == 1
    assert r1["new_price"] == 95.0

    # 1 -> 2 stays in stock -> no re-alert
    _, r2 = await monitor.check_single(501)
    assert r2 is None

    # 2 -> 0 sells out -> no alert
    _, r3 = await monitor.check_single(501)
    assert r3 is None

    # 0 -> 1 with new_price=None -> fresh back_in_stock bypassing cooldown
    _, r4 = await monitor.check_single(501)
    assert r4 is not None
    assert r4["alert_type"] == "back_in_stock"
    assert r4["num_for_sale"] == 1
    assert r4["new_price"] is None

    # Disabling wantlist_grail_tracked_low_alerts suppresses even Grail $150 -> $90 drops
    store.update_settings({"wantlist_grail_tracked_low_alerts": False})
    assert (await monitor.check_single(505))[1] is None
    assert (await monitor.check_single(505))[1] is None


def test_patch_settings_persists_wantlist_restock_only_alerts(tmp_path: Path):
    from fastapi.testclient import TestClient

    from app.config import Settings
    from app.main import create_app

    store = VinylStore(tmp_path / "vinyl.db")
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
    app = create_app(settings=settings, store=store, discogs_client=FakeStatsClient({}))
    client = TestClient(app)

    initial = client.get("/api/settings")
    assert initial.status_code == 200
    assert initial.json()["wantlist_restock_only_alerts"] is True
    assert initial.json()["wantlist_grail_tracked_low_alerts"] is True

    updated = client.patch(
        "/api/settings",
        json={"wantlist_restock_only_alerts": False, "wantlist_grail_tracked_low_alerts": False},
    )
    assert updated.status_code == 200
    assert updated.json()["wantlist_restock_only_alerts"] is False
    assert updated.json()["wantlist_grail_tracked_low_alerts"] is False
    persisted = client.get("/api/settings").json()
    assert persisted["wantlist_restock_only_alerts"] is False
    assert persisted["wantlist_grail_tracked_low_alerts"] is False

    reverted = client.patch(
        "/api/settings",
        json={"wantlist_restock_only_alerts": True, "wantlist_grail_tracked_low_alerts": True},
    )
    assert reverted.status_code == 200
    assert reverted.json()["wantlist_restock_only_alerts"] is True
    assert reverted.json()["wantlist_grail_tracked_low_alerts"] is True
