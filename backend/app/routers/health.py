from __future__ import annotations

from fastapi import APIRouter, Request

from app.models import HealthResponse

router = APIRouter(tags=["health"])


@router.get("/health", response_model=HealthResponse)
async def health(request: Request) -> HealthResponse:
    store = request.app.state.store
    settings = request.app.state.settings
    sync_service = request.app.state.sync_service
    client = request.app.state.discogs_client
    return HealthResponse(
        status="ok",
        db_ready=True,
        discogs_configured=client.is_configured,
        discogs_username=settings.discogs_username or sync_service.username,
        total_records=store.count_releases(),
        last_sync_at=store.get_last_successful_sync_date(),
    )
