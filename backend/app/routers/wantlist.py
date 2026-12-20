from __future__ import annotations

from fastapi import APIRouter, HTTPException, Query, Request, Response

from app.models import (
    WantlistAlertRecord,
    WantlistDetail,
    WantlistItem,
    WantlistMonitorStatus,
    WantlistRefreshRequest,
    WantlistWatchUpdate,
)
from app.services.discogs_client import DiscogsError

router = APIRouter(prefix="/wantlist", tags=["wantlist"])


def _enrich_wantlist_item(raw: dict, floor: float) -> WantlistItem:
    lp = raw.get("lowest_price")
    prev = raw.get("prev_lowest_price")
    atl = raw.get("all_time_low")
    target = raw.get("target_price_usd")

    delta_usd: float | None = None
    delta_pct: float | None = None
    if lp is not None and prev is not None and lp > floor and prev > floor:
        delta_usd = round(float(lp) - float(prev), 2)
        delta_pct = round(((float(lp) - float(prev)) / float(prev)) * 100.0, 1)

    is_target_hit = bool(
        target is not None and lp is not None and lp > floor and float(lp) <= float(target)
    )
    is_atl = bool(atl is not None and lp is not None and lp > floor and float(lp) <= float(atl))

    return WantlistItem(
        **raw,
        price_delta_usd=delta_usd,
        price_delta_pct=delta_pct,
        is_target_hit=is_target_hit,
        is_all_time_low=is_atl,
    )


def _build_detail(store, release_id: int, floor: float) -> WantlistDetail:
    raw = store.get_wantlist_item(release_id)
    if not raw:
        raise HTTPException(status_code=404, detail=f"Wantlist release {release_id} not found")
    item = _enrich_wantlist_item(raw, floor)
    events = store.list_wantlist_price_events(release_id)
    alerts = store.list_wantlist_alerts(release_id=release_id, limit=50)
    return WantlistDetail(**item.model_dump(), price_events=events, alerts=alerts)


@router.get("", response_model=list[WantlistItem])
async def list_wantlist(request: Request) -> list[WantlistItem]:
    store = request.app.state.store
    floor = float(store.get_settings().get("price_floor_usd", 2.0))
    return [_enrich_wantlist_item(w, floor) for w in store.list_wantlist()]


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
@router.get("/{release_id}", response_model=WantlistDetail)
async def get_wantlist_detail(release_id: int, request: Request) -> WantlistDetail:
    store = request.app.state.store
    floor = float(store.get_settings().get("price_floor_usd", 2.0))
    return _build_detail(store, release_id, floor)


@router.patch("/{release_id}/watch", response_model=WantlistDetail)
async def update_wantlist_watch(
    release_id: int,
    payload: WantlistWatchUpdate,
    request: Request,
) -> WantlistDetail:
    store = request.app.state.store
    if not store.get_wantlist_item(release_id):
        raise HTTPException(status_code=404, detail=f"Wantlist release {release_id} not found")
    updates = payload.model_dump(exclude_unset=True)
    store.upsert_wantlist_watch(release_id, updates)
    floor = float(store.get_settings().get("price_floor_usd", 2.0))
    return _build_detail(store, release_id, floor)


@router.post("/{release_id}/refresh", response_model=WantlistDetail)
async def refresh_single_wantlist_item(
    release_id: int,
    request: Request,
    silent: bool = Query(default=False),
) -> WantlistDetail:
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
