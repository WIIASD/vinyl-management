from __future__ import annotations

from fastapi import APIRouter, HTTPException, Query, Request

from app.models import PreviewStatusResponse, ResolvePreviewResponse

router = APIRouter(prefix="/previews", tags=["previews"])


@router.get("/status", response_model=PreviewStatusResponse)
async def get_preview_status(request: Request) -> PreviewStatusResponse:
    return PreviewStatusResponse(**request.app.state.preview_service.get_status())


@router.post("/{release_id}/resolve", response_model=ResolvePreviewResponse)
async def resolve_release_previews(release_id: int, request: Request) -> ResolvePreviewResponse:
    try:
        result = await request.app.state.preview_service.resolve_release(release_id)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=f"Release {release_id} not found") from exc
    return ResolvePreviewResponse(**result)


@router.post("/backfill", response_model=PreviewStatusResponse, status_code=202)
async def start_preview_backfill(
    request: Request,
    force: bool = Query(default=False, description="Re-check releases that were already scanned"),
) -> PreviewStatusResponse:
    return PreviewStatusResponse(**request.app.state.preview_service.start_backfill(force=force))
