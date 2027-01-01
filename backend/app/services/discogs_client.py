from __future__ import annotations

import asyncio
import re
from typing import Any, Awaitable, Callable, Literal

import httpx

RETRYABLE_STATUSES = {429, 500, 502, 503, 504}
_CURRENCY_NUM_RE = re.compile(r"[-+]?\d[\d,]*\.?\d*")


class DiscogsError(RuntimeError):
    """Raised on Discogs API configuration or request failures."""

    def __init__(self, message: str, status_code: int | None = None) -> None:
        super().__init__(message)
        self.status_code = status_code


def parse_currency_amount(raw: Any) -> float | None:
    if raw is None:
        return None
    if isinstance(raw, (int, float)):
        return round(float(raw), 2)
    text = str(raw).strip()
    if not text:
        return None
    match = _CURRENCY_NUM_RE.search(text)
    if not match:
        return None
    try:
        return round(float(match.group(0).replace(",", "")), 2)
    except ValueError:
        return None


class DiscogsClient:
    def __init__(
        self,
        token: str | None,
        *,
        base_url: str = "https://api.discogs.com",
        user_agent: str = "VinylDashboard/1.0",
        min_interval_seconds: float = 1.05,
        timeout_seconds: float = 30.0,
        max_retries: int = 3,
        transport: httpx.AsyncBaseTransport | None = None,
        sleep_fn: Callable[[float], Awaitable[None]] = asyncio.sleep,
    ) -> None:
        self._token = token.strip() if token else None
        self.base_url = base_url.rstrip("/")
        self.user_agent = user_agent
        self.min_interval_seconds = min_interval_seconds
        self.timeout_seconds = timeout_seconds
        self.max_retries = max_retries
        self._transport = transport
        self._sleep = sleep_fn
        self._last_request_at = 0.0
        self._ratelimit_remaining: int | None = None
        self._request_lock = asyncio.Lock()
        self._interactive_waiters = 0

    @property
    def is_configured(self) -> bool:
        return bool(self._token)

    def _headers(self) -> dict[str, str]:
        if not self._token:
            raise DiscogsError("Discogs token is not configured", status_code=503)
        return {
            "Authorization": f"Discogs token={self._token}",
            "User-Agent": self.user_agent,
            "Accept": "application/vnd.discogs.v2.discogs+json",
        }

    async def _pace(self) -> None:
        loop = asyncio.get_running_loop()
        if self.min_interval_seconds > 0 and self._last_request_at > 0:
            elapsed = loop.time() - self._last_request_at
            wait = self.min_interval_seconds - elapsed
            if wait > 0:
                await self._sleep(wait)
        if self._ratelimit_remaining is not None and self._ratelimit_remaining <= 5:
            await self._sleep(max(self.min_interval_seconds, 2.0))
        self._last_request_at = loop.time()

    async def _request(
        self,
        method: str,
        path: str,
        *,
        params: dict[str, Any] | None = None,
        json_body: dict[str, Any] | None = None,
        priority: Literal["high", "background"] = "high",
    ) -> Any:
        headers = self._headers()
        url = f"{self.base_url}/{path.lstrip('/')}"
        last_error: Exception | None = None

        async with httpx.AsyncClient(
            timeout=self.timeout_seconds,
            transport=self._transport,
        ) as client:
            for attempt in range(self.max_retries + 1):
                if priority == "high":
                    self._interactive_waiters += 1
                    try:
                        await self._request_lock.acquire()
                    finally:
                        self._interactive_waiters = max(0, self._interactive_waiters - 1)
                else:
                    while self._interactive_waiters > 0:
                        await self._sleep(0.1)
                    await self._request_lock.acquire()

                retry_sleep = 0.0
                try:
                    await self._pace()
                    try:
                        response = await client.request(
                            method,
                            url,
                            headers=headers,
                            params=params,
                            json=json_body,
                        )
                    except httpx.RequestError as exc:
                        last_error = exc
                        if attempt < self.max_retries:
                            retry_sleep = 2.0 ** (attempt + 1)
                        else:
                            raise DiscogsError(
                                f"Discogs network error on {method} {path}: {exc}"
                            ) from exc
                    else:
                        remaining_hdr = response.headers.get("X-Discogs-Ratelimit-Remaining")
                        if remaining_hdr is not None:
                            try:
                                self._ratelimit_remaining = int(remaining_hdr)
                            except ValueError:
                                pass

                        if (
                            response.status_code in RETRYABLE_STATUSES
                            and attempt < self.max_retries
                        ):
                            if response.status_code == 429:
                                retry_after = response.headers.get("Retry-After")
                                try:
                                    retry_sleep = float(retry_after) if retry_after else 60.0
                                except ValueError:
                                    retry_sleep = 60.0
                            else:
                                retry_sleep = 2.0 ** (attempt + 1)
                        elif response.status_code >= 400:
                            detail = ""
                            try:
                                data = response.json()
                                if isinstance(data, dict) and data.get("message"):
                                    detail = str(data["message"])
                            except Exception:
                                detail = response.text[:200]
                            raise DiscogsError(
                                f"Discogs API {response.status_code} on {method} {path}: "
                                f"{detail or 'request failed'}",
                                status_code=response.status_code,
                            )
                        elif response.status_code == 204 or not response.content:
                            return None
                        else:
                            return response.json()
                finally:
                    self._request_lock.release()

                if retry_sleep > 0:
                    await self._sleep(retry_sleep)

        raise DiscogsError(f"Discogs request failed on {method} {path}: {last_error}")

    # ── Read endpoints ───────────────────────────────────────────────────────
    async def get_identity(self) -> dict[str, Any]:
        return await self._request("GET", "/oauth/identity")

    async def get_collection_folders(self, username: str) -> list[dict[str, Any]]:
        data = await self._request("GET", f"/users/{username}/collection/folders")
        return list(data.get("folders", [])) if isinstance(data, dict) else []

    async def get_collection_fields(self, username: str) -> list[dict[str, Any]]:
        data = await self._request("GET", f"/users/{username}/collection/fields")
        return list(data.get("fields", [])) if isinstance(data, dict) else []

    async def get_collection_releases(self, username: str) -> list[dict[str, Any]]:
        releases: list[dict[str, Any]] = []
        page = 1
        while True:
            data = await self._request(
                "GET",
                f"/users/{username}/collection/folders/0/releases",
                params={"page": page, "per_page": 100},
            )
            releases.extend(data.get("releases", []))
            pages = int(data.get("pagination", {}).get("pages", 1))
            if page >= pages:
                break
            page += 1
        return releases

    async def get_release(self, release_id: int) -> dict[str, Any]:
        return await self._request("GET", f"/releases/{release_id}")

    async def search_releases(self, query: str, *, per_page: int = 12) -> list[dict[str, Any]]:
        data = await self._request(
            "GET",
            "/database/search",
            params={
                "q": query.strip(),
                "type": "release",
                "per_page": min(max(1, per_page), 25),
                "page": 1,
            },
        )
        raw_results = data.get("results", []) if isinstance(data, dict) else []
        normalized: list[dict[str, Any]] = []
        for item in raw_results:
            if not isinstance(item, dict):
                continue
            raw_id = item.get("id")
            if isinstance(raw_id, bool):
                continue
            try:
                release_id = int(raw_id)
            except (TypeError, ValueError):
                continue
            if release_id <= 0:
                continue

            raw_year = item.get("year")
            year: int | None = None
            if raw_year not in (None, "") and not isinstance(raw_year, bool):
                try:
                    parsed_year = int(raw_year)
                    if parsed_year > 0:
                        year = parsed_year
                except (TypeError, ValueError):
                    year = None

            raw_formats = item.get("format")
            format_summary: str | None = None
            if isinstance(raw_formats, list):
                parts = [str(f).strip() for f in raw_formats if str(f).strip()]
                if parts:
                    format_summary = " · ".join(parts)
            elif isinstance(raw_formats, str) and raw_formats.strip():
                format_summary = raw_formats.strip()

            raw_label = item.get("label")
            label: str | None = None
            if isinstance(raw_label, list):
                for entry in raw_label:
                    text = str(entry).strip()
                    if text:
                        label = text
                        break
            elif isinstance(raw_label, str) and raw_label.strip():
                label = raw_label.strip()

            catno_raw = item.get("catno")
            catno = str(catno_raw).strip() or None if catno_raw is not None else None
            country_raw = item.get("country")
            country = str(country_raw).strip() or None if country_raw is not None else None
            thumb_raw = item.get("thumb")
            thumb = str(thumb_raw).strip() or None if thumb_raw is not None else None
            cover_raw = item.get("cover_image")
            cover_image = str(cover_raw).strip() or None if cover_raw is not None else None

            normalized.append(
                {
                    "release_id": release_id,
                    "title": str(item.get("title") or "").strip() or f"Release #{release_id}",
                    "year": year,
                    "thumb": thumb,
                    "cover_image": cover_image,
                    "format_summary": format_summary,
                    "catno": catno,
                    "label": label,
                    "country": country,
                }
            )
        return normalized

    async def get_master(self, master_id: int) -> dict[str, Any]:
        return await self._request("GET", f"/masters/{master_id}")

    async def get_master_versions(
        self, master_id: int, *, per_page: int = 10
    ) -> list[dict[str, Any]]:
        data = await self._request(
            "GET",
            f"/masters/{master_id}/versions",
            params={"per_page": per_page, "page": 1},
        )
        return list(data.get("versions", [])) if isinstance(data, dict) else []

    async def get_collection_value(self, username: str) -> dict[str, float | None]:
        data = await self._request("GET", f"/users/{username}/collection/value")
        return {
            "minimum": parse_currency_amount(data.get("minimum")),
            "median": parse_currency_amount(data.get("median")),
            "maximum": parse_currency_amount(data.get("maximum")),
        }

    async def get_marketplace_stats(
        self,
        release_id: int,
        currency: str = "USD",
        *,
        priority: Literal["high", "background"] = "high",
    ) -> dict[str, Any]:
        data = await self._request(
            "GET",
            f"/marketplace/stats/{release_id}",
            params={"curr_abbr": currency},
            priority=priority,
        )
        raw_lp = data.get("lowest_price") if isinstance(data, dict) else None
        lowest_price: float | None = None
        if isinstance(raw_lp, dict):
            lowest_price = parse_currency_amount(raw_lp.get("value"))
        elif raw_lp is not None:
            lowest_price = parse_currency_amount(raw_lp)
        num_for_sale = data.get("num_for_sale") if isinstance(data, dict) else None
        blocked = bool(data.get("blocked_from_sale", False)) if isinstance(data, dict) else False
        return {
            "lowest_price": lowest_price,
            "num_for_sale": int(num_for_sale) if num_for_sale is not None else None,
            "blocked_from_sale": blocked,
        }

    async def get_wantlist(self, username: str) -> list[dict[str, Any]]:
        wants: list[dict[str, Any]] = []
        page = 1
        while True:
            data = await self._request(
                "GET",
                f"/users/{username}/wants",
                params={"page": page, "per_page": 100},
            )
            wants.extend(data.get("wants", []))
            pages = int(data.get("pagination", {}).get("pages", 1))
            if page >= pages:
                break
            page += 1
        return wants

    # ── Write endpoints (V1 scope) ───────────────────────────────────────────
    async def add_to_collection(
        self,
        username: str,
        folder_id: int,
        release_id: int,
    ) -> dict[str, Any]:
        data = await self._request(
            "POST",
            f"/users/{username}/collection/folders/{int(folder_id)}/releases/{int(release_id)}",
        )
        if not isinstance(data, dict):
            raise DiscogsError("Unexpected Discogs response when adding release to collection")
        raw_instance_id = data.get("instance_id")
        if isinstance(raw_instance_id, bool):
            raise DiscogsError("Discogs did not return a valid instance_id")
        try:
            instance_id = int(raw_instance_id)
        except (TypeError, ValueError) as exc:
            raise DiscogsError("Discogs did not return a valid instance_id") from exc
        if instance_id <= 0:
            raise DiscogsError("Discogs did not return a positive instance_id")
        return data

    async def update_instance(
        self,
        username: str,
        folder_id: int,
        release_id: int,
        instance_id: int,
        *,
        rating: int | None = None,
        new_folder_id: int | None = None,
    ) -> None:
        body: dict[str, Any] = {}
        if rating is not None:
            body["rating"] = int(rating)
        if new_folder_id is not None:
            body["folder_id"] = int(new_folder_id)
        if not body:
            return
        await self._request(
            "POST",
            f"/users/{username}/collection/folders/{folder_id}/releases/{release_id}/instances/{instance_id}",
            json_body=body,
        )

    async def update_custom_field(
        self,
        username: str,
        folder_id: int,
        release_id: int,
        instance_id: int,
        field_id: int,
        value: str,
    ) -> None:
        await self._request(
            "POST",
            f"/users/{username}/collection/folders/{folder_id}/releases/{release_id}/instances/{instance_id}/fields/{field_id}",
            json_body={"value": value},
        )

    async def delete_instance(
        self,
        username: str,
        folder_id: int,
        release_id: int,
        instance_id: int,
    ) -> None:
        await self._request(
            "DELETE",
            f"/users/{username}/collection/folders/{folder_id}/releases/{release_id}/instances/{instance_id}",
        )

    async def delete_wantlist_item(self, username: str, release_id: int) -> None:
        await self._request("DELETE", f"/users/{username}/wants/{release_id}")
