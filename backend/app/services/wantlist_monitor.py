from __future__ import annotations

import asyncio
import logging
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any, Literal

from app.db import VinylStore, utc_now_iso
from app.services.discogs_client import DiscogsClient, DiscogsError

logger = logging.getLogger(__name__)

NEW_LOW_MIN_DROP_USD = 5.0
NEW_LOW_MIN_DROP_PCT = 0.05


@dataclass
class AlertDecision:
    alert_type: Literal["target_hit", "back_in_stock", "price_drop", "new_low"]
    old_price: float | None
    new_price: float | None
    target_price: float | None
    num_for_sale: int | None


def _parse_iso(ts: str | None) -> datetime | None:
    if not ts:
        return None
    try:
        dt = datetime.fromisoformat(ts.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone.utc)
    except ValueError:
        return None


def evaluate_wantlist_alert(
    *,
    old_price: float | None,
    new_price: float | None,
    old_num_for_sale: int | None,
    new_num_for_sale: int | None,
    prev_all_time_low: float | None,
    target_price_usd: float | None,
    alert_on_back_in_stock: bool,
    drop_pct_threshold: float,
    last_alerted_price: float | None,
    last_alerted_at: str | None,
    cooldown_hours: int,
    floor: float = 2.0,
    silent: bool = False,
    restock_only: bool = False,
    item_priority: str = "normal",
    grail_tracked_low_alerts: bool = True,
    now_dt: datetime | None = None,
) -> AlertDecision | None:
    """Evaluate alert triggers and anti-spam cooldown rules for a wantlist check."""
    if silent:
        return None

    alert_type: Literal["target_hit", "back_in_stock", "price_drop", "new_low"] | None = None
    valid_new = new_price is not None and new_price > floor
    valid_old = old_price is not None and old_price > floor

    is_restock = (
        alert_on_back_in_stock
        and old_num_for_sale == 0
        and (new_num_for_sale or 0) > 0
    )
    if is_restock:
        alert_type = "back_in_stock"
    elif not restock_only:
        if target_price_usd is not None and valid_new and new_price <= target_price_usd:
            alert_type = "target_hit"
        elif valid_old and valid_new and old_price is not None and new_price is not None:
            drop_pct = ((old_price - new_price) / old_price) * 100.0
            if drop_pct >= drop_pct_threshold:
                alert_type = "price_drop"

    allow_new_low = (not restock_only) or (grail_tracked_low_alerts and item_priority == "high")
    if (
        allow_new_low
        and alert_type is None
        and prev_all_time_low is not None
        and valid_new
        and new_price is not None
        and new_price < prev_all_time_low
    ):
        drop_below_low = round(float(prev_all_time_low) - float(new_price), 6)
        drop_below_low_pct = (
            drop_below_low / float(prev_all_time_low) if prev_all_time_low > 0 else 0.0
        )
        if drop_below_low >= NEW_LOW_MIN_DROP_USD and drop_below_low_pct >= NEW_LOW_MIN_DROP_PCT:
            alert_type = "new_low"

    if alert_type is None:
        return None

    # Deduplication & cooldown (back_in_stock bypasses price cooldown)
    if alert_type != "back_in_stock" and last_alerted_at:
        last_dt = _parse_iso(last_alerted_at)
        now = now_dt or datetime.now(timezone.utc)
        if last_dt is not None and (now - last_dt) < timedelta(hours=cooldown_hours):
            if last_alerted_price is not None and new_price is not None:
                meaningfully_lower = (
                    new_price <= last_alerted_price - 1.0 and new_price <= last_alerted_price * 0.97
                )
                if not meaningfully_lower:
                    return None
            else:
                return None

    return AlertDecision(
        alert_type=alert_type,
        old_price=old_price,
        new_price=new_price,
        target_price=target_price_usd,
        num_for_sale=new_num_for_sale,
    )


class WantlistMonitorService:
    def __init__(
        self,
        store: VinylStore,
        discogs_client: DiscogsClient,
        sync_service: Any,
        *,
        enable_scheduler: bool = True,
    ) -> None:
        self.store = store
        self.client = discogs_client
        self.sync_service = sync_service
        self.enable_scheduler = enable_scheduler
        self._lock = asyncio.Lock()
        self._active_task: asyncio.Task[Any] | None = None
        self._monitor_task: asyncio.Task[None] | None = None
        self.progress: dict[str, Any] = {
            "running": False,
            "current": 0,
            "total": 0,
            "silent": False,
            "started_at": None,
            "message": "",
        }

    @property
    def is_running(self) -> bool:
        return self._lock.locked() or bool(self.progress.get("running"))

    @property
    def monitor_active(self) -> bool:
        settings = self.store.get_settings()
        return (
            self.enable_scheduler
            and bool(settings.get("wantlist_monitor_enabled", True))
            and self.client.is_configured
            and self._monitor_task is not None
            and not self._monitor_task.done()
        )

    def _set_progress(
        self,
        *,
        running: bool,
        current: int = 0,
        total: int = 0,
        silent: bool = False,
        started_at: str | None = None,
        message: str = "",
    ) -> None:
        self.progress = {
            "running": running,
            "current": current,
            "total": total,
            "silent": silent,
            "started_at": started_at,
            "message": message,
        }

    def get_due_items(self, now_dt: datetime | None = None) -> list[dict[str, Any]]:
        now = now_dt or datetime.now(timezone.utc)
        settings = self.store.get_settings()
        high_mins = int(settings.get("wantlist_high_interval_minutes", 5))
        normal_mins = int(settings.get("wantlist_normal_interval_minutes", 30))

        high_due: list[dict[str, Any]] = []
        normal_due: list[dict[str, Any]] = []

        for item in self.store.list_wantlist():
            prio = item.get("priority") or "normal"
            if prio == "paused":
                continue
            interval = high_mins if prio == "high" else normal_mins
            last_dt = _parse_iso(item.get("price_updated_at"))
            if last_dt is None or (now - last_dt) >= timedelta(minutes=interval):
                if prio == "high":
                    high_due.append(item)
                else:
                    normal_due.append(item)

        high_due.sort(key=lambda x: x.get("price_updated_at") or "")
        normal_due.sort(key=lambda x: x.get("price_updated_at") or "")
        return high_due + normal_due

    async def check_single(
        self,
        release_id: int,
        *,
        silent: bool = False,
        priority: Literal["high", "background"] = "high",
    ) -> tuple[dict[str, Any], dict[str, Any] | None]:
        item = self.store.get_wantlist_item(release_id)
        if not item:
            raise ValueError(f"Wantlist release {release_id} not found")
        if not self.client.is_configured:
            raise DiscogsError("Discogs token is not configured", status_code=503)

        settings = self.store.get_settings()
        floor = float(settings.get("price_floor_usd", 2.0))
        global_drop = float(settings.get("wantlist_drop_pct_threshold", 15.0))
        cooldown_hours = int(settings.get("wantlist_alert_cooldown_hours", 24))
        restock_only = bool(settings.get("wantlist_restock_only_alerts", True))
        grail_tracked_low_alerts = bool(settings.get("wantlist_grail_tracked_low_alerts", True))

        stats = await self.client.get_marketplace_stats(
            release_id, currency="USD", priority=priority
        )
        now = utc_now_iso()
        now_dt = _parse_iso(now) or datetime.now(timezone.utc)
        change = self.store.record_wantlist_price_check(
            release_id,
            lowest_price=stats.get("lowest_price"),
            num_for_sale=stats.get("num_for_sale"),
            blocked_from_sale=bool(stats.get("blocked_from_sale", False)),
            checked_at=now,
            floor=floor,
        )

        # Auto-silence first baseline check so newly added/seeded items don't spam alerts
        effective_silent = silent or bool(change["was_unpriced"])
        drop_threshold = (
            float(item["alert_on_drop_pct"])
            if item.get("alert_on_drop_pct") is not None
            else global_drop
        )
        decision = evaluate_wantlist_alert(
            old_price=change["old_price"],
            new_price=change["new_price"],
            old_num_for_sale=change["old_num_for_sale"],
            new_num_for_sale=change["new_num_for_sale"],
            prev_all_time_low=change["prev_all_time_low"],
            target_price_usd=item.get("target_price_usd"),
            alert_on_back_in_stock=bool(item.get("alert_on_back_in_stock", True)),
            drop_pct_threshold=drop_threshold,
            last_alerted_price=item.get("last_alerted_price"),
            last_alerted_at=item.get("last_alerted_at"),
            cooldown_hours=cooldown_hours,
            floor=floor,
            silent=effective_silent,
            restock_only=restock_only,
            item_priority=str(item.get("priority") or "normal"),
            grail_tracked_low_alerts=grail_tracked_low_alerts,
            now_dt=now_dt,
        )

        alert_record: dict[str, Any] | None = None
        if decision is not None:
            alert_record = self.store.create_wantlist_alert(
                release_id=release_id,
                title=item["title"],
                alert_type=decision.alert_type,
                old_price=decision.old_price,
                new_price=decision.new_price,
                target_price=decision.target_price,
                num_for_sale=decision.num_for_sale,
                created_at=now,
            )
            self.store.update_wantlist_last_alerted(
                release_id,
                decision.new_price,
                now,
            )

        updated = self.store.get_wantlist_item(release_id) or item
        return updated, alert_record

    async def refresh_all(
        self,
        *,
        silent: bool = False,
        only_unpriced: bool = False,
        include_paused: bool = True,
        priority: Literal["high", "background"] = "background",
    ) -> dict[str, Any]:
        async with self._lock:
            items = self.store.list_wantlist()
            if only_unpriced:
                items = [i for i in items if i.get("price_updated_at") is None]
            if not include_paused:
                items = [i for i in items if (i.get("priority") or "normal") != "paused"]

            started_at = utc_now_iso()
            self._set_progress(
                running=True,
                current=0,
                total=len(items),
                silent=silent,
                started_at=started_at,
                message=f"Checking wantlist prices (0/{len(items)})...",
            )

            refreshed = 0
            alerts_created = 0
            errors = 0

            try:
                for idx, item in enumerate(items, 1):
                    if priority == "background" and self.sync_service.is_running:
                        self._set_progress(
                            running=False,
                            current=idx - 1,
                            total=len(items),
                            message="Paused for collection sync",
                        )
                        break
                    rid = int(item["release_id"])
                    self.progress["current"] = idx
                    self.progress["message"] = f"Checking {idx}/{len(items)}: {item['title'][:36]}"
                    try:
                        _, alert = await self.check_single(rid, silent=silent, priority=priority)
                        refreshed += 1
                        if alert is not None:
                            alerts_created += 1
                    except Exception as exc:
                        errors += 1
                        logger.warning("Wantlist price check failed for %s: %s", rid, exc)

                return {
                    "refreshed": refreshed,
                    "alerts_created": alerts_created,
                    "errors": errors,
                    "total": len(items),
                }
            finally:
                self._set_progress(
                    running=False,
                    current=refreshed,
                    total=len(items),
                    silent=silent,
                    message="Wantlist check complete",
                )

    async def refresh_paused_items(self) -> int:
        paused = [
            i for i in self.store.list_wantlist() if (i.get("priority") or "normal") == "paused"
        ]
        count = 0
        for item in paused:
            try:
                await self.check_single(
                    int(item["release_id"]), silent=False, priority="background"
                )
                count += 1
            except Exception as exc:
                logger.warning(
                    "Daily paused wantlist check failed for %s: %s", item["release_id"], exc
                )
        return count

    def trigger_background(self, *, silent: bool = False, only_unpriced: bool = False) -> bool:
        if self.is_running:
            return False
        self._active_task = asyncio.create_task(
            self.refresh_all(
                silent=silent,
                only_unpriced=only_unpriced,
                include_paused=True,
                priority="background",
            )
        )
        return True

    async def _monitor_loop(self) -> None:
        while True:
            try:
                await asyncio.sleep(60)
                settings = self.store.get_settings()
                if (
                    not settings.get("wantlist_monitor_enabled", True)
                    or not self.client.is_configured
                    or self.sync_service.is_running
                    or self.is_running
                ):
                    continue
                due = self.get_due_items()
                if not due:
                    continue
                async with self._lock:
                    self._set_progress(
                        running=True,
                        current=0,
                        total=len(due),
                        silent=False,
                        started_at=utc_now_iso(),
                        message=f"Polling {len(due)} due wantlist items...",
                    )
                    try:
                        for idx, item in enumerate(due, 1):
                            if self.sync_service.is_running:
                                break
                            rid = int(item["release_id"])
                            self.progress["current"] = idx
                            self.progress["message"] = (
                                f"Polling {idx}/{len(due)}: {item['title'][:36]}"
                            )
                            try:
                                await self.check_single(rid, silent=False, priority="background")
                            except Exception as exc:
                                logger.warning("Wantlist poll failed for %s: %s", rid, exc)
                    finally:
                        self._set_progress(running=False, message="Idle")
            except asyncio.CancelledError:
                break
            except Exception:
                logger.exception("Wantlist monitor loop error")

    def start(self) -> None:
        if not self.enable_scheduler or not self.client.is_configured:
            return
        if self._monitor_task is None or self._monitor_task.done():
            self._monitor_task = asyncio.create_task(self._monitor_loop())

    async def stop(self) -> None:
        if self._monitor_task is not None and not self._monitor_task.done():
            self._monitor_task.cancel()
            try:
                await self._monitor_task
            except asyncio.CancelledError:
                pass
        if self._active_task is not None and not self._active_task.done():
            self._active_task.cancel()
            try:
                await self._active_task
            except asyncio.CancelledError:
                pass
