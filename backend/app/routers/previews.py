from __future__ import annotations

import httpx
from fastapi import APIRouter, HTTPException, Query, Request

from app.models import (
    AIAssistProgress,
    AIAssistRequest,
    ApplyAIAssistInput,
    ApplyPreviewAlbumInput,
    PreviewSearchResponse,
    PreviewSongSearchResponse,
    PreviewStatusResponse,
    PreviewStorefront,
    PreviewUpgradeExtendedResponse,
    ResolvePreviewResponse,
    SetExternalLinkInput,
    SetTrackPreviewInput,
    SetUnavailableInput,
)
from app.services.llm_client import LLMError, LLMNotConfiguredError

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


@router.get("/search-songs", response_model=PreviewSongSearchResponse)
async def search_preview_songs(
    request: Request,
    q: str = Query(min_length=1, max_length=240),
    storefront: PreviewStorefront = Query(default="us"),
    limit: int = Query(default=8, ge=1, le=15),
) -> PreviewSongSearchResponse:
    try:
        result = await request.app.state.preview_service.search_songs(
            q,
            storefront=storefront,
            limit=limit,
        )
    except httpx.HTTPError as exc:
        raise HTTPException(status_code=502, detail=f"iTunes search failed: {exc}") from exc
    return PreviewSongSearchResponse(**result)


@router.post("/backfill", response_model=PreviewStatusResponse, status_code=202)
async def start_preview_backfill(
    request: Request,
    force: bool = Query(default=False, description="Re-check releases that were already scanned"),
) -> PreviewStatusResponse:
    return PreviewStatusResponse(**request.app.state.preview_service.start_backfill(force=force))


@router.post("/backfill-artists")
async def backfill_preview_matched_artists(request: Request) -> dict[str, int]:
    try:
        return await request.app.state.preview_service.backfill_matched_artists()
    except httpx.HTTPError as exc:
        raise HTTPException(status_code=502, detail=f"iTunes lookup failed: {exc}") from exc


@router.post("/upgrade-extended", response_model=PreviewUpgradeExtendedResponse)
async def upgrade_extended_previews(
    request: Request,
    release_id: int | None = Query(default=None),
) -> PreviewUpgradeExtendedResponse:
    try:
        result = await request.app.state.preview_service.upgrade_extended_previews(
            release_id=release_id
        )
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=f"Release {release_id} not found") from exc
    except httpx.HTTPError as exc:
        raise HTTPException(status_code=502, detail=f"iTunes lookup failed: {exc}") from exc
    return PreviewUpgradeExtendedResponse(**result)


@router.get("/ai-assist/status", response_model=AIAssistProgress)
async def get_ai_assist_status(request: Request) -> AIAssistProgress:
    return AIAssistProgress(**request.app.state.preview_service.get_ai_assist_status())


@router.post("/ai-assist/cancel", response_model=AIAssistProgress)
async def cancel_ai_assist(request: Request) -> AIAssistProgress:
    return AIAssistProgress(**request.app.state.preview_service.cancel_ai_assist())


@router.post("/ai-assist/discard", response_model=AIAssistProgress)
async def discard_ai_assist(request: Request) -> AIAssistProgress:
    return AIAssistProgress(**request.app.state.preview_service.discard_ai_assist_proposal())


@router.post("/{release_id}/ai-assist/apply", response_model=ResolvePreviewResponse)
async def apply_release_ai_assist(
    release_id: int,
    payload: ApplyAIAssistInput,
    request: Request,
) -> ResolvePreviewResponse:
    try:
        result = request.app.state.preview_service.apply_ai_assist_proposal(
            release_id,
            payload.track_indices,
            merge=payload.merge,
        )
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=f"Release {release_id} not found") from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return ResolvePreviewResponse(**result)


@router.post("/{release_id}/unavailable", response_model=ResolvePreviewResponse)
async def set_release_unavailable(
    release_id: int,
    payload: SetUnavailableInput,
    request: Request,
) -> ResolvePreviewResponse:
    try:
        result = request.app.state.preview_service.set_unavailable(
            release_id,
            unavailable=payload.unavailable,
        )
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=f"Release {release_id} not found") from exc
    return ResolvePreviewResponse(**result)


@router.put("/{release_id}/external-link", response_model=ResolvePreviewResponse)
async def set_release_external_link(
    release_id: int,
    payload: SetExternalLinkInput,
    request: Request,
) -> ResolvePreviewResponse:
    try:
        result = request.app.state.preview_service.set_external_link(
            release_id,
            payload.url,
            label=payload.label,
        )
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=f"Release {release_id} not found") from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return ResolvePreviewResponse(**result)


@router.post("/{release_id}/ai-assist", response_model=AIAssistProgress, status_code=202)
async def start_release_ai_assist(
    release_id: int,
    payload: AIAssistRequest,
    request: Request,
) -> AIAssistProgress:
    try:
        result = request.app.state.preview_service.start_ai_assist(
            release_id,
            merge=payload.merge,
            max_itunes_calls=payload.max_itunes_calls,
        )
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=f"Release {release_id} not found") from exc
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    return AIAssistProgress(**result)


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
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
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
            merge=payload.merge,
        )
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=f"Release {release_id} not found") from exc
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except LLMNotConfiguredError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except LLMError as exc:
        raise HTTPException(status_code=502, detail=f"AI matching failed: {exc}") from exc
    except httpx.HTTPError as exc:
        raise HTTPException(status_code=502, detail=f"iTunes lookup failed: {exc}") from exc
    return ResolvePreviewResponse(**result)


@router.put("/{release_id}/tracks/{track_index}", response_model=ResolvePreviewResponse)
async def set_release_track_preview(
    release_id: int,
    track_index: int,
    payload: SetTrackPreviewInput,
    request: Request,
) -> ResolvePreviewResponse:
    try:
        result = request.app.state.preview_service.set_track_preview(
            release_id,
            track_index,
            payload.preview_url,
            itunes_track_id=payload.itunes_track_id,
            matched_title=payload.matched_title,
            matched_artist=payload.matched_artist,
        )
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=f"Release {release_id} not found") from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return ResolvePreviewResponse(**result)


@router.delete("/{release_id}/tracks/{track_index}", response_model=ResolvePreviewResponse)
async def clear_release_track_preview(
    release_id: int,
    track_index: int,
    request: Request,
) -> ResolvePreviewResponse:
    try:
        result = request.app.state.preview_service.clear_track_preview(release_id, track_index)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=f"Release {release_id} not found") from exc
    return ResolvePreviewResponse(**result)


@router.delete("/{release_id}", response_model=ResolvePreviewResponse)
async def clear_release_previews(release_id: int, request: Request) -> ResolvePreviewResponse:
    try:
        result = request.app.state.preview_service.clear_release_previews(release_id)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=f"Release {release_id} not found") from exc
    return ResolvePreviewResponse(**result)
