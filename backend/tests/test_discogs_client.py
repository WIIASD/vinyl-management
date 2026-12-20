from __future__ import annotations

import json

import httpx
import pytest

from app.services.discogs_client import DiscogsClient, parse_currency_amount


def test_parse_currency_amount():
    assert parse_currency_amount("$4,799.95") == 4799.95
    assert parse_currency_amount("€1,234.50") == 1234.5
    assert parse_currency_amount(42) == 42.0
    assert parse_currency_amount(None) is None
    assert parse_currency_amount("") is None


async def test_client_headers_retries_and_reads():
    calls: list[tuple[str, str, dict[str, str]]] = []
    sleeps: list[float] = []
    attempts = {"stats": 0}

    async def fake_sleep(seconds: float) -> None:
        sleeps.append(seconds)

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append((request.method, str(request.url), dict(request.headers)))
        if request.url.path == "/users/demo_user/collection/value":
            return httpx.Response(
                200,
                json={"minimum": "$4,799.95", "median": "$7,416.16", "maximum": "$11,590.12"},
                headers={"X-Discogs-Ratelimit-Remaining": "50"},
            )
        if request.url.path == "/marketplace/stats/123":
            attempts["stats"] += 1
            if attempts["stats"] == 1:
                return httpx.Response(429, headers={"Retry-After": "12"})
            if attempts["stats"] == 2:
                return httpx.Response(503)
            return httpx.Response(
                200,
                json={"num_for_sale": 14, "lowest_price": {"value": 34.5, "currency": "USD"}},
                headers={"X-Discogs-Ratelimit-Remaining": "48"},
            )
        return httpx.Response(404, json={"message": "Not found"})

    client = DiscogsClient(
        "fake-token-xyz",
        min_interval_seconds=0.0,
        transport=httpx.MockTransport(handler),
        sleep_fn=fake_sleep,
    )

    val = await client.get_collection_value("demo_user")
    assert val == {"minimum": 4799.95, "median": 7416.16, "maximum": 11590.12}
    assert calls[0][2]["authorization"] == "Discogs token=fake-token-xyz"
    assert calls[0][2]["user-agent"] == "VinylDashboard/1.0"

    stats = await client.get_marketplace_stats(123, currency="USD")
    assert stats == {"lowest_price": 34.5, "num_for_sale": 14, "blocked_from_sale": False}
    assert attempts["stats"] == 3
    assert sleeps == [12.0, 4.0]


async def test_client_write_payloads():
    recorded: list[tuple[str, str, dict | None]] = []

    async def noop_sleep(_: float) -> None:
        return None

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8")) if request.content else None
        recorded.append((request.method, request.url.path, body))
        return httpx.Response(204)

    client = DiscogsClient(
        "fake-token-xyz",
        min_interval_seconds=0.0,
        transport=httpx.MockTransport(handler),
        sleep_fn=noop_sleep,
    )

    await client.update_instance("demo_user", 1, 999, 555, rating=5, new_folder_id=2)
    await client.update_custom_field("demo_user", 2, 999, 555, 1, "Mint (M)")
    await client.delete_instance("demo_user", 2, 999, 555)
    await client.delete_wantlist_item("demo_user", 888)

    assert recorded == [
        (
            "POST",
            "/users/demo_user/collection/folders/1/releases/999/instances/555",
            {"rating": 5, "folder_id": 2},
        ),
        (
            "POST",
            "/users/demo_user/collection/folders/2/releases/999/instances/555/fields/1",
            {"value": "Mint (M)"},
        ),
        ("DELETE", "/users/demo_user/collection/folders/2/releases/999/instances/555", None),
        ("DELETE", "/users/demo_user/wants/888", None),
    ]


@pytest.mark.asyncio
async def test_client_unconfigured_raises():
    client = DiscogsClient(None)
    assert not client.is_configured
    with pytest.raises(Exception, match="not configured"):
        await client.get_identity()
