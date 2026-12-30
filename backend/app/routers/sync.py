from __future__ import annotations

import json
import re
from datetime import datetime, timezone
from typing import Any

from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import JSONResponse, Response

from app.db import resolve_archive_title
from app.models import (
    AppSettings,
    SettingsUpdate,
    SyncRunRecord,
    SyncStatus,
    SyncTriggerRequest,
)
from app.services.importer import export_backup_json, export_purchases_csv
from app.services.media_art_llm import (
    MEDIA_ART_AI_DEFAULT_MODEL,
    available_media_art_ai_models,
)

router = APIRouter(tags=["sync"])

_TELEGRAM_CHAT_ID_RE = re.compile(r"^-?\d{1,20}$")
_DISCORD_THREAD_ID_RE = re.compile(r"^\d{1,22}$")


def _build_app_settings(request: Request) -> AppSettings:
    store = request.app.state.store
    env_default = request.app.state.settings.showcase_title
    data = store.get_settings()
    data["archive_title"] = resolve_archive_title(store, env_default)
    return AppSettings(**data)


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
        settings=_build_app_settings(request),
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
    return _build_app_settings(request)


@router.patch("/settings", response_model=AppSettings)
async def update_settings(payload: SettingsUpdate, request: Request) -> AppSettings:
    store = request.app.state.store
    env_default = request.app.state.settings.showcase_title
    before_title = resolve_archive_title(store, env_default)
    stored_settings = store.get_settings()
    stored_raw = str(stored_settings.get("archive_title") or "").strip()
    before_non_vinyl = bool(stored_settings.get("show_non_vinyl"))
    before_media_art = bool(stored_settings.get("media_art_enabled", True))
    updates = payload.model_dump(exclude_unset=True)
    if "archive_title" in updates:
        cleaned = " ".join(str(updates["archive_title"] or "").split())[:80]
        default_title = (env_default or "").strip() or "Vinyl Archive"
        if cleaned == default_title and stored_raw == "":
            updates["archive_title"] = ""
        else:
            updates["archive_title"] = cleaned
    if "telegram_chat_id" in updates:
        raw_chat_id = str(updates["telegram_chat_id"] or "").strip()
        if raw_chat_id and not _TELEGRAM_CHAT_ID_RE.match(raw_chat_id):
            raise HTTPException(
                status_code=422,
                detail="telegram_chat_id must be a numeric Telegram chat ID (e.g. -1001234567890)",
            )
        updates["telegram_chat_id"] = raw_chat_id
    if "discord_channel_id" in updates:
        raw_discord_channel_id = str(updates["discord_channel_id"] or "").strip()
        if raw_discord_channel_id and not _DISCORD_THREAD_ID_RE.match(raw_discord_channel_id):
            raise HTTPException(
                status_code=422,
                detail="discord_channel_id must be a numeric Discord channel ID",
            )
        updates["discord_channel_id"] = raw_discord_channel_id
    if "discord_thread_id" in updates:
        raw_discord_thread_id = str(updates["discord_thread_id"] or "").strip()
        if raw_discord_thread_id and not _DISCORD_THREAD_ID_RE.match(raw_discord_thread_id):
            raise HTTPException(
                status_code=422,
                detail="discord_thread_id must be a numeric Discord thread ID",
            )
        updates["discord_thread_id"] = raw_discord_thread_id
    if "media_art_ai_model" in updates:
        raw_model = str(updates["media_art_ai_model"] or "").strip()
        if not raw_model:
            updates["media_art_ai_model"] = MEDIA_ART_AI_DEFAULT_MODEL
        else:
            allowed_models = {
                m["id"] for m in available_media_art_ai_models(request.app.state.settings.llm_model)
            }
            if raw_model not in allowed_models:
                raise HTTPException(
                    status_code=422,
                    detail=f"Unsupported media_art_ai_model: {raw_model}",
                )
            updates["media_art_ai_model"] = raw_model
    store.update_settings(updates)
    after_title = resolve_archive_title(store, env_default)
    after_settings = store.get_settings()
    after_non_vinyl = bool(after_settings.get("show_non_vinyl"))
    after_media_art = bool(after_settings.get("media_art_enabled", True))
    if (
        before_title != after_title
        or before_non_vinyl != after_non_vinyl
        or before_media_art != after_media_art
    ):
        request.app.state.showcase_exporter.schedule_export()
    if after_media_art and not before_media_art and request.app.state.settings.enable_scheduler:
        request.app.state.media_art_service.start_backfill()
    return _build_app_settings(request)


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
