from __future__ import annotations

import httpx
from fastapi import APIRouter, HTTPException, Query, Request

from app.models import (
    ApplyPreviewAlbumInput,
    PreviewSearchResponse,
    PreviewStatusResponse,
    PreviewStorefront,
    ResolvePreviewResponse,
)

router = APIRouter(prefix="/previews", tags=["previews"])


@router.get("/status", response_model=PreviewStatusResponse)
async def get_preview_status(request: Request) -> PreviewStatusResponse:
    return PreviewStatusResponse(**request.app.state.preview_service.get_status())


@router.get("/search", response_model=PreviewSearchResponse)
async def search_preview_albums(
    request: Request,
    q: str = Query(min_length=1, max_length=240),
    storefront: PreviewStorefront = Query(default="us"),
    limit: int = Query(default=8, ge=1, le=15),
) -> PreviewSearchResponse:
    try:
        result = await request.app.state.preview_service.search_albums(
            q,
            storefront=storefront,
            limit=limit,
        )
    except httpx.HTTPError as exc:
        raise HTTPException(status_code=502, detail=f"iTunes search failed: {exc}") from exc
    return PreviewSearchResponse(**result)


@router.post("/backfill", response_model=PreviewStatusResponse, status_code=202)
async def start_preview_backfill(
    request: Request,
    force: bool = Query(default=False, description="Re-check releases that were already scanned"),
) -> PreviewStatusResponse:
    return PreviewStatusResponse(**request.app.state.preview_service.start_backfill(force=force))


@router.get("/{release_id}/tracks", response_model=ResolvePreviewResponse)
async def get_release_preview_tracks(release_id: int, request: Request) -> ResolvePreviewResponse:
    try:
        result = request.app.state.preview_service.get_release_tracks(release_id)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=f"Release {release_id} not found") from exc
    return ResolvePreviewResponse(**result)


@router.post("/{release_id}/resolve", response_model=ResolvePreviewResponse)
async def resolve_release_previews(release_id: int, request: Request) -> ResolvePreviewResponse:
    try:
        result = await request.app.state.preview_service.resolve_release(release_id)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=f"Release {release_id} not found") from exc
    except httpx.HTTPError as exc:
        raise HTTPException(status_code=502, detail=f"iTunes lookup failed: {exc}") from exc
    return ResolvePreviewResponse(**result)


@router.post("/{release_id}/apply-album", response_model=ResolvePreviewResponse)
async def apply_release_preview_album(
    release_id: int,
    payload: ApplyPreviewAlbumInput,
    request: Request,
) -> ResolvePreviewResponse:
    try:
        result = await request.app.state.preview_service.apply_album(
            release_id,
            payload.itunes_collection_id,
            storefront=payload.storefront,
            match_mode=payload.match_mode,
        )
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=f"Release {release_id} not found") from exc
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except httpx.HTTPError as exc:
        raise HTTPException(status_code=502, detail=f"iTunes lookup failed: {exc}") from exc
    return ResolvePreviewResponse(**result)


@router.delete("/{release_id}", response_model=ResolvePreviewResponse)
async def clear_release_previews(release_id: int, request: Request) -> ResolvePreviewResponse:
    try:
        result = request.app.state.preview_service.clear_release_previews(release_id)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=f"Release {release_id} not found") from exc
    return ResolvePreviewResponse(**result)
