from __future__ import annotations

from fastapi import APIRouter, HTTPException, Query, Request, Response
from pydantic import Field

from app.models import (
    TelegramNotificationStatus,
    TelegramTestResponse,
    WantlistAlertRecord,
    WantlistItem,
    WantlistMonitorStatus,
    WantlistPriceEvent,
    WantlistRefreshRequest,
    WantlistSyncResponse,
    WantlistWatchUpdate,
)
from app.services.discogs_client import DiscogsError
from app.services.notifier import NotifierConfigError, NotifierDeliveryError

router = APIRouter(prefix="/wantlist", tags=["wantlist"])


class WantlistItemResponse(WantlistItem):
    price_event_count: int = 0
    tracking_since: str | None = None


class WantlistDetailResponse(WantlistItemResponse):
    price_events: list[WantlistPriceEvent] = Field(default_factory=list)
    alerts: list[WantlistAlertRecord] = Field(default_factory=list)


def _get_wantlist_tracking_meta(
    store,
    release_ids: list[int],
    floor: float,
) -> dict[int, tuple[int, str | None]]:
    unique_ids = list(dict.fromkeys(int(rid) for rid in release_ids))
    if not unique_ids:
        return {}

    meta: dict[int, tuple[int, str | None]] = {}
    chunk_size = 500
    with store.connect() as conn:
        for i in range(0, len(unique_ids), chunk_size):
            chunk = unique_ids[i : i + chunk_size]
            placeholders = ",".join("?" for _ in chunk)
            rows = conn.execute(
                f"""
                SELECT
                    release_id,
                    SUM(
                        CASE WHEN lowest_price IS NOT NULL AND lowest_price > ? THEN 1 ELSE 0 END
                    ) AS price_event_count,
                    MIN(observed_at) AS tracking_since
                FROM wantlist_price_events
                WHERE release_id IN ({placeholders})
                GROUP BY release_id
                """,
                (floor, *chunk),
            ).fetchall()
            for row in rows:
                meta[int(row["release_id"])] = (
                    int(row["price_event_count"] or 0),
                    row["tracking_since"],
                )
    return meta


def _enrich_wantlist_item(
    raw: dict,
    floor: float,
    price_event_count: int | None = None,
    tracking_since: str | None = None,
) -> WantlistItemResponse:
    lp = raw.get("lowest_price")
    prev = raw.get("prev_lowest_price")
    atl = raw.get("all_time_low")
    ath = raw.get("all_time_high")
    target = raw.get("target_price_usd")

    delta_usd: float | None = None
    delta_pct: float | None = None
    if lp is not None and prev is not None and lp > floor and prev > floor:
        delta_usd = round(float(lp) - float(prev), 2)
        delta_pct = round(((float(lp) - float(prev)) / float(prev)) * 100.0, 1)

    is_target_hit = bool(
        target is not None and lp is not None and lp > floor and float(lp) <= float(target)
    )
    has_meaningful_spread = False
    if atl is not None and ath is not None and float(ath) > float(atl):
        spread = round(float(ath) - float(atl), 6)
        has_meaningful_spread = spread >= 2.0 or (
            float(ath) > 0 and (spread / float(ath)) >= 0.05
        )
    has_min_observations = price_event_count is None or price_event_count >= 2
    is_atl = bool(
        lp is not None
        and lp > floor
        and atl is not None
        and float(lp) <= float(atl)
        and has_meaningful_spread
        and has_min_observations
    )

    return WantlistItemResponse(
        **raw,
        price_delta_usd=delta_usd,
        price_delta_pct=delta_pct,
        is_target_hit=is_target_hit,
        is_all_time_low=is_atl,
        price_event_count=price_event_count if price_event_count is not None else 0,
        tracking_since=tracking_since,
    )


def _build_detail(store, release_id: int, floor: float) -> WantlistDetailResponse:
    raw = store.get_wantlist_item(release_id)
    if not raw:
        raise HTTPException(status_code=404, detail=f"Wantlist release {release_id} not found")
    meta = _get_wantlist_tracking_meta(store, [release_id], floor)
    price_event_count, tracking_since = meta.get(int(release_id), (0, None))
    item = _enrich_wantlist_item(
        raw,
        floor,
        price_event_count=price_event_count,
        tracking_since=tracking_since,
    )
    events = store.list_wantlist_price_events(release_id)
    alerts = store.list_wantlist_alerts(release_id=release_id, limit=50)
    return WantlistDetailResponse(**item.model_dump(), price_events=events, alerts=alerts)


@router.get("", response_model=list[WantlistItemResponse])
async def list_wantlist(request: Request) -> list[WantlistItemResponse]:
    store = request.app.state.store
    floor = float(store.get_settings().get("price_floor_usd", 2.0))
    rows = store.list_wantlist()
    meta = _get_wantlist_tracking_meta(store, [r["release_id"] for r in rows], floor)
    return [
        _enrich_wantlist_item(
            w,
            floor,
            price_event_count=meta.get(int(w["release_id"]), (0, None))[0],
            tracking_since=meta.get(int(w["release_id"]), (0, None))[1],
        )
        for w in rows
    ]


# ── Static routes MUST precede /{release_id} ─────────────────────────────────
@router.get("/status", response_model=WantlistMonitorStatus)
async def get_wantlist_status(request: Request) -> WantlistMonitorStatus:
    store = request.app.state.store
    monitor = request.app.state.wantlist_monitor
    client = request.app.state.discogs_client
    items = store.list_wantlist()

    high_cnt = sum(1 for i in items if (i.get("priority") or "normal") == "high")
    normal_cnt = sum(1 for i in items if (i.get("priority") or "normal") == "normal")
    paused_cnt = sum(1 for i in items if (i.get("priority") or "normal") == "paused")
    priced_cnt = sum(1 for i in items if i.get("price_updated_at") is not None)
    updated_dates = [i["price_updated_at"] for i in items if i.get("price_updated_at")]
    last_checked = max(updated_dates) if updated_dates else None

    return WantlistMonitorStatus(
        progress=monitor.progress,
        monitor_active=monitor.monitor_active,
        discogs_configured=client.is_configured,
        unacknowledged_alerts=store.count_unacknowledged_wantlist_alerts(),
        high_priority_count=high_cnt,
        normal_priority_count=normal_cnt,
        paused_priority_count=paused_cnt,
        priced_count=priced_cnt,
        total_count=len(items),
        last_checked_at=last_checked,
    )


@router.post("/sync", response_model=WantlistSyncResponse)
async def sync_wantlist_membership(request: Request) -> WantlistSyncResponse:
    monitor = request.app.state.wantlist_monitor
    client = request.app.state.discogs_client
    if not client.is_configured:
        raise HTTPException(status_code=503, detail="Discogs token is not configured")
    try:
        result = await monitor.sync_membership(price_new_items=True)
    except DiscogsError as exc:
        status = 502 if exc.status_code is None or exc.status_code >= 500 else exc.status_code
        raise HTTPException(status_code=status, detail=str(exc)) from exc
    return WantlistSyncResponse(**result)


@router.post("/refresh", status_code=202)
async def refresh_wantlist(
    payload: WantlistRefreshRequest,
    request: Request,
) -> dict[str, object]:
    monitor = request.app.state.wantlist_monitor
    client = request.app.state.discogs_client
    if not client.is_configured:
        raise HTTPException(status_code=503, detail="Discogs token is not configured")
    started = monitor.trigger_background(
        silent=payload.silent,
        only_unpriced=payload.only_unpriced,
    )
    if not started:
        raise HTTPException(status_code=409, detail="A wantlist price check is already running")
    return {
        "status": "accepted",
        "silent": payload.silent,
        "only_unpriced": payload.only_unpriced,
    }


@router.get("/alerts", response_model=list[WantlistAlertRecord])
async def list_wantlist_alerts(
    request: Request,
    unacknowledged_only: bool = Query(default=False),
    limit: int = Query(default=100, ge=1, le=500),
) -> list[WantlistAlertRecord]:
    rows = request.app.state.store.list_wantlist_alerts(
        unacknowledged_only=unacknowledged_only,
        limit=limit,
    )
    return [WantlistAlertRecord(**r) for r in rows]


@router.get("/notifications/status", response_model=TelegramNotificationStatus)
async def get_wantlist_notification_status(request: Request) -> TelegramNotificationStatus:
    return request.app.state.notifier_service.get_telegram_status()


@router.post("/notifications/test", response_model=TelegramTestResponse)
async def send_test_wantlist_notification(request: Request) -> TelegramTestResponse:
    try:
        return await request.app.state.notifier_service.send_test_alert()
    except NotifierConfigError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except NotifierDeliveryError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@router.post("/notifications/discord/test", response_model=TelegramTestResponse)
async def send_test_discord_wantlist_notification(request: Request) -> TelegramTestResponse:
    try:
        return await request.app.state.notifier_service.send_discord_test_alert()
    except NotifierConfigError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except NotifierDeliveryError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@router.post("/alerts/ack-all")
async def ack_all_wantlist_alerts(request: Request) -> dict[str, int]:
    count = request.app.state.store.acknowledge_all_wantlist_alerts()
    return {"acknowledged": count}


@router.post("/alerts/{alert_id}/ack")
async def ack_wantlist_alert(alert_id: int, request: Request) -> dict[str, bool]:
    updated = request.app.state.store.acknowledge_wantlist_alert(alert_id)
    if not updated:
        raise HTTPException(status_code=404, detail=f"Wantlist alert {alert_id} not found")
    return {"acknowledged": True}


# ── Item routes ──────────────────────────────────────────────────────────────
@router.get("/{release_id}", response_model=WantlistDetailResponse)
async def get_wantlist_detail(release_id: int, request: Request) -> WantlistDetailResponse:
    store = request.app.state.store
    floor = float(store.get_settings().get("price_floor_usd", 2.0))
    return _build_detail(store, release_id, floor)


@router.patch("/{release_id}/watch", response_model=WantlistDetailResponse)
async def update_wantlist_watch(
    release_id: int,
    payload: WantlistWatchUpdate,
    request: Request,
) -> WantlistDetailResponse:
    store = request.app.state.store
    if not store.get_wantlist_item(release_id):
        raise HTTPException(status_code=404, detail=f"Wantlist release {release_id} not found")
    updates = payload.model_dump(exclude_unset=True)
    store.upsert_wantlist_watch(release_id, updates)
    floor = float(store.get_settings().get("price_floor_usd", 2.0))
    return _build_detail(store, release_id, floor)


@router.post("/{release_id}/refresh", response_model=WantlistDetailResponse)
async def refresh_single_wantlist_item(
    release_id: int,
    request: Request,
    silent: bool = Query(default=False),
) -> WantlistDetailResponse:
    store = request.app.state.store
    monitor = request.app.state.wantlist_monitor
    if not store.get_wantlist_item(release_id):
        raise HTTPException(status_code=404, detail=f"Wantlist release {release_id} not found")
    try:
        await monitor.check_single(release_id, silent=silent, priority="high")
    except DiscogsError as exc:
        status = 502 if exc.status_code is None or exc.status_code >= 500 else exc.status_code
        raise HTTPException(status_code=status, detail=str(exc)) from exc
    floor = float(store.get_settings().get("price_floor_usd", 2.0))
    return _build_detail(store, release_id, floor)


@router.delete("/{release_id}", status_code=204)
async def delete_wantlist_item(release_id: int, request: Request) -> Response:
    store = request.app.state.store
    client = request.app.state.discogs_client
    sync_service = request.app.state.sync_service

    if not client.is_configured:
        raise HTTPException(status_code=503, detail="Discogs token is not configured")

    try:
        username = await sync_service.resolve_username()
        await client.delete_wantlist_item(username, release_id)
    except DiscogsError as exc:
        status = 502 if exc.status_code is None or exc.status_code >= 500 else exc.status_code
        raise HTTPException(status_code=status, detail=str(exc)) from exc

    store.delete_wantlist_item(release_id)
    return Response(status_code=204)
