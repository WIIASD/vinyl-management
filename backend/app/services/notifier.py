from __future__ import annotations

import asyncio
import html
import ipaddress
import json
import logging
import re
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal, Protocol
from urllib.parse import parse_qsl, urlencode, urljoin, urlsplit, urlunsplit

import httpx
import websockets

from app.config import Settings
from app.db import VinylStore, utc_now_iso
from app.models import (
    DiscordNotificationStatus,
    TelegramNotificationStatus,
    TelegramTestResponse,
)

logger = logging.getLogger(__name__)

MAX_COVER_BYTES = 5_000_000
MAX_CAPTION_CHARS = 1024
MAX_MESSAGE_CHARS = 4096
COVER_FETCH_TIMEOUT_SECONDS = 5.0
MAX_COVER_REDIRECTS = 2

_LOCAL_COVER_EXTS: tuple[tuple[str, str], ...] = (
    ("jpg", "image/jpeg"),
    ("jpeg", "image/jpeg"),
    ("png", "image/png"),
    ("webp", "image/webp"),
)

_ALERT_BADGES: dict[str, str] = {
    "back_in_stock": "🔔 <b>Back in Stock</b>",
    "target_hit": "🎯 <b>Target Price Hit</b>",
    "new_low": "📉 <b>New All-Time Low</b>",
    "price_drop": "💸 <b>Price Drop</b>",
    "test": "✅ <b>Test Wantlist Alert</b>",
}

_DISCORD_ALERT_BADGES: dict[str, str] = {
    "back_in_stock": "🔔 Back in Stock",
    "target_hit": "🎯 Target Price Hit",
    "new_low": "📉 New All-Time Low",
    "price_drop": "💸 Price Drop",
    "test": "✅ Test Wantlist Alert",
}

_DISCORD_ALERT_COLORS: dict[str, int] = {
    "back_in_stock": 0xD6A054,
    "target_hit": 0x5EA87A,
    "new_low": 0x6B9AC4,
    "price_drop": 0xD47A5A,
    "test": 0x5EA87A,
}

_GENERIC_BOT_TOKEN_RE = re.compile(r"bot\d+:[A-Za-z0-9_-]+")
_GENERIC_DISCORD_WEBHOOK_URL_RE = re.compile(
    r"https?://[^/\s]+/api(?:/v\d+)?/webhooks/\d+/[A-Za-z0-9._-]+"
)
_GENERIC_DISCORD_WEBHOOK_PATH_RE = re.compile(r"/webhooks/(\d+)/[A-Za-z0-9._-]+")
_GENERIC_DISCORD_BOT_AUTH_RE = re.compile(r"Bot\s+[A-Za-z0-9._-]{20,}")
_DISCORD_WEBHOOK_ID_RE = re.compile(r"/webhooks/(\d+)/")
_DISCORD_INTERACTION_URL_RE = re.compile(r"/interactions/(\d+)/[A-Za-z0-9._-]+")
_DEFAULT_DISCORD_GATEWAY_URL = "wss://gateway.discord.gg/?v=10&encoding=json"


class NotifierConfigError(RuntimeError):
    """Raised when required notification configuration is missing."""


class NotifierDeliveryError(RuntimeError):
    """Raised when a notification provider fails to deliver an alert."""


@dataclass
class DeliveryResult:
    status: Literal["sent", "partial", "failed", "disabled", "unconfigured"]
    used_photo: bool = False
    error: str | None = None
    notified_at: str | None = None
    provider_results: dict[str, dict[str, Any]] | None = None


def _redact_telegram_raw(text: str, bot_token: str | None = None) -> str:
    cleaned = str(text or "")
    if bot_token:
        cleaned = cleaned.replace(f"bot{bot_token}", "bot[REDACTED]")
        cleaned = cleaned.replace(bot_token, "[REDACTED]")
    return _GENERIC_BOT_TOKEN_RE.sub("bot[REDACTED]", cleaned)


def redact_telegram_secret(text: str, bot_token: str | None = None) -> str:
    """Ensure Telegram bot tokens never leak into logs, errors, or DB rows."""
    return _redact_telegram_raw(text, bot_token)[:400]


def _redact_discord_raw(text: str, webhook_url: str | None = None) -> str:
    cleaned = str(text or "")
    if webhook_url:
        cleaned = cleaned.replace(webhook_url, "[REDACTED]")
    cleaned = _GENERIC_DISCORD_WEBHOOK_URL_RE.sub("[REDACTED]", cleaned)
    return _GENERIC_DISCORD_WEBHOOK_PATH_RE.sub(r"/webhooks/\1/[REDACTED]", cleaned)


def redact_discord_secret(text: str, webhook_url: str | None = None) -> str:
    """Ensure Discord webhook URLs and tokens never leak into logs, errors, or DB rows."""
    return _redact_discord_raw(text, webhook_url)[:400]


def _redact_discord_bot_raw(text: str, bot_token: str | None = None) -> str:
    cleaned = str(text or "")
    if bot_token:
        cleaned = cleaned.replace(f"Bot {bot_token}", "Bot [REDACTED]")
        cleaned = cleaned.replace(bot_token, "[REDACTED]")
    cleaned = _GENERIC_DISCORD_BOT_AUTH_RE.sub("Bot [REDACTED]", cleaned)
    return _DISCORD_INTERACTION_URL_RE.sub(r"/interactions/\1/[REDACTED]", cleaned)


def redact_discord_bot_token(text: str, bot_token: str | None = None) -> str:
    """Ensure Discord bot tokens and interaction tokens never leak into logs or DB rows."""
    return _redact_discord_bot_raw(text, bot_token)[:400]


def redact_notification_secrets(
    text: str,
    *,
    bot_token: str | None = None,
    webhook_url: str | None = None,
    discord_bot_token: str | None = None,
) -> str:
    """Redact Telegram and Discord secrets before logging or persisting errors."""
    cleaned = _redact_telegram_raw(text, bot_token)
    cleaned = _redact_discord_raw(cleaned, webhook_url)
    cleaned = _redact_discord_bot_raw(cleaned, discord_bot_token)
    return cleaned[:400]


def _mask_chat_id(chat_id: str | None) -> str | None:
    if not chat_id:
        return None
    if len(chat_id) > 4:
        return f"…{chat_id[-4:]}"
    return "…"


def _mask_discord_webhook(webhook_url: str | None) -> str | None:
    if not webhook_url:
        return None
    match = _DISCORD_WEBHOOK_ID_RE.search(webhook_url)
    if not match:
        return None
    wid = match.group(1)
    if len(wid) > 4:
        return f"…{wid[-4:]}"
    return "…"


def _is_safe_https_cover_url(url: str) -> bool:
    try:
        parts = urlsplit(url)
    except ValueError:
        return False
    if parts.scheme.lower() != "https" or not parts.hostname:
        return False
    host = parts.hostname.strip().lower().strip("[]")
    if not host or host == "localhost" or host.endswith((".localhost", ".local")):
        return False
    try:
        addr = ipaddress.ip_address(host)
    except ValueError:
        return True
    return not (
        addr.is_private
        or addr.is_loopback
        or addr.is_link_local
        or addr.is_reserved
        or addr.is_multicast
        or addr.is_unspecified
    )


def _format_usd(value: float | int | None) -> str | None:
    if value is None:
        return None
    try:
        num = float(value)
    except (TypeError, ValueError):
        return None
    return f"${num:.2f}"


def _dismiss_alert_by_id(
    store: VinylStore,
    raw_id: str,
) -> Literal["dismissed", "already_dismissed", "not_found"]:
    if not raw_id.isdigit():
        return "not_found"
    alert_id = int(raw_id)
    existing = store.get_wantlist_alert(alert_id)
    if existing is None:
        return "not_found"
    if existing.get("acknowledged"):
        return "already_dismissed"
    return "dismissed" if store.acknowledge_wantlist_alert(alert_id) else "not_found"


def _build_reply_markup(
    release_id: int,
    app_public_url: str | None,
    *,
    alert_id: int | None = None,
    is_test: bool = False,
    dismissed: bool = False,
) -> dict[str, Any]:
    row1: list[dict[str, str]] = [
        {
            "text": "Buy on Discogs",
            "url": f"https://www.discogs.com/sell/release/{release_id}?sort=price%2Casc&ev=rb",
        }
    ]
    if app_public_url:
        row1.append(
            {
                "text": "Open Dashboard",
                "url": f"{app_public_url.rstrip('/')}/#/wantlist",
            }
        )
    keyboard: list[list[dict[str, str]]] = [row1]
    if dismissed:
        keyboard.append([{"text": "✓ Dismissed", "callback_data": "ack_done"}])
    elif alert_id is not None:
        keyboard.append([{"text": "✓ Dismiss", "callback_data": f"ack_alert:{alert_id}"}])
    elif is_test:
        keyboard.append([{"text": "✓ Dismiss", "callback_data": "ack_alert:test"}])
    return {"inline_keyboard": keyboard}


def _mark_telegram_markup_dismissed(
    existing_markup: Any,
    *,
    release_id: int | None = None,
    app_public_url: str | None = None,
) -> dict[str, Any]:
    rows: list[list[dict[str, Any]]] = []
    if isinstance(existing_markup, dict) and isinstance(
        existing_markup.get("inline_keyboard"), list
    ):
        for raw_row in existing_markup["inline_keyboard"]:
            if not isinstance(raw_row, list):
                continue
            kept = [
                btn
                for btn in raw_row
                if isinstance(btn, dict)
                and not (
                    str(btn.get("callback_data") or "").startswith("ack_alert:")
                    or str(btn.get("callback_data") or "") == "ack_done"
                )
            ]
            if kept:
                rows.append(kept)
    if not rows and release_id is not None and release_id > 0:
        return _build_reply_markup(release_id, app_public_url, dismissed=True)
    rows.append([{"text": "✓ Dismissed", "callback_data": "ack_done"}])
    return {"inline_keyboard": rows}


def _build_discord_components(
    release_id: int,
    app_public_url: str | None,
    *,
    alert_id: int | None = None,
    is_test: bool = False,
    dismissed: bool = False,
) -> list[dict[str, Any]]:
    buttons: list[dict[str, Any]] = [
        {
            "type": 2,
            "style": 5,
            "label": "Buy on Discogs",
            "url": f"https://www.discogs.com/sell/release/{release_id}?sort=price%2Casc&ev=rb",
        }
    ]
    if app_public_url:
        buttons.append(
            {
                "type": 2,
                "style": 5,
                "label": "Open Dashboard",
                "url": f"{app_public_url.rstrip('/')}/#/wantlist",
            }
        )
    if dismissed:
        buttons.append(
            {
                "type": 2,
                "style": 3,
                "label": "✓ Dismissed",
                "custom_id": "ack_done",
                "disabled": True,
            }
        )
    elif alert_id is not None:
        buttons.append(
            {
                "type": 2,
                "style": 2,
                "label": "✓ Dismiss",
                "custom_id": f"ack_alert:{alert_id}",
            }
        )
    elif is_test:
        buttons.append(
            {
                "type": 2,
                "style": 2,
                "label": "✓ Dismiss",
                "custom_id": "ack_alert:test",
            }
        )
    return [{"type": 1, "components": buttons}]


def _mark_discord_components_dismissed(existing_components: Any) -> list[dict[str, Any]]:
    dismissed_btn: dict[str, Any] = {
        "type": 2,
        "style": 3,
        "label": "✓ Dismissed",
        "custom_id": "ack_done",
        "disabled": True,
    }
    rows: list[dict[str, Any]] = []
    replaced = False
    if isinstance(existing_components, list):
        for raw_row in existing_components:
            if not isinstance(raw_row, dict) or not isinstance(raw_row.get("components"), list):
                continue
            new_buttons: list[dict[str, Any]] = []
            for raw_btn in raw_row["components"]:
                if not isinstance(raw_btn, dict):
                    continue
                cid = str(raw_btn.get("custom_id") or "")
                if cid.startswith("ack_alert:") or cid == "ack_done":
                    new_buttons.append(dict(dismissed_btn))
                    replaced = True
                else:
                    new_buttons.append(dict(raw_btn))
            if new_buttons:
                rows.append({"type": 1, "components": new_buttons})
    if not replaced:
        if rows:
            rows[0]["components"].append(dict(dismissed_btn))
        else:
            rows.append({"type": 1, "components": [dict(dismissed_btn)]})
    return rows


def _format_alert_html(
    alert_record: dict[str, Any],
    item: dict[str, Any],
    *,
    max_chars: int,
) -> str:
    alert_type = str(alert_record.get("alert_type") or "price_drop")
    badge = _ALERT_BADGES.get(alert_type, "🔔 <b>Wantlist Alert</b>")

    raw_title = str(alert_record.get("title") or item.get("title") or "Untitled Release").strip()
    raw_artists = [str(a).strip() for a in (item.get("artists") or []) if str(a).strip()]
    year = item.get("year")
    is_grail = str(item.get("priority") or "").lower() == "high"

    meta_parts: list[str] = []
    if raw_artists:
        meta_parts.append(html.escape(", ".join(raw_artists)))
    if year:
        meta_parts.append(f"({html.escape(str(year))})")
    meta_line = " ".join(meta_parts)
    if is_grail:
        meta_line = f"{meta_line} · <b>Grail</b>" if meta_line else "<b>Grail</b>"

    new_price = alert_record.get("new_price")
    if new_price is None:
        new_price = item.get("lowest_price")
    old_price = alert_record.get("old_price")
    target_price = alert_record.get("target_price")
    if target_price is None:
        target_price = item.get("target_price_usd")
    num_for_sale = alert_record.get("num_for_sale")
    if num_for_sale is None:
        num_for_sale = item.get("num_for_sale")

    price_parts: list[str] = []
    new_fmt = _format_usd(new_price)
    if new_fmt is not None:
        price_str = f"<b>{html.escape(new_fmt)}</b>"
        old_fmt = _format_usd(old_price)
        if old_fmt is not None and old_price is not None and new_price is not None:
            try:
                old_f = float(old_price)
                new_f = float(new_price)
                if old_f > 0 and old_f != new_f:
                    pct = ((new_f - old_f) / old_f) * 100.0
                    sign = "+" if pct > 0 else ""
                    price_str += f" (was {html.escape(old_fmt)}, {sign}{pct:.1f}%)"
            except (TypeError, ValueError):
                pass
        price_parts.append(price_str)
    elif old_price is not None:
        old_fmt = _format_usd(old_price)
        if old_fmt is not None:
            price_parts.append(f"was {html.escape(old_fmt)}")

    target_fmt = _format_usd(target_price)
    if target_fmt is not None:
        price_parts.append(f"Target {html.escape(target_fmt)}")

    if num_for_sale is not None:
        price_parts.append(f"{int(num_for_sale)} for sale")

    price_line = " · ".join(price_parts)

    def _assemble(title_text: str, meta_text: str) -> str:
        lines = [badge, f"<b>{html.escape(title_text)}</b>"]
        if meta_text:
            lines.append(meta_text)
        if price_line:
            lines.append(price_line)
        return "\n".join(lines)

    rendered = _assemble(raw_title, meta_line)
    if len(rendered) <= max_chars:
        return rendered

    # Shrink title first while keeping all HTML tags balanced.
    overflow = len(rendered) - max_chars
    allowed_title = max(20, len(raw_title) - overflow - 12)
    short_title = f"{raw_title[:allowed_title].rstrip()}…"
    rendered = _assemble(short_title, meta_line)
    if len(rendered) <= max_chars:
        return rendered

    # Drop meta line if artists list itself is unusually large.
    rendered = _assemble(short_title, "<b>Grail</b>" if is_grail else "")
    if len(rendered) <= max_chars:
        return rendered
    return _assemble(raw_title[:40].rstrip() + "…", "")[:max_chars]


def _extract_telegram_error(response: httpx.Response, bot_token: str) -> str:
    detail = f"HTTP {response.status_code}"
    try:
        payload = response.json()
        if isinstance(payload, dict) and payload.get("description"):
            detail = f"HTTP {response.status_code}: {payload['description']}"
    except ValueError:
        body = response.text.strip()
        if body:
            detail = f"HTTP {response.status_code}: {body[:200]}"
    return redact_telegram_secret(detail, bot_token)


def _check_telegram_response(response: httpx.Response, bot_token: str) -> None:
    if response.status_code < 200 or response.status_code >= 300:
        raise NotifierDeliveryError(_extract_telegram_error(response, bot_token))
    try:
        payload = response.json()
    except ValueError as exc:
        raise NotifierDeliveryError("Telegram returned an invalid JSON response") from exc
    if not isinstance(payload, dict) or not payload.get("ok"):
        desc = payload.get("description") if isinstance(payload, dict) else "ok=false"
        raise NotifierDeliveryError(
            redact_telegram_secret(f"Telegram API error: {desc}", bot_token)
        )


def _guess_image_ext(content_type: str, url: str) -> tuple[str, str]:
    ctype = content_type.split(";", 1)[0].strip().lower()
    if ctype == "image/png":
        return "cover.png", "image/png"
    if ctype == "image/webp":
        return "cover.webp", "image/webp"
    if ctype in ("image/jpeg", "image/jpg"):
        return "cover.jpg", "image/jpeg"
    path = urlsplit(url).path.lower()
    if path.endswith(".png"):
        return "cover.png", "image/png"
    if path.endswith(".webp"):
        return "cover.webp", "image/webp"
    return "cover.jpg", ctype or "image/jpeg"


def _read_local_cover(covers_dir: Path | None, release_id: int) -> tuple[str, bytes, str] | None:
    if covers_dir is None or release_id <= 0:
        return None
    for ext, mime in _LOCAL_COVER_EXTS:
        candidate = covers_dir / f"rel_{release_id}.{ext}"
        if not candidate.is_file():
            continue
        try:
            size = candidate.stat().st_size
            if size <= 0 or size > MAX_COVER_BYTES:
                continue
            return candidate.name, candidate.read_bytes(), mime
        except OSError:
            continue
    return None


async def _fetch_remote_cover(
    client: httpx.AsyncClient,
    user_agent: str,
    raw_url: str,
) -> tuple[str, bytes, str] | None:
    current_url = raw_url.strip()
    for _ in range(MAX_COVER_REDIRECTS + 1):
        if not _is_safe_https_cover_url(current_url):
            return None
        try:
            async with client.stream(
                "GET",
                current_url,
                headers={"User-Agent": user_agent},
                timeout=COVER_FETCH_TIMEOUT_SECONDS,
                follow_redirects=False,
            ) as response:
                if response.is_redirect:
                    location = response.headers.get("location")
                    if not location:
                        return None
                    current_url = urljoin(current_url, location)
                    continue
                if response.status_code != 200:
                    return None
                content_type = response.headers.get("content-type", "")
                if not content_type.split(";", 1)[0].strip().lower().startswith("image/"):
                    return None
                declared_len = response.headers.get("content-length")
                if declared_len:
                    try:
                        if int(declared_len) > MAX_COVER_BYTES:
                            return None
                    except ValueError:
                        pass
                chunks: list[bytes] = []
                total = 0
                async for chunk in response.aiter_bytes():
                    total += len(chunk)
                    if total > MAX_COVER_BYTES:
                        return None
                    chunks.append(chunk)
                if total <= 0:
                    return None
                filename, mime = _guess_image_ext(content_type, current_url)
                return filename, b"".join(chunks), mime
        except (httpx.HTTPError, ValueError):
            return None
    return None


async def _resolve_cover_asset(
    client: httpx.AsyncClient,
    covers_dir: Path | None,
    user_agent: str,
    release_id: int,
    item: dict[str, Any],
) -> tuple[str, bytes, str] | None:
    local = _read_local_cover(covers_dir, release_id)
    if local is not None:
        return local
    for key in ("cover_image", "thumb"):
        raw_url = str(item.get(key) or "").strip()
        if not raw_url:
            continue
        remote = await _fetch_remote_cover(client, user_agent, raw_url)
        if remote is not None:
            return remote
    return None


def _extract_discord_error(response: httpx.Response, webhook_url: str) -> str:
    detail = f"HTTP {response.status_code}"
    try:
        payload = response.json()
        if isinstance(payload, dict) and payload.get("message"):
            code = payload.get("code")
            if code is not None:
                detail = f"HTTP {response.status_code}: {payload['message']} (code {code})"
            else:
                detail = f"HTTP {response.status_code}: {payload['message']}"
    except ValueError:
        body = response.text.strip()
        if body:
            detail = f"HTTP {response.status_code}: {body[:200]}"
    return redact_discord_secret(detail, webhook_url)


def _check_discord_response(response: httpx.Response, webhook_url: str) -> None:
    if response.status_code < 200 or response.status_code >= 300:
        raise NotifierDeliveryError(_extract_discord_error(response, webhook_url))


def _extract_discord_bot_error(response: httpx.Response, bot_token: str) -> str:
    detail = f"HTTP {response.status_code}"
    try:
        payload = response.json()
        if isinstance(payload, dict) and payload.get("message"):
            code = payload.get("code")
            if code is not None:
                detail = f"HTTP {response.status_code}: {payload['message']} (code {code})"
            else:
                detail = f"HTTP {response.status_code}: {payload['message']}"
    except ValueError:
        body = response.text.strip()
        if body:
            detail = f"HTTP {response.status_code}: {body[:200]}"
    return redact_discord_bot_token(detail, bot_token)


def _check_discord_bot_response(response: httpx.Response, bot_token: str) -> None:
    if response.status_code < 200 or response.status_code >= 300:
        raise NotifierDeliveryError(_extract_discord_bot_error(response, bot_token))


def _build_discord_embed(
    alert_record: dict[str, Any],
    item: dict[str, Any],
    *,
    app_public_url: str | None,
    thumbnail_filename: str | None = None,
) -> dict[str, Any]:
    release_id = int(alert_record.get("release_id") or item.get("release_id") or 0)
    alert_type = str(alert_record.get("alert_type") or "price_drop")
    badge = _DISCORD_ALERT_BADGES.get(alert_type, "🔔 Wantlist Alert")
    color = _DISCORD_ALERT_COLORS.get(alert_type, 0xD6A054)

    raw_title = str(alert_record.get("title") or item.get("title") or "Untitled Release").strip()
    title = f"{raw_title[:255].rstrip()}…" if len(raw_title) > 256 else raw_title
    discogs_url = f"https://www.discogs.com/sell/release/{release_id}?sort=price%2Casc&ev=rb"

    raw_artists = [str(a).strip() for a in (item.get("artists") or []) if str(a).strip()]
    year = item.get("year")
    is_grail = str(item.get("priority") or "").lower() == "high"

    meta_parts: list[str] = []
    if raw_artists:
        meta_parts.append(", ".join(raw_artists))
    if year:
        meta_parts.append(f"({year})")
    meta_line = " ".join(meta_parts)
    if is_grail:
        meta_line = f"{meta_line} · **Grail**" if meta_line else "**Grail**"

    links = [f"[Buy on Discogs]({discogs_url})"]
    if app_public_url:
        links.append(f"[Open Dashboard]({app_public_url.rstrip('/')}/#/wantlist)")
    link_line = " · ".join(links)
    description = f"{meta_line}\n{link_line}" if meta_line else link_line

    new_price = alert_record.get("new_price")
    if new_price is None:
        new_price = item.get("lowest_price")
    old_price = alert_record.get("old_price")
    target_price = alert_record.get("target_price")
    if target_price is None:
        target_price = item.get("target_price_usd")
    num_for_sale = alert_record.get("num_for_sale")
    if num_for_sale is None:
        num_for_sale = item.get("num_for_sale")

    fields: list[dict[str, Any]] = []
    new_fmt = _format_usd(new_price)
    if new_fmt is not None:
        price_val = f"**{new_fmt}**"
        old_fmt = _format_usd(old_price)
        if old_fmt is not None and old_price is not None and new_price is not None:
            try:
                old_f = float(old_price)
                new_f = float(new_price)
                if old_f > 0 and old_f != new_f:
                    pct = ((new_f - old_f) / old_f) * 100.0
                    sign = "+" if pct > 0 else ""
                    price_val += f" (was {old_fmt}, {sign}{pct:.1f}%)"
            except (TypeError, ValueError):
                pass
        fields.append({"name": "Price", "value": price_val, "inline": True})
    elif old_price is not None:
        old_fmt = _format_usd(old_price)
        if old_fmt is not None:
            fields.append({"name": "Price", "value": f"was {old_fmt}", "inline": True})

    target_fmt = _format_usd(target_price)
    if target_fmt is not None:
        fields.append({"name": "Target", "value": target_fmt, "inline": True})

    if num_for_sale is not None:
        fields.append(
            {"name": "Available", "value": f"{int(num_for_sale)} for sale", "inline": True}
        )

    embed: dict[str, Any] = {
        "author": {"name": badge},
        "title": title,
        "url": discogs_url,
        "description": description,
        "color": color,
        "footer": {"text": "Wantlist Deal Alert"},
        "timestamp": utc_now_iso(),
    }
    if fields:
        embed["fields"] = fields
    if thumbnail_filename:
        embed["thumbnail"] = {"url": f"attachment://{thumbnail_filename}"}
    return embed


class NotificationProvider(Protocol):
    async def send(
        self,
        alert_record: dict[str, Any],
        item: dict[str, Any],
    ) -> DeliveryResult: ...


class TelegramNotifier:
    """Delivers wantlist alerts via Telegram Bot API with cover photo and text fallback."""

    def __init__(
        self,
        *,
        bot_token: str,
        chat_id: str,
        thread_id: int | None = None,
        api_base: str = "https://api.telegram.org",
        timeout_seconds: float = 10.0,
        app_public_url: str | None = None,
        covers_dir: Path | None = None,
        user_agent: str = "VinylManagement/1.0",
        http_client: httpx.AsyncClient | None = None,
    ) -> None:
        self.bot_token = bot_token
        self.chat_id = chat_id
        self.thread_id = thread_id
        self.api_base = api_base.rstrip("/")
        self.timeout_seconds = timeout_seconds
        self.app_public_url = app_public_url.rstrip("/") if app_public_url else None
        self.covers_dir = covers_dir
        self.user_agent = user_agent
        self._client = http_client

    def _get_client(self) -> httpx.AsyncClient:
        if self._client is None:
            raise RuntimeError("TelegramNotifier requires an initialized httpx.AsyncClient")
        return self._client

    async def _send_photo(
        self,
        *,
        photo: tuple[str, bytes, str],
        caption: str,
        reply_markup: dict[str, Any],
    ) -> None:
        url = f"{self.api_base}/bot{self.bot_token}/sendPhoto"
        data: dict[str, str] = {
            "chat_id": self.chat_id,
            "caption": caption,
            "parse_mode": "HTML",
            "reply_markup": json.dumps(reply_markup),
        }
        if self.thread_id is not None:
            data["message_thread_id"] = str(self.thread_id)
        filename, payload, mime = photo
        response = await self._get_client().post(
            url,
            data=data,
            files={"photo": (filename, payload, mime)},
            timeout=self.timeout_seconds,
        )
        _check_telegram_response(response, self.bot_token)

    async def _send_message(
        self,
        *,
        text: str,
        reply_markup: dict[str, Any],
    ) -> None:
        url = f"{self.api_base}/bot{self.bot_token}/sendMessage"
        payload: dict[str, Any] = {
            "chat_id": self.chat_id,
            "text": text,
            "parse_mode": "HTML",
            "link_preview_options": {"is_disabled": True},
            "reply_markup": reply_markup,
        }
        if self.thread_id is not None:
            payload["message_thread_id"] = self.thread_id
        response = await self._get_client().post(
            url,
            json=payload,
            timeout=self.timeout_seconds,
        )
        _check_telegram_response(response, self.bot_token)

    async def send(
        self,
        alert_record: dict[str, Any],
        item: dict[str, Any],
    ) -> DeliveryResult:
        release_id = int(alert_record.get("release_id") or item.get("release_id") or 0)
        raw_alert_id = alert_record.get("id")
        alert_id = (
            int(raw_alert_id)
            if raw_alert_id is not None and str(raw_alert_id).isdigit()
            else None
        )
        is_test = str(alert_record.get("alert_type") or "") == "test"
        reply_markup = _build_reply_markup(
            release_id,
            self.app_public_url,
            alert_id=alert_id,
            is_test=is_test,
        )
        cover = await _resolve_cover_asset(
            self._get_client(),
            self.covers_dir,
            self.user_agent,
            release_id,
            item,
        )

        if cover is not None:
            caption = _format_alert_html(alert_record, item, max_chars=MAX_CAPTION_CHARS)
            try:
                await self._send_photo(photo=cover, caption=caption, reply_markup=reply_markup)
                return DeliveryResult(status="sent", used_photo=True, notified_at=utc_now_iso())
            except Exception as exc:
                logger.warning(
                    "Telegram sendPhoto failed for release %s, falling back to sendMessage: %s",
                    release_id,
                    redact_telegram_secret(str(exc), self.bot_token),
                )

        text = _format_alert_html(alert_record, item, max_chars=MAX_MESSAGE_CHARS)
        try:
            await self._send_message(text=text, reply_markup=reply_markup)
            return DeliveryResult(status="sent", used_photo=False, notified_at=utc_now_iso())
        except Exception as exc:
            redacted = redact_telegram_secret(str(exc), self.bot_token)
            return DeliveryResult(
                status="failed",
                used_photo=False,
                error=redacted,
                notified_at=utc_now_iso(),
            )


class DiscordNotifier:
    """Delivers wantlist alerts via Discord Webhook API with cover thumbnail and JSON fallback."""

    def __init__(
        self,
        *,
        webhook_url: str,
        thread_id: str | None = None,
        timeout_seconds: float = 10.0,
        app_public_url: str | None = None,
        covers_dir: Path | None = None,
        user_agent: str = "VinylManagement/1.0",
        http_client: httpx.AsyncClient | None = None,
    ) -> None:
        self.webhook_url = webhook_url
        self.thread_id = thread_id.strip() if thread_id else None
        self.timeout_seconds = timeout_seconds
        self.app_public_url = app_public_url.rstrip("/") if app_public_url else None
        self.covers_dir = covers_dir
        self.user_agent = user_agent
        self._client = http_client

    def _get_client(self) -> httpx.AsyncClient:
        if self._client is None:
            raise RuntimeError("DiscordNotifier requires an initialized httpx.AsyncClient")
        return self._client

    def _build_post_url(self) -> str:
        parts = urlsplit(self.webhook_url)
        params = [
            (k, v)
            for k, v in parse_qsl(parts.query, keep_blank_values=True)
            if k not in ("wait", "thread_id")
        ]
        params.append(("wait", "true"))
        if self.thread_id:
            params.append(("thread_id", self.thread_id))
        return urlunsplit(
            (parts.scheme, parts.netloc, parts.path, urlencode(params), parts.fragment)
        )

    async def send(
        self,
        alert_record: dict[str, Any],
        item: dict[str, Any],
    ) -> DeliveryResult:
        release_id = int(alert_record.get("release_id") or item.get("release_id") or 0)
        post_url = self._build_post_url()
        cover = await _resolve_cover_asset(
            self._get_client(),
            self.covers_dir,
            self.user_agent,
            release_id,
            item,
        )

        if cover is not None:
            filename, payload, mime = cover
            embed = _build_discord_embed(
                alert_record,
                item,
                app_public_url=self.app_public_url,
                thumbnail_filename=filename,
            )
            try:
                response = await self._get_client().post(
                    post_url,
                    data={"payload_json": json.dumps({"embeds": [embed]})},
                    files={"files[0]": (filename, payload, mime)},
                    timeout=self.timeout_seconds,
                )
                _check_discord_response(response, self.webhook_url)
                return DeliveryResult(status="sent", used_photo=True, notified_at=utc_now_iso())
            except Exception as exc:
                logger.warning(
                    "Discord multipart embed failed for release %s, falling back to JSON: %s",
                    release_id,
                    redact_discord_secret(str(exc), self.webhook_url),
                )

        embed_no_thumb = _build_discord_embed(
            alert_record,
            item,
            app_public_url=self.app_public_url,
            thumbnail_filename=None,
        )
        try:
            response = await self._get_client().post(
                post_url,
                json={"embeds": [embed_no_thumb]},
                timeout=self.timeout_seconds,
            )
            _check_discord_response(response, self.webhook_url)
            return DeliveryResult(status="sent", used_photo=False, notified_at=utc_now_iso())
        except Exception as exc:
            redacted = redact_discord_secret(str(exc), self.webhook_url)
            return DeliveryResult(
                status="failed",
                used_photo=False,
                error=redacted,
                notified_at=utc_now_iso(),
            )


class DiscordBotNotifier:
    """Delivers wantlist alerts via Discord Bot API with embeds, covers, and Dismiss buttons."""

    def __init__(
        self,
        *,
        bot_token: str,
        channel_id: str,
        thread_id: str | None = None,
        api_base: str = "https://discord.com/api/v10",
        timeout_seconds: float = 10.0,
        app_public_url: str | None = None,
        covers_dir: Path | None = None,
        user_agent: str = "VinylManagement/1.0",
        http_client: httpx.AsyncClient | None = None,
    ) -> None:
        self.bot_token = bot_token
        self.channel_id = channel_id.strip()
        self.thread_id = thread_id.strip() if thread_id else None
        self.api_base = api_base.rstrip("/")
        self.timeout_seconds = timeout_seconds
        self.app_public_url = app_public_url.rstrip("/") if app_public_url else None
        self.covers_dir = covers_dir
        self.user_agent = user_agent
        self._client = http_client

    def _get_client(self) -> httpx.AsyncClient:
        if self._client is None:
            raise RuntimeError("DiscordBotNotifier requires an initialized httpx.AsyncClient")
        return self._client

    def _build_post_url(self) -> str:
        target_id = self.thread_id or self.channel_id
        return f"{self.api_base}/channels/{target_id}/messages"

    async def send(
        self,
        alert_record: dict[str, Any],
        item: dict[str, Any],
    ) -> DeliveryResult:
        release_id = int(alert_record.get("release_id") or item.get("release_id") or 0)
        raw_alert_id = alert_record.get("id")
        alert_id = (
            int(raw_alert_id)
            if raw_alert_id is not None and str(raw_alert_id).isdigit()
            else None
        )
        is_test = str(alert_record.get("alert_type") or "") == "test"
        components = _build_discord_components(
            release_id,
            self.app_public_url,
            alert_id=alert_id,
            is_test=is_test,
        )
        post_url = self._build_post_url()
        headers = {"Authorization": f"Bot {self.bot_token}"}
        cover = await _resolve_cover_asset(
            self._get_client(),
            self.covers_dir,
            self.user_agent,
            release_id,
            item,
        )

        if cover is not None:
            filename, payload, mime = cover
            embed = _build_discord_embed(
                alert_record,
                item,
                app_public_url=self.app_public_url,
                thumbnail_filename=filename,
            )
            try:
                response = await self._get_client().post(
                    post_url,
                    headers=headers,
                    data={
                        "payload_json": json.dumps(
                            {"embeds": [embed], "components": components}
                        )
                    },
                    files={"files[0]": (filename, payload, mime)},
                    timeout=self.timeout_seconds,
                )
                _check_discord_bot_response(response, self.bot_token)
                return DeliveryResult(status="sent", used_photo=True, notified_at=utc_now_iso())
            except Exception as exc:
                logger.warning(
                    "Discord bot multipart embed failed for release %s, falling back to JSON: %s",
                    release_id,
                    redact_discord_bot_token(str(exc), self.bot_token),
                )

        embed_no_thumb = _build_discord_embed(
            alert_record,
            item,
            app_public_url=self.app_public_url,
            thumbnail_filename=None,
        )
        try:
            response = await self._get_client().post(
                post_url,
                headers=headers,
                json={"embeds": [embed_no_thumb], "components": components},
                timeout=self.timeout_seconds,
            )
            _check_discord_bot_response(response, self.bot_token)
            return DeliveryResult(status="sent", used_photo=False, notified_at=utc_now_iso())
        except Exception as exc:
            redacted = redact_discord_bot_token(str(exc), self.bot_token)
            return DeliveryResult(
                status="failed",
                used_photo=False,
                error=redacted,
                notified_at=utc_now_iso(),
            )


class TelegramCallbackPoller:
    """Long-polls Telegram getUpdates for 1-tap Dismiss button callbacks."""

    def __init__(
        self,
        *,
        store: VinylStore,
        resolve_config: Callable[
            [],
            tuple[
                str | None,
                bool,
                str | None,
                Literal["env", "settings", "none"],
                int | None,
                Literal["env", "settings", "none"],
            ],
        ],
        is_read_only: Callable[[], bool],
        api_base: str = "https://api.telegram.org",
        app_public_url: str | None = None,
        poll_timeout: int = 25,
        http_client: httpx.AsyncClient | None = None,
    ) -> None:
        self._store = store
        self._resolve_config = resolve_config
        self._is_read_only = is_read_only
        self._api_base = api_base.rstrip("/")
        self._app_public_url = app_public_url.rstrip("/") if app_public_url else None
        self._poll_timeout = poll_timeout
        self._injected_client = http_client
        self._owned_client: httpx.AsyncClient | None = None
        self._task: asyncio.Task[None] | None = None
        self._offset = 0
        self._active = False

    @property
    def poller_active(self) -> bool:
        return self._active

    def _get_client(self) -> httpx.AsyncClient:
        if self._injected_client is not None:
            return self._injected_client
        if self._owned_client is None:
            self._owned_client = httpx.AsyncClient(timeout=35.0)
        return self._owned_client

    async def _answer_callback(
        self,
        client: httpx.AsyncClient,
        *,
        bot_token: str,
        callback_query_id: str,
        text: str,
    ) -> None:
        if not callback_query_id:
            return
        try:
            resp = await client.post(
                f"{self._api_base}/bot{bot_token}/answerCallbackQuery",
                json={"callback_query_id": callback_query_id, "text": text},
                timeout=10.0,
            )
            _check_telegram_response(resp, bot_token)
        except Exception as exc:
            logger.warning(
                "Telegram answerCallbackQuery failed: %s",
                redact_telegram_secret(str(exc), bot_token),
            )

    async def _edit_reply_markup(
        self,
        client: httpx.AsyncClient,
        *,
        bot_token: str,
        chat_id: str,
        message_id: Any,
        reply_markup: dict[str, Any],
    ) -> None:
        try:
            resp = await client.post(
                f"{self._api_base}/bot{bot_token}/editMessageReplyMarkup",
                json={
                    "chat_id": chat_id,
                    "message_id": message_id,
                    "reply_markup": reply_markup,
                },
                timeout=10.0,
            )
            _check_telegram_response(resp, bot_token)
        except Exception as exc:
            logger.warning(
                "Telegram editMessageReplyMarkup failed: %s",
                redact_telegram_secret(str(exc), bot_token),
            )

    async def handle_callback_query(
        self,
        client: httpx.AsyncClient,
        *,
        bot_token: str,
        configured_chat_id: str,
        callback_query: dict[str, Any],
    ) -> None:
        cq_id = str(callback_query.get("id") or "")
        data = str(callback_query.get("data") or "")
        message = callback_query.get("message") or {}
        chat = message.get("chat") or {}
        chat_id = str(chat.get("id") or "").strip()
        message_id = message.get("message_id")

        if not chat_id or chat_id != str(configured_chat_id).strip():
            await self._answer_callback(
                client,
                bot_token=bot_token,
                callback_query_id=cq_id,
                text="Unauthorized chat",
            )
            return

        if data != "ack_done" and not data.startswith("ack_alert:"):
            return

        if data == "ack_done":
            await self._answer_callback(
                client,
                bot_token=bot_token,
                callback_query_id=cq_id,
                text="Already dismissed",
            )
            return

        if self._is_read_only():
            await self._answer_callback(
                client,
                bot_token=bot_token,
                callback_query_id=cq_id,
                text="Dashboard is in read-only mode",
            )
            return

        target = data.split(":", 1)[1].strip()
        release_id: int | None = None
        should_edit = False
        if target == "test":
            answer_text = "Test alert dismissed"
            should_edit = True
        else:
            existing = self._store.get_wantlist_alert(int(target)) if target.isdigit() else None
            if existing is not None:
                release_id = int(existing.get("release_id") or 0) or None
            outcome = _dismiss_alert_by_id(self._store, target)
            if outcome == "dismissed":
                answer_text = "Dismissed in dashboard"
                should_edit = True
            elif outcome == "already_dismissed":
                answer_text = "Already dismissed"
                should_edit = True
            else:
                answer_text = "Not found"
                should_edit = False

        await self._answer_callback(
            client,
            bot_token=bot_token,
            callback_query_id=cq_id,
            text=answer_text,
        )
        if should_edit and message_id is not None:
            updated_markup = _mark_telegram_markup_dismissed(
                message.get("reply_markup"),
                release_id=release_id,
                app_public_url=self._app_public_url,
            )
            await self._edit_reply_markup(
                client,
                bot_token=bot_token,
                chat_id=configured_chat_id,
                message_id=message_id,
                reply_markup=updated_markup,
            )

    async def poll_once(
        self,
        client: httpx.AsyncClient | None = None,
    ) -> Literal["ok", "paused", "conflict", "error"]:
        bot_token, enabled, chat_id, _, _, _ = self._resolve_config()
        if not bot_token or not chat_id or not enabled:
            self._active = False
            return "paused"
        active_client = client or self._get_client()
        self._active = True
        try:
            response = await active_client.post(
                f"{self._api_base}/bot{bot_token}/getUpdates",
                json={
                    "offset": self._offset,
                    "timeout": self._poll_timeout,
                    "allowed_updates": ["callback_query"],
                },
                timeout=float(self._poll_timeout) + 10.0,
            )
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            self._active = False
            logger.warning(
                "Telegram getUpdates failed: %s",
                redact_telegram_secret(str(exc), bot_token),
            )
            return "error"

        if response.status_code == 409:
            self._active = False
            logger.warning("Telegram getUpdates conflict (409); backing off")
            return "conflict"
        if response.status_code < 200 or response.status_code >= 300:
            self._active = False
            logger.warning(
                "Telegram getUpdates returned %s",
                _extract_telegram_error(response, bot_token),
            )
            return "error"
        try:
            payload = response.json()
        except ValueError:
            self._active = False
            logger.warning("Telegram getUpdates returned invalid JSON")
            return "error"
        if not isinstance(payload, dict) or not payload.get("ok"):
            self._active = False
            desc = payload.get("description") if isinstance(payload, dict) else "ok=false"
            logger.warning(
                "Telegram getUpdates error: %s",
                redact_telegram_secret(str(desc), bot_token),
            )
            return "error"

        for update in payload.get("result") or []:
            if not isinstance(update, dict):
                continue
            update_id = update.get("update_id")
            if isinstance(update_id, int) and update_id + 1 > self._offset:
                self._offset = update_id + 1
            cq = update.get("callback_query")
            if isinstance(cq, dict):
                await self.handle_callback_query(
                    active_client,
                    bot_token=bot_token,
                    configured_chat_id=chat_id,
                    callback_query=cq,
                )
        return "ok"

    async def _run_loop(self) -> None:
        backoff = 0.0
        while True:
            try:
                status = await self.poll_once()
                if status == "ok":
                    backoff = 0.0
                    continue
                if status == "paused":
                    backoff = 0.0
                    await asyncio.sleep(5.0)
                    continue
                if status == "conflict":
                    backoff = 15.0 if backoff <= 0 else min(30.0, backoff * 1.5)
                else:
                    backoff = 2.0 if backoff <= 0 else min(30.0, backoff * 2.0)
                await asyncio.sleep(backoff)
            except asyncio.CancelledError:
                break
            except Exception:
                self._active = False
                logger.exception("Telegram callback poller loop error")
                await asyncio.sleep(5.0)
        self._active = False

    def start(self) -> None:
        if self._task is None or self._task.done():
            self._task = asyncio.create_task(self._run_loop())

    async def stop(self) -> None:
        self._active = False
        if self._task is not None and not self._task.done():
            self._task.cancel()
            try:
                await self._task
            except asyncio.CancelledError:
                pass
        self._task = None
        if self._owned_client is not None:
            await self._owned_client.aclose()
            self._owned_client = None


class DiscordGatewayListener:
    """Maintains an outbound Discord Gateway v10 WebSocket for 1-tap Dismiss buttons."""

    def __init__(
        self,
        *,
        store: VinylStore,
        resolve_config: Callable[
            [],
            tuple[
                str | None,
                str | None,
                bool,
                str | None,
                Literal["env", "settings", "none"],
                str | None,
                Literal["env", "settings", "none"],
                Literal["bot", "webhook", "none"],
            ],
        ],
        is_read_only: Callable[[], bool],
        api_base: str = "https://discord.com/api/v10",
        gateway_url: str | None = None,
        timeout_seconds: float = 10.0,
        http_client: httpx.AsyncClient | None = None,
    ) -> None:
        self._store = store
        self._resolve_config = resolve_config
        self._is_read_only = is_read_only
        self._api_base = api_base.rstrip("/")
        self._gateway_url = gateway_url
        self._timeout_seconds = timeout_seconds
        self._injected_client = http_client
        self._owned_client: httpx.AsyncClient | None = None
        self._task: asyncio.Task[None] | None = None
        self._seq: int | None = None
        self.gateway_connected = False

    def _get_client(self) -> httpx.AsyncClient:
        if self._injected_client is not None:
            return self._injected_client
        if self._owned_client is None:
            self._owned_client = httpx.AsyncClient(timeout=self._timeout_seconds)
        return self._owned_client

    async def _resolve_gateway_url(self, client: httpx.AsyncClient, bot_token: str) -> str:
        if self._gateway_url:
            return self._gateway_url
        try:
            resp = await client.get(
                f"{self._api_base}/gateway/bot",
                headers={"Authorization": f"Bot {bot_token}"},
                timeout=self._timeout_seconds,
            )
            if 200 <= resp.status_code < 300:
                payload = resp.json()
                raw_url = payload.get("url") if isinstance(payload, dict) else None
                if isinstance(raw_url, str) and raw_url.startswith(("wss://", "ws://")):
                    if "v=" in raw_url:
                        return raw_url
                    sep = "&" if "?" in raw_url else "?"
                    return f"{raw_url.rstrip('/')}{sep}v=10&encoding=json"
        except Exception as exc:
            logger.warning(
                "Discord gateway discovery failed, using default URL: %s",
                redact_discord_bot_token(str(exc), bot_token),
            )
        return _DEFAULT_DISCORD_GATEWAY_URL

    async def _send_interaction_callback(
        self,
        client: httpx.AsyncClient,
        *,
        bot_token: str,
        interaction_id: str,
        interaction_token: str,
        payload: dict[str, Any],
    ) -> None:
        try:
            resp = await client.post(
                f"{self._api_base}/interactions/{interaction_id}/{interaction_token}/callback",
                headers={"Authorization": f"Bot {bot_token}"},
                json=payload,
                timeout=self._timeout_seconds,
            )
            if resp.status_code < 200 or resp.status_code >= 300:
                logger.warning(
                    "Discord interaction callback returned %s",
                    _extract_discord_bot_error(resp, bot_token),
                )
        except Exception as exc:
            logger.warning(
                "Discord interaction callback failed: %s",
                redact_discord_bot_token(str(exc), bot_token),
            )

    async def handle_interaction(
        self,
        client: httpx.AsyncClient,
        *,
        bot_token: str,
        effective_channel_id: str | None,
        effective_thread_id: str | None,
        interaction: dict[str, Any],
    ) -> None:
        if int(interaction.get("type") or 0) != 3:
            return
        data = interaction.get("data") or {}
        if not isinstance(data, dict):
            return
        custom_id = str(data.get("custom_id") or "")
        if custom_id != "ack_done" and not custom_id.startswith("ack_alert:"):
            return

        interaction_id = str(interaction.get("id") or "").strip()
        interaction_token = str(interaction.get("token") or "").strip()
        if not interaction_id or not interaction_token:
            return

        allowed_ids = {
            str(x).strip()
            for x in (effective_channel_id, effective_thread_id)
            if x and str(x).strip()
        }
        inter_channel_id = str(interaction.get("channel_id") or "").strip()
        channel_obj = interaction.get("channel") or {}
        parent_id = (
            str(channel_obj.get("parent_id") or "").strip()
            if isinstance(channel_obj, dict)
            else ""
        )
        authorized = bool(allowed_ids) and (
            inter_channel_id in allowed_ids or (parent_id != "" and parent_id in allowed_ids)
        )
        if not authorized:
            await self._send_interaction_callback(
                client,
                bot_token=bot_token,
                interaction_id=interaction_id,
                interaction_token=interaction_token,
                payload={"type": 4, "data": {"content": "Unauthorized channel", "flags": 64}},
            )
            return

        if custom_id == "ack_done":
            await self._send_interaction_callback(
                client,
                bot_token=bot_token,
                interaction_id=interaction_id,
                interaction_token=interaction_token,
                payload={"type": 4, "data": {"content": "Already dismissed", "flags": 64}},
            )
            return

        if self._is_read_only():
            await self._send_interaction_callback(
                client,
                bot_token=bot_token,
                interaction_id=interaction_id,
                interaction_token=interaction_token,
                payload={
                    "type": 4,
                    "data": {"content": "Dashboard is in read-only mode", "flags": 64},
                },
            )
            return

        target = custom_id.split(":", 1)[1].strip()
        if target != "test":
            outcome = _dismiss_alert_by_id(self._store, target)
            if outcome == "not_found":
                await self._send_interaction_callback(
                    client,
                    bot_token=bot_token,
                    interaction_id=interaction_id,
                    interaction_token=interaction_token,
                    payload={"type": 4, "data": {"content": "Alert not found", "flags": 64}},
                )
                return

        message = interaction.get("message") or {}
        existing_components = message.get("components") if isinstance(message, dict) else None
        updated_components = _mark_discord_components_dismissed(existing_components)
        await self._send_interaction_callback(
            client,
            bot_token=bot_token,
            interaction_id=interaction_id,
            interaction_token=interaction_token,
            payload={"type": 7, "data": {"components": updated_components}},
        )

    async def run_session(
        self,
        ws: Any,
        client: httpx.AsyncClient,
        *,
        bot_token: str,
    ) -> None:
        heartbeat_task: asyncio.Task[None] | None = None
        awaiting_ack = False

        async def _heartbeat(interval_s: float) -> None:
            nonlocal awaiting_ack
            while True:
                await asyncio.sleep(interval_s)
                if awaiting_ack:
                    logger.warning("Discord gateway heartbeat ACK missed; reconnecting")
                    await ws.close()
                    return
                awaiting_ack = True
                await ws.send(json.dumps({"op": 1, "d": self._seq}))

        try:
            async for raw_msg in ws:
                try:
                    packet = json.loads(raw_msg)
                except ValueError:
                    continue
                if not isinstance(packet, dict):
                    continue
                op = packet.get("op")
                seq = packet.get("s")
                if seq is not None:
                    self._seq = seq
                t = packet.get("t")
                d = packet.get("d")

                if op == 10 and isinstance(d, dict):
                    interval_ms = float(d.get("heartbeat_interval") or 41250)
                    interval_s = max(0.05, interval_ms / 1000.0)
                    if heartbeat_task is not None and not heartbeat_task.done():
                        heartbeat_task.cancel()
                    awaiting_ack = False
                    heartbeat_task = asyncio.create_task(_heartbeat(interval_s))
                    await ws.send(
                        json.dumps(
                            {
                                "op": 2,
                                "d": {
                                    "token": bot_token,
                                    "intents": 0,
                                    "properties": {
                                        "os": "linux",
                                        "browser": "vinyl-management",
                                        "device": "vinyl-management",
                                    },
                                },
                            }
                        )
                    )
                elif op == 1:
                    await ws.send(json.dumps({"op": 1, "d": self._seq}))
                elif op == 11:
                    awaiting_ack = False
                elif op == 7:
                    logger.info("Discord gateway requested reconnect (op 7)")
                    return
                elif op == 9:
                    logger.warning("Discord gateway invalid session (op 9); reconnecting")
                    self._seq = None
                    if not d:
                        await asyncio.sleep(1.0)
                    return
                elif op == 0 and t == "READY":
                    self.gateway_connected = True
                elif op == 0 and t == "INTERACTION_CREATE" and isinstance(d, dict):
                    _, cur_bot_token, _, cur_channel_id, _, cur_thread_id, _, _ = (
                        self._resolve_config()
                    )
                    await self.handle_interaction(
                        client,
                        bot_token=cur_bot_token or bot_token,
                        effective_channel_id=cur_channel_id,
                        effective_thread_id=cur_thread_id,
                        interaction=d,
                    )
        finally:
            self.gateway_connected = False
            if heartbeat_task is not None and not heartbeat_task.done():
                heartbeat_task.cancel()
                try:
                    await heartbeat_task
                except asyncio.CancelledError:
                    pass

    async def _run_loop(self) -> None:
        backoff = 0.0
        while True:
            bot_token: str | None = None
            try:
                _, bot_token, enabled, _, _, _, _, _ = self._resolve_config()
                if not bot_token or not enabled:
                    self.gateway_connected = False
                    backoff = 0.0
                    await asyncio.sleep(5.0)
                    continue
                client = self._get_client()
                url = await self._resolve_gateway_url(client, bot_token)
                async with websockets.connect(url) as ws:
                    await self.run_session(ws, client, bot_token=bot_token)
                backoff = 1.0
            except asyncio.CancelledError:
                break
            except Exception as exc:
                self.gateway_connected = False
                backoff = 2.0 if backoff <= 0 else min(30.0, backoff * 2.0)
                logger.warning(
                    "Discord gateway connection error: %s",
                    redact_discord_bot_token(str(exc), bot_token),
                )
            await asyncio.sleep(backoff)
        self.gateway_connected = False

    def start(self) -> None:
        if self._task is None or self._task.done():
            self._task = asyncio.create_task(self._run_loop())

    async def stop(self) -> None:
        self.gateway_connected = False
        if self._task is not None and not self._task.done():
            self._task.cancel()
            try:
                await self._task
            except asyncio.CancelledError:
                pass
        self._task = None
        if self._owned_client is not None:
            await self._owned_client.aclose()
            self._owned_client = None


class NotifierService:
    """Coordinates configured notification providers for wantlist alerts."""

    def __init__(
        self,
        store: VinylStore,
        settings: Settings,
        *,
        covers_dir: Path | None = None,
        http_client: httpx.AsyncClient | None = None,
    ) -> None:
        self.store = store
        self.settings = settings
        self.covers_dir = covers_dir or (settings.data_dir / "covers")
        self._injected_client = http_client
        self._owned_client: httpx.AsyncClient | None = None
        self._telegram_poller = TelegramCallbackPoller(
            store=store,
            resolve_config=self._resolve_telegram_config,
            is_read_only=lambda: bool(self.settings.read_only),
            api_base=settings.telegram_api_base,
            app_public_url=settings.app_public_url,
            http_client=http_client,
        )
        self._discord_gateway = DiscordGatewayListener(
            store=store,
            resolve_config=self._resolve_discord_config,
            is_read_only=lambda: bool(self.settings.read_only),
            api_base=settings.discord_api_base,
            gateway_url=settings.discord_gateway_url,
            timeout_seconds=settings.discord_timeout_seconds,
            http_client=http_client,
        )

    @property
    def bot_token(self) -> str | None:
        return self.settings.telegram_bot_token

    @property
    def webhook_url(self) -> str | None:
        return self.settings.discord_webhook_url

    @property
    def discord_bot_token(self) -> str | None:
        return self.settings.discord_bot_token

    def _get_client(self) -> httpx.AsyncClient:
        if self._injected_client is not None:
            return self._injected_client
        if self._owned_client is None:
            self._owned_client = httpx.AsyncClient(timeout=self.settings.telegram_timeout_seconds)
        return self._owned_client

    def start(self) -> None:
        self._telegram_poller.start()
        self._discord_gateway.start()

    async def stop(self) -> None:
        await self._telegram_poller.stop()
        await self._discord_gateway.stop()
        if self._owned_client is not None:
            await self._owned_client.aclose()
            self._owned_client = None

    def _resolve_telegram_config(
        self,
    ) -> tuple[
        str | None,
        bool,
        str | None,
        Literal["env", "settings", "none"],
        int | None,
        Literal["env", "settings", "none"],
    ]:
        app_settings = self.store.get_settings()
        bot_token = self.settings.telegram_bot_token
        enabled = bool(app_settings.get("telegram_enabled", True))

        settings_chat_id = str(app_settings.get("telegram_chat_id") or "").strip()
        if settings_chat_id:
            chat_id: str | None = settings_chat_id
            chat_source: Literal["env", "settings", "none"] = "settings"
        elif self.settings.telegram_chat_id:
            chat_id = self.settings.telegram_chat_id
            chat_source = "env"
        else:
            chat_id = None
            chat_source = "none"

        settings_thread_id = app_settings.get("telegram_thread_id")
        if settings_thread_id is not None:
            thread_id: int | None = int(settings_thread_id)
            thread_source: Literal["env", "settings", "none"] = "settings"
        elif self.settings.telegram_thread_id is not None:
            thread_id = int(self.settings.telegram_thread_id)
            thread_source = "env"
        else:
            thread_id = None
            thread_source = "none"

        return bot_token, enabled, chat_id, chat_source, thread_id, thread_source

    def _resolve_discord_config(
        self,
    ) -> tuple[
        str | None,
        str | None,
        bool,
        str | None,
        Literal["env", "settings", "none"],
        str | None,
        Literal["env", "settings", "none"],
        Literal["bot", "webhook", "none"],
    ]:
        app_settings = self.store.get_settings()
        webhook_url = self.settings.discord_webhook_url
        bot_token = self.settings.discord_bot_token
        enabled = bool(app_settings.get("discord_enabled", True))

        settings_channel_id = str(app_settings.get("discord_channel_id") or "").strip()
        if settings_channel_id:
            channel_id: str | None = settings_channel_id
            channel_source: Literal["env", "settings", "none"] = "settings"
        elif self.settings.discord_channel_id:
            channel_id = self.settings.discord_channel_id
            channel_source = "env"
        else:
            channel_id = None
            channel_source = "none"

        settings_thread_id = str(app_settings.get("discord_thread_id") or "").strip()
        if settings_thread_id:
            thread_id: str | None = settings_thread_id
            thread_source: Literal["env", "settings", "none"] = "settings"
        elif self.settings.discord_thread_id:
            thread_id = self.settings.discord_thread_id
            thread_source = "env"
        else:
            thread_id = None
            thread_source = "none"

        if bot_token and (thread_id or channel_id):
            delivery_mode: Literal["bot", "webhook", "none"] = "bot"
        elif webhook_url:
            delivery_mode = "webhook"
        else:
            delivery_mode = "none"

        return (
            webhook_url,
            bot_token,
            enabled,
            channel_id,
            channel_source,
            thread_id,
            thread_source,
            delivery_mode,
        )

    def get_discord_status(self) -> DiscordNotificationStatus:
        (
            webhook_url,
            bot_token,
            enabled,
            channel_id,
            channel_source,
            thread_id,
            thread_source,
            delivery_mode,
        ) = self._resolve_discord_config()
        last = self.store.get_last_wantlist_alert_delivery("discord")
        last_error = (
            redact_notification_secrets(
                str(last["notify_error"]),
                webhook_url=webhook_url,
                discord_bot_token=bot_token,
            )
            if last and last.get("notify_error")
            else None
        )
        webhook_configured = bool(webhook_url)
        bot_configured = bool(bot_token)
        channel_configured = bool(thread_id or channel_id)
        gateway_connected = bool(self._discord_gateway.gateway_connected)
        return DiscordNotificationStatus(
            webhook_configured=webhook_configured,
            ready=delivery_mode != "none" and enabled,
            enabled=enabled,
            webhook_id_masked=_mask_discord_webhook(webhook_url),
            thread_id_source=thread_source,
            effective_thread_id=thread_id,
            bot_configured=bot_configured,
            channel_configured=channel_configured,
            channel_id_source=channel_source,
            effective_channel_id=channel_id,
            delivery_mode=delivery_mode,
            interactive_dismiss_ready=delivery_mode == "bot" and enabled and gateway_connected,
            gateway_connected=gateway_connected,
            last_sent_at=(last.get("notified_at") or last.get("created_at")) if last else None,
            last_status=last.get("notify_status") if last else None,
            last_error=last_error,
        )

    def get_telegram_status(self) -> TelegramNotificationStatus:
        (
            bot_token,
            enabled,
            chat_id,
            chat_source,
            thread_id,
            thread_source,
        ) = self._resolve_telegram_config()
        last = self.store.get_last_wantlist_alert_delivery("telegram")
        last_error = (
            redact_telegram_secret(str(last["notify_error"]), bot_token)
            if last and last.get("notify_error")
            else None
        )
        bot_configured = bool(bot_token)
        chat_configured = bool(chat_id)
        poller_active = bool(self._telegram_poller.poller_active)
        return TelegramNotificationStatus(
            bot_configured=bot_configured,
            chat_configured=chat_configured,
            ready=bot_configured and chat_configured and enabled,
            enabled=enabled,
            chat_id_source=chat_source,
            chat_id_masked=_mask_chat_id(chat_id),
            thread_id_source=thread_source,
            effective_thread_id=thread_id,
            interactive_dismiss_ready=(
                bot_configured and chat_configured and enabled and poller_active
            ),
            poller_active=poller_active,
            last_sent_at=(last.get("notified_at") or last.get("created_at")) if last else None,
            last_status=last.get("notify_status") if last else None,
            last_error=last_error,
            discord=self.get_discord_status(),
        )

    def _build_telegram_provider(
        self,
        *,
        bot_token: str,
        chat_id: str,
        thread_id: int | None,
    ) -> TelegramNotifier:
        return TelegramNotifier(
            bot_token=bot_token,
            chat_id=chat_id,
            thread_id=thread_id,
            api_base=self.settings.telegram_api_base,
            timeout_seconds=self.settings.telegram_timeout_seconds,
            app_public_url=self.settings.app_public_url,
            covers_dir=self.covers_dir,
            user_agent=self.settings.discogs_user_agent,
            http_client=self._get_client(),
        )

    def _build_discord_provider(
        self,
        *,
        webhook_url: str,
        thread_id: str | None,
    ) -> DiscordNotifier:
        return DiscordNotifier(
            webhook_url=webhook_url,
            thread_id=thread_id,
            timeout_seconds=self.settings.discord_timeout_seconds,
            app_public_url=self.settings.app_public_url,
            covers_dir=self.covers_dir,
            user_agent=self.settings.discogs_user_agent,
            http_client=self._get_client(),
        )

    def _build_discord_bot_provider(
        self,
        *,
        bot_token: str,
        channel_id: str,
        thread_id: str | None,
    ) -> DiscordBotNotifier:
        return DiscordBotNotifier(
            bot_token=bot_token,
            channel_id=channel_id,
            thread_id=thread_id,
            api_base=self.settings.discord_api_base,
            timeout_seconds=self.settings.discord_timeout_seconds,
            app_public_url=self.settings.app_public_url,
            covers_dir=self.covers_dir,
            user_agent=self.settings.discogs_user_agent,
            http_client=self._get_client(),
        )

    async def notify_wantlist_alert(
        self,
        alert_record: dict[str, Any],
        item: dict[str, Any],
    ) -> DeliveryResult:
        bot_token, tg_enabled, chat_id, _, tg_thread_id, _ = self._resolve_telegram_config()
        (
            webhook_url,
            dc_bot_token,
            dc_enabled,
            dc_channel_id,
            _,
            dc_thread_id,
            _,
            dc_mode,
        ) = self._resolve_discord_config()

        tg_configured = bool(bot_token and chat_id)
        dc_configured = dc_mode != "none"
        if not tg_configured and not dc_configured:
            return DeliveryResult(
                status="unconfigured",
                notified_at=None,
                error=None,
                provider_results={},
            )

        tg_ready = tg_configured and tg_enabled
        dc_ready = dc_configured and dc_enabled
        if not tg_ready and not dc_ready:
            return DeliveryResult(
                status="disabled",
                notified_at=None,
                error=None,
                provider_results={},
            )

        provider_results: dict[str, dict[str, Any]] = {}

        if tg_ready and bot_token and chat_id:
            try:
                tg_provider = self._build_telegram_provider(
                    bot_token=bot_token,
                    chat_id=chat_id,
                    thread_id=tg_thread_id,
                )
                tg_res = await tg_provider.send(alert_record, item)
                tg_err = (
                    redact_telegram_secret(tg_res.error, bot_token) if tg_res.error else None
                )
                provider_results["telegram"] = {
                    "status": tg_res.status,
                    "notified_at": tg_res.notified_at,
                    "error": tg_err,
                    "used_photo": tg_res.used_photo,
                }
            except Exception as exc:
                safe_err = redact_telegram_secret(str(exc), bot_token)
                logger.warning("Telegram dispatch raised unexpectedly: %s", safe_err)
                provider_results["telegram"] = {
                    "status": "failed",
                    "notified_at": utc_now_iso(),
                    "error": safe_err,
                    "used_photo": False,
                }

        if dc_ready:
            try:
                if dc_mode == "bot" and dc_bot_token:
                    dc_provider: NotificationProvider = self._build_discord_bot_provider(
                        bot_token=dc_bot_token,
                        channel_id=dc_channel_id or "",
                        thread_id=dc_thread_id,
                    )
                elif webhook_url:
                    dc_provider = self._build_discord_provider(
                        webhook_url=webhook_url,
                        thread_id=dc_thread_id,
                    )
                else:
                    raise NotifierConfigError("Discord notification target is not configured")
                dc_res = await dc_provider.send(alert_record, item)
                dc_err = (
                    redact_notification_secrets(
                        dc_res.error,
                        webhook_url=webhook_url,
                        discord_bot_token=dc_bot_token,
                    )
                    if dc_res.error
                    else None
                )
                provider_results["discord"] = {
                    "status": dc_res.status,
                    "notified_at": dc_res.notified_at,
                    "error": dc_err,
                    "used_photo": dc_res.used_photo,
                }
            except Exception as exc:
                safe_err = redact_notification_secrets(
                    str(exc),
                    webhook_url=webhook_url,
                    discord_bot_token=dc_bot_token,
                )
                logger.warning("Discord dispatch raised unexpectedly: %s", safe_err)
                provider_results["discord"] = {
                    "status": "failed",
                    "notified_at": utc_now_iso(),
                    "error": safe_err,
                    "used_photo": False,
                }

        sent_names = [name for name, res in provider_results.items() if res["status"] == "sent"]
        failed_entries = [
            (name, res.get("error"))
            for name, res in provider_results.items()
            if res["status"] != "sent"
        ]
        used_photo = any(bool(res.get("used_photo")) for res in provider_results.values())
        notified_at = next(
            (res["notified_at"] for res in provider_results.values() if res.get("notified_at")),
            utc_now_iso(),
        )

        if sent_names and not failed_entries:
            agg_status: Literal["sent", "partial", "failed"] = "sent"
            agg_error: str | None = None
        else:
            agg_status = "partial" if sent_names else "failed"
            if len(failed_entries) == 1:
                agg_error = failed_entries[0][1]
            else:
                agg_error = "; ".join(
                    f"{name}: {err or 'Delivery failed'}" for name, err in failed_entries
                )

        return DeliveryResult(
            status=agg_status,
            used_photo=used_photo,
            error=agg_error,
            notified_at=notified_at,
            provider_results=provider_results,
        )

    def _has_any_cover(self, item: dict[str, Any]) -> bool:
        release_id = int(item.get("release_id") or 0)
        if release_id > 0:
            for ext, _ in _LOCAL_COVER_EXTS:
                candidate = self.covers_dir / f"rel_{release_id}.{ext}"
                if candidate.is_file():
                    return True
        return bool(
            str(item.get("cover_image") or "").strip() or str(item.get("thumb") or "").strip()
        )

    def _pick_test_item(self) -> dict[str, Any]:
        items = self.store.list_wantlist()
        if items:
            high_with_cover = [
                i for i in items if (i.get("priority") or "") == "high" and self._has_any_cover(i)
            ]
            if high_with_cover:
                return high_with_cover[0]
            any_with_cover = [i for i in items if self._has_any_cover(i)]
            if any_with_cover:
                return any_with_cover[0]
            return items[0]
        return {
            "release_id": 1,
            "title": "Sample Pressing",
            "artists": ["Vinyl Archive"],
            "year": 2026,
            "priority": "high",
            "lowest_price": 42.0,
            "target_price_usd": 45.0,
            "num_for_sale": 3,
            "cover_image": None,
            "thumb": None,
        }

    @staticmethod
    def _build_test_alert_record(item: dict[str, Any]) -> dict[str, Any]:
        return {
            "release_id": int(item.get("release_id") or 1),
            "title": str(item.get("title") or "Sample Pressing"),
            "alert_type": "test",
            "old_price": None,
            "new_price": item.get("lowest_price") if item.get("lowest_price") is not None else 42.0,
            "target_price": item.get("target_price_usd"),
            "num_for_sale": item.get("num_for_sale") if item.get("num_for_sale") is not None else 3,
        }

    async def send_test_alert(self) -> TelegramTestResponse:
        bot_token, _, chat_id, _, thread_id, _ = self._resolve_telegram_config()
        if not bot_token:
            raise NotifierConfigError(
                "Telegram bot token is not configured "
                "(set TELEGRAM_BOT_TOKEN or TELEGRAM_ENV_FILE)."
            )
        if not chat_id:
            raise NotifierConfigError(
                "Telegram chat ID is not configured (set it below or via TELEGRAM_CHAT_ID)."
            )

        item = self._pick_test_item()
        alert_record = self._build_test_alert_record(item)
        provider = self._build_telegram_provider(
            bot_token=bot_token,
            chat_id=chat_id,
            thread_id=thread_id,
        )
        result = await provider.send(alert_record, item)
        if result.status != "sent":
            raise NotifierDeliveryError(result.error or "Failed to deliver test Telegram alert")
        detail = (
            "Test alert sent with cover art photo."
            if result.used_photo
            else "Test alert sent as text message."
        )
        return TelegramTestResponse(
            ok=True,
            used_photo=result.used_photo,
            detail=detail,
            sent_at=result.notified_at,
        )

    async def send_discord_test_alert(self) -> TelegramTestResponse:
        (
            webhook_url,
            bot_token,
            _,
            channel_id,
            _,
            thread_id,
            _,
            delivery_mode,
        ) = self._resolve_discord_config()
        if delivery_mode == "none":
            if bot_token:
                raise NotifierConfigError(
                    "Discord channel ID is not configured "
                    "(set it below or via DISCORD_CHANNEL_ID)."
                )
            raise NotifierConfigError(
                "Discord is not configured "
                "(set DISCORD_BOT_TOKEN + DISCORD_CHANNEL_ID, or DISCORD_WEBHOOK_URL)."
            )

        item = self._pick_test_item()
        alert_record = self._build_test_alert_record(item)
        if delivery_mode == "bot" and bot_token:
            provider: NotificationProvider = self._build_discord_bot_provider(
                bot_token=bot_token,
                channel_id=channel_id or "",
                thread_id=thread_id,
            )
        elif webhook_url:
            provider = self._build_discord_provider(
                webhook_url=webhook_url,
                thread_id=thread_id,
            )
        else:
            raise NotifierConfigError("Discord notification target is not configured.")
        result = await provider.send(alert_record, item)
        if result.status != "sent":
            raise NotifierDeliveryError(result.error or "Failed to deliver test Discord embed")
        detail = (
            "Test embed sent with cover thumbnail."
            if result.used_photo
            else "Test embed sent without cover thumbnail."
        )
        return TelegramTestResponse(
            ok=True,
            used_photo=result.used_photo,
            detail=detail,
            sent_at=result.notified_at,
        )
