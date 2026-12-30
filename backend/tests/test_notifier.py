from __future__ import annotations

import asyncio
import json
from pathlib import Path
from typing import Any

import httpx
from fastapi.testclient import TestClient

from app.config import Settings, load_settings
from app.db import VinylStore
from app.main import create_app
from app.services.notifier import (
    NotifierService,
    redact_discord_secret,
    redact_notification_secrets,
    redact_telegram_secret,
)
from app.services.wantlist_monitor import WantlistMonitorService


class _FakeSyncState:
    is_running = False


class _FakeStatsClient:
    def __init__(self, stats_seq: dict[int, list[dict[str, Any]]]) -> None:
        self.is_configured = True
        self._seq = {k: list(v) for k, v in stats_seq.items()}

    async def get_marketplace_stats(
        self,
        release_id: int,
        currency: str = "USD",
        *,
        priority: str = "high",
    ) -> dict[str, Any]:
        items = self._seq[release_id]
        if len(items) > 1:
            return items.pop(0)
        return items[0]


def _make_settings(
    tmp_path: Path,
    *,
    bot_token: str | None = "123456:SECRET_TEST_TOKEN_XYZ",
    chat_id: str | None = "-100999888777",
    thread_id: int | None = None,
    discord_webhook_url: str | None = None,
    discord_bot_token: str | None = None,
    discord_channel_id: str | None = None,
    discord_thread_id: str | None = None,
    discord_api_base: str = "https://discord.test/api/v10",
    discord_gateway_url: str | None = None,
    app_public_url: str | None = None,
    api_base: str = "https://api.telegram.test",
    read_only: bool = False,
) -> Settings:
    return Settings(
        data_dir=tmp_path,
        db_path=tmp_path / "vinyl.db",
        static_dir=tmp_path / "static",
        discogs_token=None,
        discogs_username="demo",
        discogs_env_file=None,
        legacy_vinyl_dir=None,
        enable_scheduler=False,
        read_only=read_only,
        telegram_bot_token=bot_token,
        telegram_chat_id=chat_id,
        telegram_thread_id=thread_id,
        telegram_api_base=api_base,
        telegram_timeout_seconds=5.0,
        discord_webhook_url=discord_webhook_url,
        discord_bot_token=discord_bot_token,
        discord_channel_id=discord_channel_id,
        discord_thread_id=discord_thread_id,
        discord_api_base=discord_api_base,
        discord_gateway_url=discord_gateway_url,
        discord_timeout_seconds=5.0,
        app_public_url=app_public_url,
    )


def _seed_wantlist_item(
    store: VinylStore,
    release_id: int = 555001,
    *,
    title: str = "Echoes & <Shadows>",
    artists: list[str] | None = None,
    priority: str = "high",
    cover_image: str | None = None,
    thumb: str | None = None,
    target_price_usd: float | None = 50.0,
) -> dict[str, Any]:
    store.replace_wantlist(
        [
            {
                "want_id": release_id,
                "release_id": release_id,
                "title": title,
                "artists": artists if artists is not None else ["A & B <Band>"],
                "year": 2024,
                "genres": ["Electronic"],
                "styles": ["Soundtrack"],
                "labels": [{"name": "Test Label", "catno": "TL-01"}],
                "formats": [{"name": "Vinyl", "qty": "2", "descriptions": ["LP"]}],
                "cover_image": cover_image,
                "thumb": thumb,
                "master_id": None,
                "resource_url": f"https://api.discogs.com/releases/{release_id}",
                "lowest_price": 80.0,
                "num_for_sale": 0,
                "synced_at": "2026-12-20T00:00:00+00:00",
            }
        ]
    )
    store.upsert_wantlist_watch(
        release_id,
        {"priority": priority, "target_price_usd": target_price_usd},
    )
    item = store.get_wantlist_item(release_id)
    assert item is not None
    return item


def _make_alert(release_id: int = 555001, **overrides: Any) -> dict[str, Any]:
    base: dict[str, Any] = {
        "id": 1,
        "release_id": release_id,
        "title": "Echoes & <Shadows>",
        "alert_type": "back_in_stock",
        "old_price": 80.0,
        "new_price": 45.0,
        "target_price": 50.0,
        "num_for_sale": 2,
    }
    base.update(overrides)
    return base


def test_load_settings_reads_telegram_env_file_and_app_public_url(
    tmp_path: Path, monkeypatch
) -> None:
    env_file = tmp_path / "telegram.env"
    env_file.write_text(
        "\n".join(
            [
                'TELEGRAM_BOT_TOKEN="98765:FILE_SECRET_TOKEN"',
                "TELEGRAM_CHAT_ID=-1001234567890",
                "TELEGRAM_THREAD_ID=42",
                "TELEGRAM_API_BASE=https://tg.example.com/",
                "TELEGRAM_TIMEOUT_SECONDS=12.5",
                "APP_PUBLIC_URL=https://vinyl.example.com/",
            ]
        ),
        encoding="utf-8",
    )
    for key in (
        "TELEGRAM_BOT_TOKEN",
        "TELEGRAM_CHAT_ID",
        "TELEGRAM_THREAD_ID",
        "TELEGRAM_API_BASE",
        "TELEGRAM_TIMEOUT_SECONDS",
        "APP_PUBLIC_URL",
    ):
        monkeypatch.delenv(key, raising=False)
    monkeypatch.setenv("TELEGRAM_ENV_FILE", str(env_file))

    settings = load_settings()

    assert settings.telegram_bot_configured is True
    assert settings.telegram_bot_token == "98765:FILE_SECRET_TOKEN"
    assert settings.telegram_chat_id == "-1001234567890"
    assert settings.telegram_thread_id == 42
    assert settings.telegram_api_base == "https://tg.example.com"
    assert settings.telegram_timeout_seconds == 12.5
    assert settings.app_public_url == "https://vinyl.example.com"

    # Explicit environment variable overrides file value
    monkeypatch.setenv("TELEGRAM_CHAT_ID", "555111222")
    monkeypatch.setenv("TELEGRAM_THREAD_ID", "not-an-int")
    override_settings = load_settings()
    assert override_settings.telegram_chat_id == "555111222"
    assert override_settings.telegram_thread_id is None


def test_send_photo_with_local_cover_html_escaping_thread_and_buttons(tmp_path: Path) -> None:
    covers_dir = tmp_path / "covers"
    covers_dir.mkdir(parents=True, exist_ok=True)
    (covers_dir / "rel_555001.jpg").write_bytes(b"\xff\xd8\xff\xe0LOCAL_JPEG")

    captured: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        captured.append(request)
        assert request.url.path.endswith("/sendPhoto")
        return httpx.Response(200, json={"ok": True, "result": {"message_id": 10}})

    async def _run() -> None:
        settings = _make_settings(
            tmp_path,
            thread_id=77,
            app_public_url="https://vinyl.example.com",
        )
        store = VinylStore(settings.db_path)
        item = _seed_wantlist_item(store, 555001)
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            notifier = NotifierService(
                store, settings, covers_dir=covers_dir, http_client=client
            )
            result = await notifier.notify_wantlist_alert(_make_alert(), item)
        assert result.status == "sent"
        assert result.used_photo is True
        assert result.error is None
        assert result.notified_at is not None

    asyncio.run(_run())
    assert len(captured) == 1
    body = captured[0].content.decode("latin-1")
    assert "LOCAL_JPEG" in body
    assert "rel_555001.jpg" in body
    assert "Echoes &amp; &lt;Shadows&gt;" in body
    assert "A &amp; B &lt;Band&gt;" in body
    assert "<Shadows>" not in body
    assert "message_thread_id" in body and "77" in body
    assert "https://www.discogs.com/sell/release/555001?sort=price%2Casc&amp;ev=rb" in body or (
        "https://www.discogs.com/sell/release/555001?sort=price%2Casc&ev=rb" in body
    )
    assert "https://vinyl.example.com/#/wantlist" in body


def test_send_photo_with_remote_https_cover_and_rejects_unsafe_urls(tmp_path: Path) -> None:
    seen_urls: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen_urls.append(str(request.url))
        if request.url.host == "i.discogs.com":
            return httpx.Response(
                200,
                content=b"\x89PNG\r\n\x1a\nREMOTE_PNG",
                headers={"Content-Type": "image/png"},
            )
        if request.url.path.endswith("/sendPhoto"):
            return httpx.Response(200, json={"ok": True, "result": {"message_id": 11}})
        if request.url.path.endswith("/sendMessage"):
            return httpx.Response(200, json={"ok": True, "result": {"message_id": 12}})
        return httpx.Response(404)

    async def _run() -> None:
        settings = _make_settings(tmp_path)
        store = VinylStore(settings.db_path)
        safe_item = _seed_wantlist_item(
            store, 555001, cover_image="https://i.discogs.com/cover.png"
        )
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            notifier = NotifierService(
                store, settings, covers_dir=tmp_path / "covers", http_client=client
            )
            res_ok = await notifier.notify_wantlist_alert(_make_alert(), safe_item)
            assert res_ok.status == "sent"
            assert res_ok.used_photo is True

            # Unsafe URLs must never be fetched; notifier should send text message instead.
            for bad_url in (
                "http://i.discogs.com/insecure.jpg",
                "https://localhost/secret.png",
                "https://127.0.0.1/secret.png",
                "https://10.0.0.5/secret.png",
                "https://169.254.169.254/latest/meta-data",
            ):
                bad_item = dict(safe_item, cover_image=bad_url, thumb=None)
                res_bad = await notifier.notify_wantlist_alert(_make_alert(), bad_item)
                assert res_bad.status == "sent"
                assert res_bad.used_photo is False

    asyncio.run(_run())
    assert "https://i.discogs.com/cover.png" in seen_urls
    assert not any("127.0.0.1" in u for u in seen_urls)
    assert not any("10.0.0.5" in u for u in seen_urls)
    assert not any("169.254.169.254" in u for u in seen_urls)
    assert not any("localhost" in u for u in seen_urls)
    assert not any(u.startswith("http://") for u in seen_urls)


def test_fallback_to_send_message_on_photo_failure_and_missing_cover(tmp_path: Path) -> None:
    covers_dir = tmp_path / "covers"
    covers_dir.mkdir(parents=True, exist_ok=True)
    (covers_dir / "rel_555001.jpg").write_bytes(b"\xff\xd8\xff\xe0BAD_PHOTO")
    calls: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request.url.path)
        if request.url.path.endswith("/sendPhoto"):
            return httpx.Response(
                400,
                json={"ok": False, "description": "Bad Request: IMAGE_PROCESS_FAILED"},
            )
        if request.url.path.endswith("/sendMessage"):
            payload = json.loads(request.content.decode("utf-8"))
            assert payload["parse_mode"] == "HTML"
            assert payload["link_preview_options"] == {"is_disabled": True}
            return httpx.Response(200, json={"ok": True, "result": {"message_id": 20}})
        return httpx.Response(404)

    async def _run() -> None:
        settings = _make_settings(tmp_path)
        store = VinylStore(settings.db_path)
        item = _seed_wantlist_item(store, 555001)
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            notifier = NotifierService(
                store, settings, covers_dir=covers_dir, http_client=client
            )
            res = await notifier.notify_wantlist_alert(_make_alert(), item)
            assert res.status == "sent"
            assert res.used_photo is False

            # Missing cover skips sendPhoto entirely
            calls.clear()
            item_no_cover = dict(item, release_id=555002, cover_image=None, thumb=None)
            res2 = await notifier.notify_wantlist_alert(
                _make_alert(release_id=555002), item_no_cover
            )
            assert res2.status == "sent"
            assert res2.used_photo is False

    asyncio.run(_run())
    assert len(calls) == 1
    assert calls[0].endswith("/sendMessage")


def test_token_redaction_in_error_and_monitor_resilience(tmp_path: Path) -> None:
    secret = "123456:ULTRA_SECRET_BOT_TOKEN"

    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError(f"Failed POST https://api.telegram.test/bot{secret}/sendMessage")

    async def _run() -> None:
        settings = _make_settings(tmp_path, bot_token=secret, chat_id="-100111222333")
        store = VinylStore(settings.db_path)
        _seed_wantlist_item(store, 555001)

        # Baseline first check (silenced) then restock trigger
        stats_client = _FakeStatsClient(
            {
                555001: [
                    {"lowest_price": 80.0, "num_for_sale": 0},
                    {"lowest_price": 45.0, "num_for_sale": 2},
                ]
            }
        )
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            notifier = NotifierService(
                store, settings, covers_dir=tmp_path / "covers", http_client=client
            )
            monitor = WantlistMonitorService(
                store,
                stats_client,  # type: ignore[arg-type]
                _FakeSyncState(),
                enable_scheduler=False,
                notifier_service=notifier,
            )
            _, first_alert = await monitor.check_single(555001)
            assert first_alert is None

            updated, second_alert = await monitor.check_single(555001)
            assert updated["num_for_sale"] == 2
            assert second_alert is not None
            assert second_alert["notify_status"] == "failed"
            assert second_alert["notify_error"] is not None
            assert secret not in second_alert["notify_error"]
            assert "[REDACTED]" in second_alert["notify_error"]

        persisted = store.list_wantlist_alerts()
        assert len(persisted) == 1
        assert persisted[0]["notify_status"] == "failed"
        assert secret not in (persisted[0]["notify_error"] or "")

    asyncio.run(_run())
    assert secret not in redact_telegram_secret(f"url=/bot{secret}/sendPhoto", secret)


def test_monitor_records_sent_status(tmp_path: Path) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"ok": True, "result": {"message_id": 99}})

    async def _run() -> None:
        settings = _make_settings(tmp_path)
        store = VinylStore(settings.db_path)
        _seed_wantlist_item(store, 555001)
        stats_client = _FakeStatsClient(
            {
                555001: [
                    {"lowest_price": 80.0, "num_for_sale": 0},
                    {"lowest_price": 45.0, "num_for_sale": 1},
                ]
            }
        )
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            notifier = NotifierService(
                store, settings, covers_dir=tmp_path / "covers", http_client=client
            )
            monitor = WantlistMonitorService(
                store,
                stats_client,  # type: ignore[arg-type]
                _FakeSyncState(),
                enable_scheduler=False,
                notifier_service=notifier,
            )
            await monitor.check_single(555001)
            _, alert = await monitor.check_single(555001)
            assert alert is not None
            assert alert["notify_status"] == "sent"
            assert alert["notified_at"] is not None
            assert alert["notify_error"] is None

    asyncio.run(_run())


def test_api_notification_routes_and_settings_validation(tmp_path: Path) -> None:
    # Unconfigured bot -> 400 on test
    unconf_settings = _make_settings(tmp_path / "unconf", bot_token=None, chat_id=None)
    unconf_app = create_app(unconf_settings)
    with TestClient(unconf_app) as client:
        st = client.get("/api/wantlist/notifications/status")
        assert st.status_code == 200
        body = st.json()
        assert body["bot_configured"] is False
        assert body["chat_configured"] is False
        assert body["ready"] is False
        assert body["chat_id_source"] == "none"

        test_resp = client.post("/api/wantlist/notifications/test")
        assert test_resp.status_code == 400

        csrf_resp = client.post(
            "/api/wantlist/notifications/test",
            headers={"Origin": "https://evil.example"},
        )
        assert csrf_resp.status_code == 403

        # Settings validation
        bad = client.patch("/api/settings", json={"telegram_chat_id": "@notnumeric"})
        assert bad.status_code == 422

        good = client.patch(
            "/api/settings",
            json={
                "telegram_enabled": True,
                "telegram_chat_id": " -1001234567890 ",
                "telegram_thread_id": 15,
            },
        )
        assert good.status_code == 200
        assert good.json()["telegram_chat_id"] == "-1001234567890"
        assert good.json()["telegram_thread_id"] == 15

        cleared = client.patch("/api/settings", json={"telegram_thread_id": None})
        assert cleared.status_code == 200
        assert cleared.json()["telegram_thread_id"] is None

    # Configured bot -> 200 on success, 502 on Telegram failure (token redacted)
    secret = "222333:API_ROUTE_SECRET"
    mode = {"fail": False}

    def handler(request: httpx.Request) -> httpx.Response:
        if mode["fail"]:
            return httpx.Response(
                500,
                json={"ok": False, "description": f"Internal error using bot{secret}"},
            )
        return httpx.Response(200, json={"ok": True, "result": {"message_id": 7}})

    conf_settings = _make_settings(tmp_path / "conf", bot_token=secret, chat_id="-100444555666")
    conf_store = VinylStore(conf_settings.db_path)

    async def _exercise() -> None:
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http_client:
            notifier = NotifierService(
                conf_store,
                conf_settings,
                covers_dir=conf_settings.data_dir / "covers",
                http_client=http_client,
            )
            app = create_app(conf_settings, store=conf_store, notifier_service=notifier)
            with TestClient(app) as client:
                st = client.get("/api/wantlist/notifications/status")
                assert st.status_code == 200
                data = st.json()
                assert data["ready"] is True
                assert data["chat_id_source"] == "env"
                assert data["chat_id_masked"] == "…5666"
                assert secret not in st.text

                ok_resp = client.post("/api/wantlist/notifications/test")
                assert ok_resp.status_code == 200
                assert ok_resp.json()["ok"] is True
                assert ok_resp.json()["used_photo"] is False

                mode["fail"] = True
                fail_resp = client.post("/api/wantlist/notifications/test")
                assert fail_resp.status_code == 502
                assert secret not in fail_resp.text
                assert "[REDACTED]" in fail_resp.json()["detail"]

    asyncio.run(_exercise())


def test_wantlist_alerts_migration_adds_notify_columns(tmp_path: Path) -> None:
    import sqlite3

    db_path = tmp_path / "legacy.db"
    conn = sqlite3.connect(str(db_path))
    conn.execute(
        """
        CREATE TABLE wantlist_alerts (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            release_id INTEGER NOT NULL,
            title TEXT NOT NULL,
            alert_type TEXT NOT NULL,
            old_price REAL,
            new_price REAL,
            target_price REAL,
            num_for_sale INTEGER,
            acknowledged INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL
        )
        """
    )
    conn.commit()
    conn.close()

    store = VinylStore(db_path)
    with store.connect() as verify_conn:
        cols = {
            str(r["name"])
            for r in verify_conn.execute("PRAGMA table_info(wantlist_alerts)").fetchall()
        }
    assert {"notify_status", "notified_at", "notify_error", "notify_results"}.issubset(cols)


def test_load_settings_reads_discord_env_file_and_app_public_url_fallback(
    tmp_path: Path, monkeypatch
) -> None:
    env_file = tmp_path / "discord.env"
    webhook = "https://discord.test/api/webhooks/12345678901234321/FAKE_WEBHOOK_TOKEN_abc"
    snowflake = "1234567890123456789"
    env_file.write_text(
        "\n".join(
            [
                f'DISCORD_WEBHOOK_URL="{webhook}"',
                f"DISCORD_THREAD_ID={snowflake}",
                "DISCORD_TIMEOUT_SECONDS=15.5",
                "APP_PUBLIC_URL=https://vinyl.example.com/",
            ]
        ),
        encoding="utf-8",
    )
    for key in (
        "TELEGRAM_ENV_FILE",
        "DISCORD_WEBHOOK_URL",
        "DISCORD_THREAD_ID",
        "DISCORD_TIMEOUT_SECONDS",
        "APP_PUBLIC_URL",
    ):
        monkeypatch.delenv(key, raising=False)
    monkeypatch.setenv("DISCORD_ENV_FILE", str(env_file))

    settings = load_settings()
    assert settings.discord_webhook_configured is True
    assert settings.discord_webhook_url == webhook
    assert settings.discord_thread_id == snowflake
    assert isinstance(settings.discord_thread_id, str)
    assert settings.discord_timeout_seconds == 15.5
    assert settings.app_public_url == "https://vinyl.example.com"

    # Invalid thread ID is ignored rather than raising or coercing
    monkeypatch.setenv("DISCORD_THREAD_ID", "not-numeric")
    assert load_settings().discord_thread_id is None


def test_discord_send_multipart_embed_and_thread_query(tmp_path: Path) -> None:
    covers_dir = tmp_path / "covers"
    covers_dir.mkdir(parents=True, exist_ok=True)
    (covers_dir / "rel_555001.jpg").write_bytes(b"\xff\xd8\xff\xe0DISCORD_LOCAL_JPEG")

    webhook = "https://discord.test/api/webhooks/9988776655443321/FAKE_TOKEN_XYZ_999"
    snowflake = "9876543210987654321"
    captured: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        captured.append(request)
        return httpx.Response(200, json={"id": "msg-1"})

    async def _run() -> None:
        settings = _make_settings(
            tmp_path,
            bot_token=None,
            chat_id=None,
            discord_webhook_url=webhook,
            discord_thread_id=snowflake,
            app_public_url="https://vinyl.example.com",
        )
        store = VinylStore(settings.db_path)
        item = _seed_wantlist_item(store, 555001)
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            notifier = NotifierService(
                store, settings, covers_dir=covers_dir, http_client=client
            )
            result = await notifier.notify_wantlist_alert(
                _make_alert(old_price=50.0, new_price=42.0, target_price=45.0, num_for_sale=3),
                item,
            )
        assert result.status == "sent"
        assert result.used_photo is True
        assert result.error is None
        assert result.provider_results is not None
        assert result.provider_results["discord"]["status"] == "sent"

    asyncio.run(_run())
    assert len(captured) == 1
    req = captured[0]
    assert req.url.params["wait"] == "true"
    assert req.url.params["thread_id"] == snowflake
    raw_body = req.content.decode("latin-1")
    assert "DISCORD_LOCAL_JPEG" in raw_body
    assert 'name="files[0]"' in raw_body
    assert "attachment://rel_555001.jpg" in raw_body
    assert "Buy on Discogs" in raw_body
    assert "https://vinyl.example.com/#/wantlist" in raw_body
    assert "Open Dashboard" in raw_body
    assert "**$42.00** (was $50.00, -16.0%)" in raw_body
    assert "$45.00" in raw_body
    assert "3 for sale" in raw_body
    assert "14065748" in raw_body  # 0xD6A054 back_in_stock color accent
    assert "Grail" in raw_body


def test_discord_fallback_json_on_multipart_failure_and_unsafe_cover(tmp_path: Path) -> None:
    covers_dir = tmp_path / "covers"
    covers_dir.mkdir(parents=True, exist_ok=True)
    (covers_dir / "rel_555001.jpg").write_bytes(b"\xff\xd8\xff\xe0BAD_DISCORD_IMG")
    webhook = "https://discord.test/api/webhooks/1111222233334444/FAKE_FALLBACK_TOKEN"
    requests_seen: list[tuple[str, str]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        ctype = request.headers.get("content-type", "")
        requests_seen.append((str(request.url), ctype))
        if "multipart/form-data" in ctype:
            return httpx.Response(413, json={"message": "Request entity too large", "code": 40005})
        payload = json.loads(request.content.decode("utf-8"))
        embed = payload["embeds"][0]
        assert "thumbnail" not in embed
        assert embed["author"]["name"].startswith("🎯")
        assert embed["color"] == 0x5EA87A
        return httpx.Response(200, json={"id": "msg-2"})

    async def _run() -> None:
        settings = _make_settings(
            tmp_path,
            bot_token=None,
            chat_id=None,
            discord_webhook_url=webhook,
        )
        store = VinylStore(settings.db_path)
        item = _seed_wantlist_item(store, 555001)
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            notifier = NotifierService(
                store, settings, covers_dir=covers_dir, http_client=client
            )
            res = await notifier.notify_wantlist_alert(_make_alert(alert_type="target_hit"), item)
            assert res.status == "sent"
            assert res.used_photo is False

            # Unsafe URL skips fetch and multipart entirely
            requests_seen.clear()
            unsafe_item = dict(item, release_id=555009, cover_image="http://127.0.0.1/x.jpg")
            res2 = await notifier.notify_wantlist_alert(
                _make_alert(release_id=555009, alert_type="target_hit"),
                unsafe_item,
            )
            assert res2.status == "sent"
            assert res2.used_photo is False

    asyncio.run(_run())
    assert len(requests_seen) == 1
    assert "application/json" in requests_seen[0][1]


def test_discord_secret_redaction_and_fanout_partial_and_disabled(tmp_path: Path) -> None:
    tg_secret = "123456:FAKE_TG_SECRET_999"
    dc_token = "FAKE_DC_SECRET_TOKEN_XYZ"
    dc_webhook = f"https://discord.test/api/webhooks/7777888899994321/{dc_token}"

    assert dc_token not in redact_discord_secret(f"POST {dc_webhook}?wait=true", dc_webhook)
    assert dc_token not in redact_discord_secret(
        f"path=/api/v10/webhooks/12345/{dc_token}", None
    )
    assert "/webhooks/12345/[REDACTED]" in redact_discord_secret(
        f"POST /webhooks/12345/{dc_token}", None
    )
    combined = redact_notification_secrets(
        f"tg=bot{tg_secret} dc={dc_webhook}",
        bot_token=tg_secret,
        webhook_url=dc_webhook,
    )
    assert tg_secret not in combined
    assert dc_token not in combined

    mode = {"tg_fail": False, "dc_fail": False}

    def handler(request: httpx.Request) -> httpx.Response:
        if "telegram" in request.url.host:
            if mode["tg_fail"]:
                raise httpx.ConnectError(f"POST /bot{tg_secret}/sendMessage failed")
            return httpx.Response(200, json={"ok": True, "result": {"message_id": 1}})
        if "discord" in request.url.host:
            if mode["dc_fail"]:
                return httpx.Response(
                    500,
                    json={"message": f"Webhook failure {dc_webhook}", "code": 50001},
                )
            return httpx.Response(200, json={"id": "dc-1"})
        return httpx.Response(404)

    async def _run() -> None:
        settings = _make_settings(
            tmp_path,
            bot_token=tg_secret,
            chat_id="-100444555666",
            discord_webhook_url=dc_webhook,
        )
        store = VinylStore(settings.db_path)
        _seed_wantlist_item(store, 555001)
        stats_client = _FakeStatsClient(
            {
                555001: [
                    {"lowest_price": 80.0, "num_for_sale": 0},
                    {"lowest_price": 45.0, "num_for_sale": 2},
                    {"lowest_price": 80.0, "num_for_sale": 0},
                    {"lowest_price": 44.0, "num_for_sale": 1},
                ]
            }
        )
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            notifier = NotifierService(
                store, settings, covers_dir=tmp_path / "covers", http_client=client
            )
            monitor = WantlistMonitorService(
                store,
                stats_client,  # type: ignore[arg-type]
                _FakeSyncState(),
                enable_scheduler=False,
                notifier_service=notifier,
            )
            # Both succeed -> sent
            item = store.get_wantlist_item(555001)
            assert item is not None
            res_both = await notifier.notify_wantlist_alert(_make_alert(), item)
            assert res_both.status == "sent"
            assert set((res_both.provider_results or {}).keys()) == {"telegram", "discord"}

            # One fails, one succeeds -> partial with independent status rows
            mode["dc_fail"] = True
            await monitor.check_single(555001)  # baseline silence
            _, alert = await monitor.check_single(555001)
            assert alert is not None
            assert alert["notify_status"] == "partial"
            assert alert["notify_error"] is not None
            assert dc_token not in alert["notify_error"]

            status = notifier.get_telegram_status()
            assert status.last_status == "sent"
            assert status.discord is not None
            assert status.discord.last_status == "failed"
            assert status.discord.webhook_id_masked == "…4321"
            assert status.discord.last_error is not None
            assert dc_token not in status.discord.last_error

            # Both fail -> joined error string
            mode["tg_fail"] = True
            res_fail = await notifier.notify_wantlist_alert(_make_alert(), item)
            assert res_fail.status == "failed"
            assert res_fail.error is not None
            assert "telegram:" in res_fail.error and "discord:" in res_fail.error
            assert tg_secret not in res_fail.error
            assert dc_token not in res_fail.error

            # Telegram disabled, Discord enabled -> sent
            mode["dc_fail"] = False
            mode["tg_fail"] = False
            store.update_settings({"telegram_enabled": False, "discord_enabled": True})
            res_dc_only = await notifier.notify_wantlist_alert(_make_alert(), item)
            assert res_dc_only.status == "sent"
            assert list((res_dc_only.provider_results or {}).keys()) == ["discord"]

    asyncio.run(_run())


def test_discord_api_routes_thread_validation_and_legacy_telegram_history(
    tmp_path: Path,
) -> None:
    import sqlite3

    # Unconfigured Discord -> 400 + settings validation
    unconf_settings = _make_settings(tmp_path / "unconf", bot_token=None, chat_id=None)
    unconf_app = create_app(unconf_settings)
    with TestClient(unconf_app) as client:
        st = client.get("/api/wantlist/notifications/status")
        assert st.status_code == 200
        dc = st.json()["discord"]
        assert dc["webhook_configured"] is False
        assert dc["ready"] is False
        assert dc["thread_id_source"] == "none"

        resp_400 = client.post("/api/wantlist/notifications/discord/test")
        assert resp_400.status_code == 400

        csrf_resp = client.post(
            "/api/wantlist/notifications/discord/test",
            headers={"Origin": "https://evil.example"},
        )
        assert csrf_resp.status_code == 403

        bad_thread = client.patch("/api/settings", json={"discord_thread_id": "abc123"})
        assert bad_thread.status_code == 422

        snowflake = "1234567890123456789"
        good_thread = client.patch(
            "/api/settings",
            json={"discord_enabled": True, "discord_thread_id": f" {snowflake} "},
        )
        assert good_thread.status_code == 200
        assert good_thread.json()["discord_thread_id"] == snowflake

    # Configured Discord -> 200 and 502 with redaction
    dc_token = "FAKE_API_DISCORD_SECRET"
    dc_webhook = f"https://discord.test/api/webhooks/5555666677774321/{dc_token}"
    mode = {"fail": False}

    def handler(request: httpx.Request) -> httpx.Response:
        if mode["fail"]:
            return httpx.Response(500, json={"message": f"Boom {dc_webhook}"})
        return httpx.Response(200, json={"id": "ok-1"})

    conf_settings = _make_settings(
        tmp_path / "conf",
        bot_token=None,
        chat_id=None,
        discord_webhook_url=dc_webhook,
    )
    conf_store = VinylStore(conf_settings.db_path)

    async def _exercise() -> None:
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http_client:
            notifier = NotifierService(
                conf_store,
                conf_settings,
                covers_dir=conf_settings.data_dir / "covers",
                http_client=http_client,
            )
            app = create_app(conf_settings, store=conf_store, notifier_service=notifier)
            with TestClient(app) as client:
                st = client.get("/api/wantlist/notifications/status")
                assert st.status_code == 200
                assert st.json()["discord"]["ready"] is True
                assert st.json()["discord"]["webhook_id_masked"] == "…4321"
                assert dc_token not in st.text

                ok_resp = client.post("/api/wantlist/notifications/discord/test")
                assert ok_resp.status_code == 200
                assert ok_resp.json()["ok"] is True
                assert ok_resp.json()["used_photo"] is False

                mode["fail"] = True
                fail_resp = client.post("/api/wantlist/notifications/discord/test")
                assert fail_resp.status_code == 502
                assert dc_token not in fail_resp.text
                assert "[REDACTED]" in fail_resp.json()["detail"]

    asyncio.run(_exercise())

    # Legacy pre-Discord row (notify_results IS NULL) stays visible for Telegram only
    legacy_db = tmp_path / "legacy_row.db"
    conn = sqlite3.connect(str(legacy_db))
    conn.execute(
        """
        CREATE TABLE wantlist_alerts (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            release_id INTEGER NOT NULL,
            title TEXT NOT NULL,
            alert_type TEXT NOT NULL,
            old_price REAL,
            new_price REAL,
            target_price REAL,
            num_for_sale INTEGER,
            acknowledged INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL,
            notify_status TEXT,
            notified_at TEXT,
            notify_error TEXT
        )
        """
    )
    conn.execute(
        """
        INSERT INTO wantlist_alerts (
            release_id, title, alert_type, created_at, notify_status, notified_at, notify_error
        ) VALUES (1, 'Legacy Album', 'back_in_stock', '2026-12-01T00:00:00+00:00',
                  'sent', '2026-12-01T00:00:05+00:00', NULL)
        """
    )
    conn.commit()
    conn.close()

    legacy_store = VinylStore(legacy_db)
    tg_last = legacy_store.get_last_wantlist_alert_delivery("telegram")
    assert tg_last is not None
    assert tg_last["notify_status"] == "sent"
    assert legacy_store.get_last_wantlist_alert_delivery("discord") is None


def test_load_settings_reads_discord_bot_token_channel_and_gateway_override(
    tmp_path: Path, monkeypatch
) -> None:
    env_file = tmp_path / "discord_bot.env"
    env_file.write_text(
        "\n".join(
            [
                'DISCORD_BOT_TOKEN="FAKE_BOT_TOKEN_1234567890_SECRET"',
                "DISCORD_CHANNEL_ID=1234567890123456789",
                "DISCORD_API_BASE=https://discord.test/api/v10/",
                "DISCORD_GATEWAY_URL=wss://gateway.discord.test/?v=10&encoding=json",
            ]
        ),
        encoding="utf-8",
    )
    for key in (
        "DISCORD_BOT_TOKEN",
        "DISCORD_CHANNEL_ID",
        "DISCORD_API_BASE",
        "DISCORD_GATEWAY_URL",
    ):
        monkeypatch.delenv(key, raising=False)
    monkeypatch.setenv("DISCORD_ENV_FILE", str(env_file))

    settings = load_settings()
    assert settings.discord_bot_configured is True
    assert settings.discord_bot_token == "FAKE_BOT_TOKEN_1234567890_SECRET"
    assert settings.discord_channel_id == "1234567890123456789"
    assert settings.discord_api_base == "https://discord.test/api/v10"
    assert settings.discord_gateway_url == "wss://gateway.discord.test/?v=10&encoding=json"

    monkeypatch.setenv("DISCORD_CHANNEL_ID", "not-numeric")
    monkeypatch.setenv("DISCORD_GATEWAY_URL", "http://invalid-scheme.example")
    invalid = load_settings()
    assert invalid.discord_channel_id is None
    assert invalid.discord_gateway_url is None


def test_telegram_reply_markup_active_dismissed_and_preserves_urls() -> None:
    from app.services.notifier import _build_reply_markup, _mark_telegram_markup_dismissed

    active = _build_reply_markup(555, "https://vinyl.example.com", alert_id=42)
    assert active["inline_keyboard"][0][0]["text"] == "Buy on Discogs"
    assert active["inline_keyboard"][0][1]["text"] == "Open Dashboard"
    assert active["inline_keyboard"][1] == [
        {"text": "✓ Dismiss", "callback_data": "ack_alert:42"}
    ]

    test_markup = _build_reply_markup(999123, None, is_test=True)
    assert len(test_markup["inline_keyboard"][0]) == 1
    assert test_markup["inline_keyboard"][1] == [
        {"text": "✓ Dismiss", "callback_data": "ack_alert:test"}
    ]

    dismissed = _mark_telegram_markup_dismissed(test_markup)
    assert dismissed["inline_keyboard"][0] == test_markup["inline_keyboard"][0]
    assert dismissed["inline_keyboard"][1] == [
        {"text": "✓ Dismissed", "callback_data": "ack_done"}
    ]

    direct_dismissed = _build_reply_markup(555, "https://vinyl.example.com", dismissed=True)
    assert direct_dismissed["inline_keyboard"][1] == [
        {"text": "✓ Dismissed", "callback_data": "ack_done"}
    ]


def test_telegram_callback_poller_handles_ack_idempotency_test_auth_and_readonly(
    tmp_path: Path,
) -> None:
    from app.services.notifier import TelegramCallbackPoller

    secret = "123456:POLLER_SECRET_TOKEN"
    chat_id = "-100999888777"
    store = VinylStore(tmp_path / "vinyl.db")
    alert = store.create_wantlist_alert(
        release_id=555001,
        title="Test LP",
        alert_type="back_in_stock",
        old_price=80.0,
        new_price=45.0,
        target_price=50.0,
        num_for_sale=2,
        created_at="2026-12-30T00:00:00+00:00",
    )
    alert_id = int(alert["id"])

    row1 = [
        {
            "text": "Buy on Discogs",
            "url": "https://www.discogs.com/sell/release/999123?sort=price%2Casc&ev=rb",
        },
        {"text": "Open Dashboard", "url": "https://vinyl.example.com/#/wantlist"},
    ]
    answers: list[dict[str, Any]] = []
    edits: list[dict[str, Any]] = []
    offsets: list[int] = []
    state: dict[str, Any] = {"updates": [], "status": 200, "read_only": False}

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/getUpdates"):
            body = json.loads(request.content.decode("utf-8"))
            offsets.append(body["offset"])
            assert body["allowed_updates"] == ["callback_query"]
            if state["status"] != 200:
                return httpx.Response(
                    state["status"],
                    json={"ok": False, "description": f"Conflict on bot{secret}"},
                )
            return httpx.Response(200, json={"ok": True, "result": state["updates"]})
        if request.url.path.endswith("/answerCallbackQuery"):
            answers.append(json.loads(request.content.decode("utf-8")))
            return httpx.Response(200, json={"ok": True, "result": True})
        if request.url.path.endswith("/editMessageReplyMarkup"):
            edits.append(json.loads(request.content.decode("utf-8")))
            return httpx.Response(200, json={"ok": True, "result": True})
        return httpx.Response(404)

    async def _run() -> None:
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            poller = TelegramCallbackPoller(
                store=store,
                resolve_config=lambda: (secret, True, chat_id, "env", None, "none"),
                is_read_only=lambda: state["read_only"],
                api_base="https://api.telegram.test",
                app_public_url="https://vinyl.example.com",
                poll_timeout=1,
                http_client=client,
            )

            # Unauthorized chat rejected without DB write or markup edit
            state["updates"] = [
                {
                    "update_id": 10,
                    "callback_query": {
                        "id": "cq-unauth",
                        "data": f"ack_alert:{alert_id}",
                        "message": {"chat": {"id": "-100000000"}, "message_id": 1},
                    },
                }
            ]
            assert await poller.poll_once() == "ok"
            assert poller.poller_active is True
            assert store.get_wantlist_alert(alert_id)["acknowledged"] is False  # type: ignore[index]
            assert answers[-1]["text"] == "Unauthorized chat"
            assert edits == []

            # Read-only rejected without DB write
            state["read_only"] = True
            state["updates"] = [
                {
                    "update_id": 11,
                    "callback_query": {
                        "id": "cq-ro",
                        "data": f"ack_alert:{alert_id}",
                        "message": {"chat": {"id": chat_id}, "message_id": 2},
                    },
                }
            ]
            assert await poller.poll_once() == "ok"
            assert offsets[-1] == 11
            assert store.get_wantlist_alert(alert_id)["acknowledged"] is False  # type: ignore[index]
            assert answers[-1]["text"] == "Dashboard is in read-only mode"
            assert edits == []

            # Valid dismiss acknowledges DB and edits markup preserving Row 1 URLs
            state["read_only"] = False
            state["updates"] = [
                {
                    "update_id": 12,
                    "callback_query": {
                        "id": "cq-ok",
                        "data": f"ack_alert:{alert_id}",
                        "message": {
                            "chat": {"id": chat_id},
                            "message_id": 3,
                            "reply_markup": {
                                "inline_keyboard": [
                                    row1,
                                    [
                                        {
                                            "text": "✓ Dismiss",
                                            "callback_data": f"ack_alert:{alert_id}",
                                        }
                                    ],
                                ]
                            },
                        },
                    },
                },
                # Already dismissed idempotency
                {
                    "update_id": 13,
                    "callback_query": {
                        "id": "cq-dup",
                        "data": f"ack_alert:{alert_id}",
                        "message": {
                            "chat": {"id": chat_id},
                            "message_id": 3,
                            "reply_markup": {"inline_keyboard": [row1]},
                        },
                    },
                },
                # Test alert preserves Row 1 release URL buttons
                {
                    "update_id": 14,
                    "callback_query": {
                        "id": "cq-test",
                        "data": "ack_alert:test",
                        "message": {
                            "chat": {"id": chat_id},
                            "message_id": 4,
                            "reply_markup": {
                                "inline_keyboard": [
                                    row1,
                                    [{"text": "✓ Dismiss", "callback_data": "ack_alert:test"}],
                                ]
                            },
                        },
                    },
                },
                # Not found
                {
                    "update_id": 15,
                    "callback_query": {
                        "id": "cq-miss",
                        "data": "ack_alert:999999",
                        "message": {"chat": {"id": chat_id}, "message_id": 5},
                    },
                },
                # ack_done
                {
                    "update_id": 16,
                    "callback_query": {
                        "id": "cq-done",
                        "data": "ack_done",
                        "message": {"chat": {"id": chat_id}, "message_id": 3},
                    },
                },
            ]
            assert await poller.poll_once() == "ok"
            assert store.get_wantlist_alert(alert_id)["acknowledged"] is True  # type: ignore[index]
            assert [a["text"] for a in answers[-5:]] == [
                "Dismissed in dashboard",
                "Already dismissed",
                "Test alert dismissed",
                "Not found",
                "Already dismissed",
            ]
            assert len(edits) == 3
            for edit in edits:
                assert edit["reply_markup"]["inline_keyboard"][0] == row1
                assert edit["reply_markup"]["inline_keyboard"][1] == [
                    {"text": "✓ Dismissed", "callback_data": "ack_done"}
                ]

            # 409 Conflict backs off and clears poller_active
            state["status"] = 409
            assert await poller.poll_once() == "conflict"
            assert poller.poller_active is False

    asyncio.run(_run())


def test_discord_bot_notifier_multipart_json_fallback_and_components(tmp_path: Path) -> None:
    from app.services.notifier import DiscordBotNotifier, redact_discord_bot_token

    covers_dir = tmp_path / "covers"
    covers_dir.mkdir(parents=True, exist_ok=True)
    (covers_dir / "rel_555001.jpg").write_bytes(b"\xff\xd8\xff\xe0BOT_COVER_JPEG")

    dc_bot_token = "FAKE_DISCORD_BOT_TOKEN_1234567890"
    assert dc_bot_token not in redact_discord_bot_token(
        f"Authorization: Bot {dc_bot_token}", dc_bot_token
    )
    assert dc_bot_token not in redact_notification_secrets(
        f"err Bot {dc_bot_token}", discord_bot_token=dc_bot_token
    )

    seen: list[httpx.Request] = []
    mode = {"fail_multipart": False}

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        ctype = request.headers.get("content-type", "")
        if mode["fail_multipart"] and "multipart/form-data" in ctype:
            return httpx.Response(500, json={"message": f"Fail Bot {dc_bot_token}"})
        return httpx.Response(200, json={"id": "msg-bot-1"})

    async def _run() -> None:
        store = VinylStore(tmp_path / "vinyl.db")
        item = _seed_wantlist_item(store, 555001)
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            notifier = DiscordBotNotifier(
                bot_token=dc_bot_token,
                channel_id="111111111111111111",
                thread_id="222222222222222222",
                api_base="https://discord.test/api/v10",
                app_public_url="https://vinyl.example.com",
                covers_dir=covers_dir,
                http_client=client,
            )
            res = await notifier.send(_make_alert(id=77), item)
            assert res.status == "sent"
            assert res.used_photo is True

            mode["fail_multipart"] = True
            res_fb = await notifier.send(_make_alert(id=78, alert_type="test"), item)
            assert res_fb.status == "sent"
            assert res_fb.used_photo is False

    asyncio.run(_run())
    assert len(seen) == 3
    first = seen[0]
    assert first.url.path == "/api/v10/channels/222222222222222222/messages"
    assert first.headers["Authorization"] == f"Bot {dc_bot_token}"
    raw_first = first.content.decode("latin-1")
    assert "BOT_COVER_JPEG" in raw_first
    assert 'name="files[0]"' in raw_first
    assert '"custom_id": "ack_alert:77"' in raw_first
    assert '"label": "Buy on Discogs"' in raw_first
    assert '"label": "Open Dashboard"' in raw_first

    fb_json = json.loads(seen[2].content.decode("utf-8"))
    assert "thumbnail" not in fb_json["embeds"][0]
    buttons = fb_json["components"][0]["components"]
    assert [b["label"] for b in buttons] == ["Buy on Discogs", "Open Dashboard", "✓ Dismiss"]
    assert buttons[2]["custom_id"] == "ack_alert:78"


def test_notifier_prefers_discord_bot_over_webhook_and_api_channel_validation(
    tmp_path: Path,
) -> None:
    dc_bot_token = "FAKE_DC_BOT_PRIORITY_TOKEN_123456"
    dc_webhook = "https://discord.test/api/webhooks/1111222233334444/FAKE_WH_TOKEN"
    called: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        called.append(f"{request.method} {request.url.path}")
        if request.headers.get("Authorization") == f"Bot {dc_bot_token}":
            return httpx.Response(200, json={"id": "bot-msg"})
        return httpx.Response(200, json={"id": "wh-msg"})

    # Bot token set without channel ID -> not ready yet, falls back to webhook if present
    partial_settings = _make_settings(
        tmp_path / "partial",
        bot_token=None,
        chat_id=None,
        discord_bot_token=dc_bot_token,
        discord_channel_id=None,
        discord_webhook_url=None,
    )
    partial_store = VinylStore(partial_settings.db_path)

    async def _exercise() -> None:
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            notifier = NotifierService(partial_store, partial_settings, http_client=client)
            app = create_app(partial_settings, store=partial_store, notifier_service=notifier)
            with TestClient(app) as api_client:
                st = api_client.get("/api/wantlist/notifications/status")
                dc = st.json()["discord"]
                assert dc["bot_configured"] is True
                assert dc["channel_configured"] is False
                assert dc["delivery_mode"] == "none"
                assert dc["ready"] is False
                assert dc_bot_token not in st.text

                test_400 = api_client.post("/api/wantlist/notifications/discord/test")
                assert test_400.status_code == 400
                assert (
                    api_client.patch(
                        "/api/settings", json={"discord_channel_id": "invalid"}
                    ).status_code
                    == 422
                )
                saved = api_client.patch(
                    "/api/settings", json={"discord_channel_id": " 333444555666777888 "}
                )
                assert saved.status_code == 200
                assert saved.json()["discord_channel_id"] == "333444555666777888"

                st2 = api_client.get("/api/wantlist/notifications/status").json()["discord"]
                assert st2["delivery_mode"] == "bot"
                assert st2["channel_id_source"] == "settings"
                assert st2["effective_channel_id"] == "333444555666777888"
                assert st2["ready"] is True

                ok = api_client.post("/api/wantlist/notifications/discord/test")
                assert ok.status_code == 200
                assert called[-1] == "POST /api/v10/channels/333444555666777888/messages"

            # Both Bot (+ channel) and Webhook configured -> Bot wins
            both_settings = _make_settings(
                tmp_path / "both",
                bot_token=None,
                chat_id=None,
                discord_bot_token=dc_bot_token,
                discord_channel_id="444555666777888999",
                discord_webhook_url=dc_webhook,
            )
            both_store = VinylStore(both_settings.db_path)
            item = _seed_wantlist_item(both_store, 555001)
            both_notifier = NotifierService(both_store, both_settings, http_client=client)
            called.clear()
            res = await both_notifier.notify_wantlist_alert(_make_alert(id=5), item)
            assert res.status == "sent"
            assert called == ["POST /api/v10/channels/444555666777888999/messages"]

    asyncio.run(_exercise())


def test_discord_gateway_listener_lifecycle_and_interactions(tmp_path: Path) -> None:
    from app.services.notifier import DiscordGatewayListener

    dc_bot_token = "FAKE_GATEWAY_BOT_TOKEN_123456789"
    channel_id = "111222333444555666"
    thread_id = "777888999000111222"
    store = VinylStore(tmp_path / "vinyl.db")
    alert = store.create_wantlist_alert(
        release_id=555001,
        title="Gateway Test LP",
        alert_type="back_in_stock",
        old_price=60.0,
        new_price=40.0,
        target_price=45.0,
        num_for_sale=1,
        created_at="2026-12-30T00:00:00+00:00",
    )
    alert_id = int(alert["id"])

    link_buttons = [
        {"type": 2, "style": 5, "label": "Buy on Discogs", "url": "https://www.discogs.com/sell/release/555001"},
        {"type": 2, "style": 5, "label": "Open Dashboard", "url": "https://vinyl.example.com/#/wantlist"},
    ]
    components = [
        {
            "type": 1,
            "components": [
                *link_buttons,
                {"type": 2, "style": 2, "label": "✓ Dismiss", "custom_id": f"ack_alert:{alert_id}"},
            ],
        }
    ]

    class _FakeWS:
        def __init__(self, messages: list[dict[str, Any]]) -> None:
            self._messages = [json.dumps(m) for m in messages]
            self.sent: list[dict[str, Any]] = []
            self.closed = False

        def __aiter__(self):
            self._iter = iter(self._messages)
            return self

        async def __anext__(self) -> str:
            try:
                return next(self._iter)
            except StopIteration as exc:
                raise StopAsyncIteration from exc

        async def send(self, data: str) -> None:
            self.sent.append(json.loads(data))

        async def close(self) -> None:
            self.closed = True

    callbacks: list[dict[str, Any]] = []
    state = {"read_only": False}

    def handler(request: httpx.Request) -> httpx.Response:
        callbacks.append(
            {
                "path": request.url.path,
                "body": json.loads(request.content.decode("utf-8")),
            }
        )
        return httpx.Response(204)

    messages: list[dict[str, Any]] = [
        {"op": 10, "d": {"heartbeat_interval": 41250}},
        {"op": 1, "d": None},
        {"op": 0, "s": 1, "t": "READY", "d": {}},
        # Unauthorized channel
        {
            "op": 0,
            "s": 2,
            "t": "INTERACTION_CREATE",
            "d": {
                "id": "i-unauth",
                "token": "tok-1",
                "type": 3,
                "channel_id": "999999999999999999",
                "data": {"custom_id": f"ack_alert:{alert_id}"},
                "message": {"components": components},
            },
        },
        # Valid dismiss in configured channel
        {
            "op": 0,
            "s": 3,
            "t": "INTERACTION_CREATE",
            "d": {
                "id": "i-ok",
                "token": "tok-2",
                "type": 3,
                "channel_id": channel_id,
                "data": {"custom_id": f"ack_alert:{alert_id}"},
                "message": {"components": components},
            },
        },
        # Test alert in a thread whose parent_id matches configured channel
        {
            "op": 0,
            "s": 4,
            "t": "INTERACTION_CREATE",
            "d": {
                "id": "i-thread",
                "token": "tok-3",
                "type": 3,
                "channel_id": thread_id,
                "channel": {"parent_id": channel_id},
                "data": {"custom_id": "ack_alert:test"},
                "message": {
                    "components": [
                        {
                            "type": 1,
                            "components": [
                                *link_buttons,
                                {
                                    "type": 2,
                                    "style": 2,
                                    "label": "✓ Dismiss",
                                    "custom_id": "ack_alert:test",
                                },
                            ],
                        }
                    ]
                },
            },
        },
        # Missing alert
        {
            "op": 0,
            "s": 5,
            "t": "INTERACTION_CREATE",
            "d": {
                "id": "i-miss",
                "token": "tok-4",
                "type": 3,
                "channel_id": channel_id,
                "data": {"custom_id": "ack_alert:999999"},
                "message": {"components": components},
            },
        },
        # ack_done
        {
            "op": 0,
            "s": 6,
            "t": "INTERACTION_CREATE",
            "d": {
                "id": "i-done",
                "token": "tok-5",
                "type": 3,
                "channel_id": channel_id,
                "data": {"custom_id": "ack_done"},
                "message": {"components": components},
            },
        },
    ]

    ws = _FakeWS(messages)

    async def _run() -> None:
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            listener = DiscordGatewayListener(
                store=store,
                resolve_config=lambda: (
                    None,
                    dc_bot_token,
                    True,
                    channel_id,
                    "env",
                    None,
                    "none",
                    "bot",
                ),
                is_read_only=lambda: state["read_only"],
                api_base="https://discord.test/api/v10",
                http_client=client,
            )
            await listener.run_session(ws, client, bot_token=dc_bot_token)
            assert listener.gateway_connected is False

            # Read-only guard
            state["read_only"] = True
            await listener.handle_interaction(
                client,
                bot_token=dc_bot_token,
                effective_channel_id=channel_id,
                effective_thread_id=None,
                interaction={
                    "id": "i-ro",
                    "token": "tok-ro",
                    "type": 3,
                    "channel_id": channel_id,
                    "data": {"custom_id": f"ack_alert:{alert_id}"},
                    "message": {"components": components},
                },
            )

    asyncio.run(_run())
    # Identify sent with intents=0 and immediate heartbeat reply
    identify = next(m for m in ws.sent if m["op"] == 2)
    assert identify["d"]["intents"] == 0
    assert identify["d"]["token"] == dc_bot_token
    assert any(m["op"] == 1 for m in ws.sent)

    assert store.get_wantlist_alert(alert_id)["acknowledged"] is True  # type: ignore[index]
    assert callbacks[0]["body"] == {
        "type": 4,
        "data": {"content": "Unauthorized channel", "flags": 64},
    }
    assert callbacks[1]["body"]["type"] == 7
    updated_btns = callbacks[1]["body"]["data"]["components"][0]["components"]
    assert updated_btns[:2] == link_buttons
    assert updated_btns[2] == {
        "type": 2,
        "style": 3,
        "label": "✓ Dismissed",
        "custom_id": "ack_done",
        "disabled": True,
    }
    assert callbacks[2]["body"]["type"] == 7
    assert callbacks[3]["body"] == {
        "type": 4,
        "data": {"content": "Alert not found", "flags": 64},
    }
    assert callbacks[4]["body"] == {
        "type": 4,
        "data": {"content": "Already dismissed", "flags": 64},
    }
    assert callbacks[5]["body"] == {
        "type": 4,
        "data": {"content": "Dashboard is in read-only mode", "flags": 64},
    }


def test_notifier_does_not_start_listeners_when_scheduler_disabled(tmp_path: Path) -> None:
    started = {"count": 0}
    settings = _make_settings(
        tmp_path,
        discord_bot_token="FAKE_NO_START_TOKEN",
        discord_channel_id="123456789012345678",
    )
    store = VinylStore(settings.db_path)
    notifier = NotifierService(store, settings)
    orig_start = notifier.start

    def _spy_start() -> None:
        started["count"] += 1
        orig_start()

    notifier.start = _spy_start  # type: ignore[method-assign]
    app = create_app(settings, store=store, notifier_service=notifier)
    with TestClient(app) as client:
        status = client.get("/api/wantlist/notifications/status").json()
        assert started["count"] == 0
        assert status["poller_active"] is False
        assert status["discord"]["gateway_connected"] is False
