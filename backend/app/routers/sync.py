from __future__ import annotations

import json
from datetime import datetime, timezone
from typing import Any

from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import JSONResponse, Response

from app.models import (
    AppSettings,
    SettingsUpdate,
    SyncRunRecord,
    SyncStatus,
    SyncTriggerRequest,
)
from app.services.importer import export_backup_json, export_purchases_csv

router = APIRouter(tags=["sync"])


@router.get("/sync/status", response_model=SyncStatus)
async def sync_status(request: Request) -> SyncStatus:
    sync_service = request.app.state.sync_service
    store = request.app.state.store
    client = request.app.state.discogs_client
    settings = request.app.state.settings
    last_run = store.get_last_sync_run()
    return SyncStatus(
        progress=sync_service.progress,
        last_run=SyncRunRecord(**last_run) if last_run else None,
        discogs_configured=client.is_configured,
        discogs_username=settings.discogs_username or sync_service.username,
        scheduler_active=sync_service.scheduler_active,
        timezone=settings.timezone_name,
        settings=AppSettings(**store.get_settings()),
    )


@router.post("/sync/trigger", status_code=202)
async def trigger_sync(payload: SyncTriggerRequest, request: Request) -> dict[str, str]:
    sync_service = request.app.state.sync_service
    client = request.app.state.discogs_client
    if not client.is_configured:
        raise HTTPException(status_code=503, detail="Discogs token is not configured")
    started = sync_service.trigger_background(payload.job_type)
    if not started:
        raise HTTPException(status_code=409, detail="A sync job is already running")
    return {"status": "accepted", "job_type": payload.job_type}


@router.get("/sync/runs", response_model=list[SyncRunRecord])
async def list_sync_runs(
    request: Request,
    limit: int = Query(default=30, ge=1, le=200),
) -> list[SyncRunRecord]:
    runs = request.app.state.store.list_sync_runs(limit=limit)
    return [SyncRunRecord(**r) for r in runs]


@router.get("/settings", response_model=AppSettings)
async def get_settings(request: Request) -> AppSettings:
    return AppSettings(**request.app.state.store.get_settings())


@router.patch("/settings", response_model=AppSettings)
async def update_settings(payload: SettingsUpdate, request: Request) -> AppSettings:
    updates = payload.model_dump(exclude_unset=True)
    updated = request.app.state.store.update_settings(updates)
    return AppSettings(**updated)


@router.get("/export/json")
async def export_json(request: Request) -> JSONResponse:
    stamp = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S")
    data = export_backup_json(request.app.state.store)
    return JSONResponse(
        content=json.loads(json.dumps(data, ensure_ascii=False)),
        headers={"Content-Disposition": f'attachment; filename="vinyl-backup-{stamp}.json"'},
    )


@router.get("/export/csv")
async def export_csv(request: Request) -> Response:
    stamp = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S")
    csv_text = export_purchases_csv(request.app.state.store)
    return Response(
        content=csv_text,
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="vinyl-purchases-{stamp}.csv"'},
    )


@router.get("/showcase/status")
async def showcase_status(request: Request) -> dict[str, Any]:
    return request.app.state.showcase_exporter.status()


@router.post("/showcase/export")
async def showcase_export(request: Request) -> dict[str, Any]:
    exporter = request.app.state.showcase_exporter
    if not exporter.enabled:
        raise HTTPException(
            status_code=400,
            detail="Static showcase export is not configured (set SHOWCASE_EXPORT_DIR).",
        )
    status = await exporter.export_async()
    if status.get("last_error"):
        raise HTTPException(status_code=500, detail=str(status["last_error"]))
    return status
