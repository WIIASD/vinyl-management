from __future__ import annotations

import html
import ipaddress
import json
import logging
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal, Protocol
from urllib.parse import parse_qsl, urlencode, urljoin, urlsplit, urlunsplit

import httpx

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
_DISCORD_WEBHOOK_ID_RE = re.compile(r"/webhooks/(\d+)/")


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


def redact_notification_secrets(
    text: str,
    *,
    bot_token: str | None = None,
    webhook_url: str | None = None,
) -> str:
    """Redact both Telegram and Discord secrets before logging or persisting errors."""
    cleaned = _redact_telegram_raw(text, bot_token)
    cleaned = _redact_discord_raw(cleaned, webhook_url)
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


def _build_reply_markup(release_id: int, app_public_url: str | None) -> dict[str, Any]:
    buttons: list[dict[str, str]] = [
        {
            "text": "Buy on Discogs",
            "url": f"https://www.discogs.com/sell/release/{release_id}?sort=price%2Casc&ev=rb",
        }
    ]
    if app_public_url:
        buttons.append(
            {
                "text": "Open Dashboard",
                "url": f"{app_public_url.rstrip('/')}/#/wantlist",
            }
        )
    return {"inline_keyboard": [buttons]}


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
        reply_markup = _build_reply_markup(release_id, self.app_public_url)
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

    @property
    def bot_token(self) -> str | None:
        return self.settings.telegram_bot_token

    @property
    def webhook_url(self) -> str | None:
        return self.settings.discord_webhook_url

    def _get_client(self) -> httpx.AsyncClient:
        if self._injected_client is not None:
            return self._injected_client
        if self._owned_client is None:
            self._owned_client = httpx.AsyncClient(timeout=self.settings.telegram_timeout_seconds)
        return self._owned_client

    async def stop(self) -> None:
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
        bool,
        str | None,
        Literal["env", "settings", "none"],
    ]:
        app_settings = self.store.get_settings()
        webhook_url = self.settings.discord_webhook_url
        enabled = bool(app_settings.get("discord_enabled", True))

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

        return webhook_url, enabled, thread_id, thread_source

    def get_discord_status(self) -> DiscordNotificationStatus:
        webhook_url, enabled, thread_id, thread_source = self._resolve_discord_config()
        last = self.store.get_last_wantlist_alert_delivery("discord")
        last_error = (
            redact_discord_secret(str(last["notify_error"]), webhook_url)
            if last and last.get("notify_error")
            else None
        )
        webhook_configured = bool(webhook_url)
        return DiscordNotificationStatus(
            webhook_configured=webhook_configured,
            ready=webhook_configured and enabled,
            enabled=enabled,
            webhook_id_masked=_mask_discord_webhook(webhook_url),
            thread_id_source=thread_source,
            effective_thread_id=thread_id,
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
        return TelegramNotificationStatus(
            bot_configured=bot_configured,
            chat_configured=chat_configured,
            ready=bot_configured and chat_configured and enabled,
            enabled=enabled,
            chat_id_source=chat_source,
            chat_id_masked=_mask_chat_id(chat_id),
            thread_id_source=thread_source,
            effective_thread_id=thread_id,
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

    async def notify_wantlist_alert(
        self,
        alert_record: dict[str, Any],
        item: dict[str, Any],
    ) -> DeliveryResult:
        bot_token, tg_enabled, chat_id, _, tg_thread_id, _ = self._resolve_telegram_config()
        webhook_url, dc_enabled, dc_thread_id, _ = self._resolve_discord_config()

        tg_configured = bool(bot_token and chat_id)
        dc_configured = bool(webhook_url)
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

        if dc_ready and webhook_url:
            try:
                dc_provider = self._build_discord_provider(
                    webhook_url=webhook_url,
                    thread_id=dc_thread_id,
                )
                dc_res = await dc_provider.send(alert_record, item)
                dc_err = (
                    redact_discord_secret(dc_res.error, webhook_url) if dc_res.error else None
                )
                provider_results["discord"] = {
                    "status": dc_res.status,
                    "notified_at": dc_res.notified_at,
                    "error": dc_err,
                    "used_photo": dc_res.used_photo,
                }
            except Exception as exc:
                safe_err = redact_discord_secret(str(exc), webhook_url)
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
        webhook_url, _, thread_id, _ = self._resolve_discord_config()
        if not webhook_url:
            raise NotifierConfigError(
                "Discord webhook URL is not configured "
                "(set DISCORD_WEBHOOK_URL or DISCORD_ENV_FILE)."
            )

        item = self._pick_test_item()
        alert_record = self._build_test_alert_record(item)
        provider = self._build_discord_provider(
            webhook_url=webhook_url,
            thread_id=thread_id,
        )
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
