from __future__ import annotations

import asyncio
from typing import Literal

from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import FileResponse

from app.models import (
    BackCoverResponse,
    CoverApplyInput,
    CoverAuditInfo,
    CoverCandidate,
    CoverCandidatesResponse,
    CoverOverrideResponse,
    CoverPaletteInfo,
    CoverPaletteResponse,
    CoverUploadInput,
    GatefoldInput,
    GatefoldResponse,
    InnerSleeve,
    InnerSleeveInput,
    MediaArtAIAssistPreviewResponse,
    MediaArtAIAssistRequest,
    MediaArtAIReviewResponse,
    MediaArtAIScanRequest,
    MediaArtAIScanResponse,
    MediaArtAssignment,
    MediaArtAutofitAllInput,
    MediaArtAutofitAllResponse,
    MediaArtAutofitInput,
    MediaArtAutofitResponse,
    MediaArtCircleCoords,
    MediaArtCropInput,
    MediaArtInfo,
    MediaArtOrderInput,
    MediaArtReleaseAIScanStatusResponse,
    MediaArtRescanResponse,
    MediaArtSlotInfo,
    MediaArtSlotsResponse,
    MediaArtStateInput,
    MediaArtStateResponse,
    MediaArtStatusResponse,
    MediaTriageDismissRequest,
    MediaTriageDismissResponse,
    SleevePhotoInput,
    discogs_image_url,
)
from app.services.cover_service import (
    ALLOWED_THUMB_WIDTHS,
    CoverError,
    CoverFetchError,
    audit_release_cover,
    effective_cover_url,
)
from app.services.discogs_client import DiscogsError
from app.services.llm_client import LLM_NOT_CONFIGURED_DETAIL, LLMError, LLMNotConfiguredError
from app.services.media_art import (
    ALLOWED_MEDIA_ART_WIDTHS,
    MediaArtFetchError,
    effective_gatefold,
    media_art_enabled,
    release_inner_sleeves,
    release_media_art_state,
    vinyl_sleeve_count,
)

router = APIRouter(prefix="/covers", tags=["covers"])
PHOTO_LOOKUP_TIMEOUT = 15.0


@router.get("/media-art/status", response_model=MediaArtStatusResponse)
async def get_media_art_status(
    request: Request,
    model: str | None = Query(default=None, max_length=200),
) -> MediaArtStatusResponse:
    try:
        status = request.app.state.media_art_service.get_status(model=model)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return MediaArtStatusResponse(**status)


@router.get("/media-art/ai-review", response_model=MediaArtAIReviewResponse)
async def get_media_art_ai_review(request: Request) -> MediaArtAIReviewResponse:
    return MediaArtAIReviewResponse(**request.app.state.media_art_service.list_ai_review())


@router.post(
    "/media-art/ai-assist/preview",
    response_model=MediaArtAIAssistPreviewResponse,
)
async def preview_media_art_ai_assist(
    payload: MediaArtAIAssistRequest,
    request: Request,
) -> MediaArtAIAssistPreviewResponse:
    service = request.app.state.media_art_service
    try:
        preview = service.preview_ai_assist(
            targets=payload.targets,
            scope=payload.scope,
            model=payload.model,
            preserve_manual=payload.preserve_manual,
            only_gatefold_tagged=payload.only_gatefold_tagged,
            release_ids=payload.release_ids,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return MediaArtAIAssistPreviewResponse(**preview)


@router.post("/media-art/ai-assist", response_model=MediaArtStatusResponse, status_code=202)
async def start_media_art_ai_assist(
    payload: MediaArtAIAssistRequest,
    request: Request,
) -> MediaArtStatusResponse:
    service = request.app.state.media_art_service
    if not service.llm_configured:
        raise HTTPException(
            status_code=503,
            detail=LLM_NOT_CONFIGURED_DETAIL,
        )
    if not request.app.state.discogs_client.is_configured:
        raise HTTPException(status_code=503, detail="Discogs is not configured")
    try:
        started = service.start_ai_assist(
            scope=payload.scope,
            model=payload.model,
            targets=payload.targets,
            preserve_manual=payload.preserve_manual,
            only_gatefold_tagged=payload.only_gatefold_tagged,
            release_ids=payload.release_ids,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except LLMNotConfiguredError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    if not started:
        raise HTTPException(status_code=409, detail="An AI photo scan is already running")
    return MediaArtStatusResponse(**service.get_status(model=payload.model))


@router.post("/media-art/ai-assist/cancel", response_model=MediaArtStatusResponse)
async def cancel_media_art_ai_assist(request: Request) -> MediaArtStatusResponse:
    service = request.app.state.media_art_service
    service.cancel_ai_assist()
    return MediaArtStatusResponse(**service.get_status())


@router.post("/{release_id}/media-art/ai-scan", response_model=MediaArtAIScanResponse)
async def ai_scan_release_media_art(
    release_id: int,
    payload: MediaArtAIScanRequest,
    request: Request,
) -> MediaArtAIScanResponse:
    rel = request.app.state.store.get_release_by_id(release_id)
    if not rel:
        raise HTTPException(status_code=404, detail=f"Release {release_id} not found")
    service = request.app.state.media_art_service
    if not service.llm_configured:
        raise HTTPException(
            status_code=503,
            detail=LLM_NOT_CONFIGURED_DETAIL,
        )
    if not request.app.state.discogs_client.is_configured:
        raise HTTPException(status_code=503, detail="Discogs is not configured")
    try:
        result = await service.ai_scan_release(
            rel,
            model=payload.model,
            targets=payload.targets,
            overwrite_manual=payload.overwrite_manual,
        )
    except LLMNotConfiguredError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except (LLMError, DiscogsError, MediaArtFetchError) as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    return MediaArtAIScanResponse(
        release_id=result["release_id"],
        inner_sleeves=release_inner_sleeves(request.app.state.store, rel),
        media_art=MediaArtInfo(**result["media_art"]) if result["media_art"] else None,
        media_art_hidden=result["media_art_hidden"],
        back_cover_image=result["back_cover_image"],
        back_cover_automatic=result["back_cover_automatic"],
        gatefold_image=result["gatefold_image"],
        gatefold_center_image=result["gatefold_center_image"],
        gatefold_right_image=result["gatefold_right_image"],
        gatefold_panels=result["gatefold_panels"],
        gatefold_automatic=result["gatefold_automatic"],
        model_used=result["model_used"],
        matched_sides=result["matched_sides"],
        back_cover_found=result["back_cover_found"],
        gatefold_found=result["gatefold_found"],
        inner_sleeves_found=result["inner_sleeves_found"],
        scanned_targets=result["scanned_targets"],
        gallery_photo_count=result["gallery_photo_count"],
        media_art_targets=result["media_art_targets"],
    )


@router.post(
    "/{release_id}/media-art/ai-scan/start",
    response_model=MediaArtReleaseAIScanStatusResponse,
    status_code=202,
)
async def start_ai_scan_release_media_art(
    release_id: int,
    payload: MediaArtAIScanRequest,
    request: Request,
) -> MediaArtReleaseAIScanStatusResponse:
    rel = request.app.state.store.get_release_by_id(release_id)
    if not rel:
        raise HTTPException(status_code=404, detail=f"Release {release_id} not found")
    service = request.app.state.media_art_service
    if not service.llm_configured:
        raise HTTPException(
            status_code=503,
            detail=LLM_NOT_CONFIGURED_DETAIL,
        )
    if not request.app.state.discogs_client.is_configured:
        raise HTTPException(status_code=503, detail="Discogs is not configured")
    try:
        status = service.start_ai_scan_release(
            rel,
            model=payload.model,
            targets=payload.targets,
            overwrite_manual=payload.overwrite_manual,
        )
    except LLMNotConfiguredError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return MediaArtReleaseAIScanStatusResponse(**status)


@router.get(
    "/{release_id}/media-art/ai-scan/status",
    response_model=MediaArtReleaseAIScanStatusResponse,
)
async def get_ai_scan_release_media_art_status(
    release_id: int,
    request: Request,
) -> MediaArtReleaseAIScanStatusResponse:
    if not request.app.state.store.get_release_by_id(release_id):
        raise HTTPException(status_code=404, detail=f"Release {release_id} not found")
    status = request.app.state.media_art_service.get_ai_scan_release_status(release_id)
    return MediaArtReleaseAIScanStatusResponse(**status)


@router.get("/{release_id}/release-images")
async def get_release_images(release_id: int, request: Request) -> list[dict[str, str]]:
    if not request.app.state.store.get_release_by_id(release_id):
        raise HTTPException(status_code=404, detail=f"Release {release_id} not found")
    client = request.app.state.discogs_client
    if not client.is_configured:
        raise HTTPException(status_code=503, detail="Discogs is not configured")
    try:
        # Bound the whole interactive lookup, including queueing and Discogs retry delays.
        release = await asyncio.wait_for(client.get_release(release_id), PHOTO_LOOKUP_TIMEOUT)
    except asyncio.TimeoutError as exc:
        raise HTTPException(status_code=504, detail="Loading Discogs photos timed out.") from exc
    except DiscogsError as exc:
        raise HTTPException(status_code=502, detail="Could not load Discogs photos") from exc

    photos = []
    for image in release.get("images") or []:
        url = discogs_image_url(image.get("uri"))
        if url:
            photos.append({"url": url, "thumbnail": discogs_image_url(image.get("uri150")) or url})
    return photos


@router.put("/{release_id}/back", response_model=BackCoverResponse)
async def set_back_cover(
    release_id: int, payload: SleevePhotoInput, request: Request
) -> BackCoverResponse:
    """Picks the Discogs photo shown when the cover is flipped over, or clears it."""
    store = request.app.state.store
    release = store.get_release_by_id(release_id)
    if not release:
        raise HTTPException(status_code=404, detail=f"Release {release_id} not found")
    store.set_back_cover(release_id, payload.image_url)
    request.app.state.showcase_exporter.schedule_export()
    return BackCoverResponse(
        release_id=release_id,
        back_cover_image=payload.image_url,
        inner_sleeves=release_inner_sleeves(store, release),
    )


@router.put("/{release_id}/gatefold", response_model=GatefoldResponse)
async def set_gatefold_interior(
    release_id: int, payload: GatefoldInput, request: Request
) -> GatefoldResponse:
    store = request.app.state.store
    release = store.get_release_by_id(release_id)
    if not release:
        raise HTTPException(status_code=404, detail=f"Release {release_id} not found")
    store.set_gatefold_interior(
        release_id,
        payload.image_url,
        payload.right_image_url,
        center_image_url=payload.center_image_url,
        panel_count=payload.panel_count,
    )
    request.app.state.showcase_exporter.schedule_export()
    media_row = store.get_media_art(release_id) if media_art_enabled(store) else None
    eff_gf = effective_gatefold(store.get_gatefold_interior(release_id), media_row)
    return GatefoldResponse(
        release_id=release_id,
        gatefold_image=eff_gf.image,
        gatefold_center_image=eff_gf.center_image,
        gatefold_right_image=eff_gf.right_image,
        gatefold_panels=eff_gf.panel_count,
        gatefold_automatic=eff_gf.automatic,
        inner_sleeves=release_inner_sleeves(store, release),
    )


@router.put("/{release_id}/inner-sleeves/{disc}/{face}")
async def set_inner_sleeve(
    release_id: int,
    disc: int,
    face: Literal["front", "back"],
    payload: InnerSleeveInput,
    request: Request,
) -> list[InnerSleeve]:
    store = request.app.state.store
    release = store.get_release_by_id(release_id)
    if not release:
        raise HTTPException(status_code=404, detail=f"Release {release_id} not found")
    if not 1 <= disc <= vinyl_sleeve_count(release, store.get_pressing_override(release_id)):
        raise HTTPException(status_code=422, detail="Choose a vinyl disc on this release")
    if payload.automatic and payload.image_url is not None:
        raise HTTPException(status_code=422, detail="Choose a photo or use automatic detection")
    store.set_inner_sleeve_pick(
        release_id, disc, face, None if payload.automatic else payload.image_url or ""
    )
    request.app.state.showcase_exporter.schedule_export()
    return release_inner_sleeves(store, release)


@router.put("/{release_id}/media-art", response_model=MediaArtStateResponse)
async def set_media_art_state(
    release_id: int, payload: MediaArtStateInput, request: Request
) -> MediaArtStateResponse:
    """Switches one release between its Discogs label, disc and shell photos and drawn art."""
    store = request.app.state.store
    if not store.get_release_by_id(release_id):
        raise HTTPException(status_code=404, detail=f"Release {release_id} not found")
    store.set_media_art_hidden(release_id, payload.hidden)
    request.app.state.showcase_exporter.schedule_export()
    urls, hidden = release_media_art_state(
        store, release_id, media_dir=request.app.state.media_art_service.media_dir
    )
    return MediaArtStateResponse(
        release_id=release_id,
        media_art=MediaArtInfo(**urls) if urls else None,
        media_art_hidden=hidden,
    )


@router.put("/{release_id}/triage-dismiss", response_model=MediaTriageDismissResponse)
async def set_media_triage_dismissal(
    release_id: int,
    payload: MediaTriageDismissRequest,
    request: Request,
) -> MediaTriageDismissResponse:
    """Dismisses or restores specific triage scopes for one release."""
    store = request.app.state.store
    if not store.get_release_by_id(release_id):
        raise HTTPException(status_code=404, detail=f"Release {release_id} not found")
    remaining = store.set_media_triage_dismissed(
        release_id,
        payload.scopes,
        dismissed=payload.dismissed,
        reason=payload.reason,
    )
    return MediaTriageDismissResponse(
        release_id=release_id,
        scopes=remaining,
        triage_dismissals=store.list_media_triage_dismissals(),
    )


@router.post("/{release_id}/media-art/rescan", response_model=MediaArtRescanResponse)
async def rescan_release_media_art(
    release_id: int, request: Request
) -> MediaArtRescanResponse:
    """Forces a fresh free CV detection pass for one release, bypassing cache and manual lock."""
    rel = request.app.state.store.get_release_by_id(release_id)
    if not rel:
        raise HTTPException(status_code=404, detail=f"Release {release_id} not found")
    if not request.app.state.discogs_client.is_configured:
        raise HTTPException(status_code=503, detail="Discogs is not configured")
    try:
        data = await request.app.state.media_art_service.rescan_release(rel)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except (DiscogsError, MediaArtFetchError) as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    return MediaArtRescanResponse(
        release_id=data["release_id"],
        inner_sleeves=release_inner_sleeves(request.app.state.store, rel),
        media_art=MediaArtInfo(**data["media_art"]) if data["media_art"] else None,
        media_art_hidden=data["media_art_hidden"],
        manual=data["manual"],
        slots=[MediaArtSlotInfo(**s) for s in data["slots"]],
    )


@router.post(
    "/{release_id}/media-art/ai-autofit-all", response_model=MediaArtAutofitAllResponse
)
async def ai_autofit_all_media_art_circles(
    release_id: int,
    request: Request,
    payload: MediaArtAutofitAllInput | None = None,
) -> MediaArtAutofitAllResponse:
    """Recalibrates all circular side art slots for a release in one AI Auto-Crop pass."""
    rel = request.app.state.store.get_release_by_id(release_id)
    if not rel:
        raise HTTPException(status_code=404, detail=f"Release {release_id} not found")
    service = request.app.state.media_art_service
    try:
        data = await service.ai_autofit_release(
            rel,
            model=payload.model if payload else None,
        )
    except LLMNotConfiguredError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except (LLMError, DiscogsError, MediaArtFetchError) as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    return MediaArtAutofitAllResponse(
        release_id=data["release_id"],
        media_art=MediaArtInfo(**data["media_art"]) if data["media_art"] else None,
        media_art_hidden=data["media_art_hidden"],
        manual=data["manual"],
        slots=[MediaArtSlotInfo(**s) for s in data["slots"]],
        recalibrated=data["recalibrated"],
        skipped=data["skipped"],
        model_used=data["model_used"],
        model_short_label=data["model_short_label"],
    )


@router.post("/{release_id}/media-art/ai-autofit", response_model=MediaArtAutofitResponse)
async def ai_autofit_media_art_circle(
    release_id: int, payload: MediaArtAutofitInput, request: Request
) -> MediaArtAutofitResponse:
    """Runs a non-destructive 1-pass Vision LLM circle fit plus constrained edge snap."""
    rel = request.app.state.store.get_release_by_id(release_id)
    if not rel:
        raise HTTPException(status_code=404, detail=f"Release {release_id} not found")
    service = request.app.state.media_art_service
    try:
        result = await service.ai_autofit_circle(
            rel,
            source_url=payload.source_url,
            target=payload.target,
            model=payload.model,
        )
    except LLMNotConfiguredError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except (LLMError, MediaArtFetchError) as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    return MediaArtAutofitResponse(
        source_url=result["source_url"],
        target=result["target"],
        model_used=result["model_used"],
        model_short_label=result["model_short_label"],
        raw=MediaArtCircleCoords(**result["raw"]),
        snapped=MediaArtCircleCoords(**result["snapped"]) if result["snapped"] else None,
        recommended=result["recommended"],
        edge_coverage=result["edge_coverage"],
        confidence=result["confidence"],
        note=result["note"],
    )


@router.get("/{release_id}/media-art/slots", response_model=MediaArtSlotsResponse)
async def get_media_art_slots(release_id: int, request: Request) -> MediaArtSlotsResponse:
    """Returns expected disc/side slots along with active artwork URLs and crop provenance."""
    rel = request.app.state.store.get_release_by_id(release_id)
    if not rel:
        raise HTTPException(status_code=404, detail=f"Release {release_id} not found")
    data = request.app.state.media_art_service.get_media_art_slots(rel)
    return MediaArtSlotsResponse(
        release_id=data["release_id"],
        media_art=MediaArtInfo(**data["media_art"]) if data["media_art"] else None,
        media_art_hidden=data["media_art_hidden"],
        manual=data["manual"],
        slots=[MediaArtSlotInfo(**s) for s in data["slots"]],
    )


@router.post("/{release_id}/media-art/crop", response_model=MediaArtSlotsResponse)
async def apply_manual_media_art_crop(
    release_id: int, payload: MediaArtCropInput, request: Request
) -> MediaArtSlotsResponse:
    """Manually crops a Discogs photo as a circle and assigns it to one disc/side slot."""
    rel = request.app.state.store.get_release_by_id(release_id)
    if not rel:
        raise HTTPException(status_code=404, detail=f"Release {release_id} not found")
    service = request.app.state.media_art_service
    try:
        data = await service.apply_manual_crop(
            rel,
            category=payload.category,
            slot=payload.slot,
            source_url=payload.source_url,
            cx=payload.cx,
            cy=payload.cy,
            r=payload.r,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except MediaArtFetchError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    return MediaArtSlotsResponse(
        release_id=data["release_id"],
        media_art=MediaArtInfo(**data["media_art"]) if data["media_art"] else None,
        media_art_hidden=data["media_art_hidden"],
        manual=data["manual"],
        slots=[MediaArtSlotInfo(**s) for s in data["slots"]],
    )


@router.put("/{release_id}/media-art/slot", response_model=MediaArtSlotsResponse)
async def assign_media_art_slot(
    release_id: int, payload: MediaArtAssignment, request: Request
) -> MediaArtSlotsResponse:
    """Pick a cached crop or Discogs photo for one position, or clear it with null."""
    rel = request.app.state.store.get_release_by_id(release_id)
    if not rel:
        raise HTTPException(status_code=404, detail=f"Release {release_id} not found")
    try:
        data = await request.app.state.media_art_service.assign_media_art(
            rel, category=payload.category, slot=payload.slot, image=payload.image
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except MediaArtFetchError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    return MediaArtSlotsResponse(**data)


@router.put("/{release_id}/media-art/order", response_model=MediaArtSlotsResponse)
async def reorder_media_art_slots(
    release_id: int, payload: MediaArtOrderInput, request: Request
) -> MediaArtSlotsResponse:
    """Reorders or clears cached artwork slots in one category."""
    rel = request.app.state.store.get_release_by_id(release_id)
    if not rel:
        raise HTTPException(status_code=404, detail=f"Release {release_id} not found")
    service = request.app.state.media_art_service
    try:
        data = service.reorder_media_art(
            rel,
            category=payload.category,
            order=payload.order,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return MediaArtSlotsResponse(
        release_id=data["release_id"],
        media_art=MediaArtInfo(**data["media_art"]) if data["media_art"] else None,
        media_art_hidden=data["media_art_hidden"],
        manual=data["manual"],
        slots=[MediaArtSlotInfo(**s) for s in data["slots"]],
    )


@router.get("/{release_id}/media-art/{filename}")
async def get_media_art_image(
    release_id: int,
    filename: str,
    request: Request,
    w: int | None = Query(default=None),
) -> FileResponse:
    if w is not None and w not in ALLOWED_MEDIA_ART_WIDTHS:
        raise HTTPException(status_code=400, detail="Unsupported width; allowed: 256, 384")
    prefer_webp = w is not None and "image/webp" in request.headers.get("accept", "").lower()
    found = request.app.state.media_art_service.get_image_path(
        release_id,
        filename,
        width=w,
        prefer_webp=prefer_webp,
    )
    if found is None:
        raise HTTPException(status_code=404, detail="No such media photo")
    path, content_type = found
    headers = {"Cache-Control": "public, max-age=31536000, immutable"}
    if w is not None:
        headers["Vary"] = "Accept"
    return FileResponse(
        str(path),
        media_type=content_type,
        headers=headers,
    )


@router.get("/{release_id}/image")
async def get_cached_cover_image(
    release_id: int,
    request: Request,
    w: int | None = Query(default=None),
) -> FileResponse:
    if w is not None and w not in ALLOWED_THUMB_WIDTHS:
        raise HTTPException(status_code=400, detail="Unsupported width; allowed: 160, 512, 1200")
    prefer_webp = w is not None and "image/webp" in request.headers.get("accept", "").lower()
    service = request.app.state.cover_service
    found = service.get_cached_image_path(release_id, width=w, prefer_webp=prefer_webp)
    if not found:
        raise HTTPException(status_code=404, detail=f"No cached cover for release {release_id}")
    path, content_type = found
    headers = {"Cache-Control": "public, max-age=31536000, immutable"}
    if w is not None:
        headers["Vary"] = "Accept"
    return FileResponse(
        str(path),
        media_type=content_type,
        headers=headers,
    )


@router.get("/{release_id}/palette", response_model=CoverPaletteResponse)
async def get_cover_palette(release_id: int, request: Request) -> CoverPaletteResponse:
    store = request.app.state.store
    service = request.app.state.cover_service
    rel = store.get_release_by_id(release_id)
    if not rel:
        raise HTTPException(status_code=404, detail=f"Release {release_id} not found")
    palette = await service.get_or_extract_palette(rel)
    return CoverPaletteResponse(
        release_id=release_id,
        palette=CoverPaletteInfo(**palette) if palette else None,
    )


@router.get("/{release_id}/candidates", response_model=CoverCandidatesResponse)
async def get_cover_candidates(
    release_id: int,
    request: Request,
    q: str | None = Query(default=None, max_length=200),
) -> CoverCandidatesResponse:
    store = request.app.state.store
    service = request.app.state.cover_service
    rel = store.get_release_by_id(release_id)
    if not rel:
        raise HTTPException(status_code=404, detail=f"Release {release_id} not found")

    override = store.get_cover_override(release_id)
    purchase = store.get_purchase(release_id)
    discogs_cover = rel.get("cover_image") or rel.get("thumb") or None
    current_url, current_source = effective_cover_url(release_id, discogs_cover, override)
    audit = audit_release_cover(rel, override)
    query_used, candidates = await service.search_candidates(rel, query=q, purchase=purchase)

    return CoverCandidatesResponse(
        release_id=release_id,
        query_used=query_used,
        audit=CoverAuditInfo(**audit),
        current_source=current_source,
        current_cover_url=current_url,
        discogs_cover_url=discogs_cover,
        candidates=[CoverCandidate(**c) for c in candidates],
    )


@router.put("/{release_id}", response_model=CoverOverrideResponse)
async def apply_cover_override(
    release_id: int,
    payload: CoverApplyInput,
    request: Request,
) -> CoverOverrideResponse:
    store = request.app.state.store
    service = request.app.state.cover_service
    rel = store.get_release_by_id(release_id)
    if not rel:
        raise HTTPException(status_code=404, detail=f"Release {release_id} not found")

    try:
        override = await service.apply_cover(
            release_id,
            source=payload.source,
            source_url=payload.source_url,
        )
    except CoverError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except CoverFetchError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc

    cover_url, source = effective_cover_url(release_id, rel.get("cover_image"), override)
    audit = audit_release_cover(rel, override)
    request.app.state.showcase_exporter.schedule_export()
    return CoverOverrideResponse(
        release_id=release_id,
        source=source,
        cover_image=cover_url,
        source_url=override.get("source_url"),
        width=override.get("width"),
        height=override.get("height"),
        audit=CoverAuditInfo(**audit),
    )


@router.post("/{release_id}/upload", response_model=CoverOverrideResponse)
async def upload_cover_override(
    release_id: int,
    payload: CoverUploadInput,
    request: Request,
) -> CoverOverrideResponse:
    store = request.app.state.store
    service = request.app.state.cover_service
    rel = store.get_release_by_id(release_id)
    if not rel:
        raise HTTPException(status_code=404, detail=f"Release {release_id} not found")

    try:
        override = service.apply_cover_upload(
            release_id,
            image_data_url=payload.image_data_url,
            filename=payload.filename,
        )
    except CoverError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    cover_url, source = effective_cover_url(release_id, rel.get("cover_image"), override)
    audit = audit_release_cover(rel, override)
    request.app.state.showcase_exporter.schedule_export()
    return CoverOverrideResponse(
        release_id=release_id,
        source=source,
        cover_image=cover_url,
        source_url=override.get("source_url"),
        width=override.get("width"),
        height=override.get("height"),
        audit=CoverAuditInfo(**audit),
    )


@router.delete("/{release_id}", response_model=CoverOverrideResponse)
async def reset_cover_override(
    release_id: int,
    request: Request,
) -> CoverOverrideResponse:
    store = request.app.state.store
    service = request.app.state.cover_service
    rel = store.get_release_by_id(release_id)
    if not rel:
        raise HTTPException(status_code=404, detail=f"Release {release_id} not found")

    service.reset_cover(release_id)
    discogs_cover = rel.get("cover_image") or rel.get("thumb") or None
    audit = audit_release_cover(rel, None)
    request.app.state.showcase_exporter.schedule_export()
    return CoverOverrideResponse(
        release_id=release_id,
        source="discogs",
        cover_image=discogs_cover,
        source_url=discogs_cover,
        width=audit.get("discogs_width"),
        height=audit.get("discogs_height"),
        audit=CoverAuditInfo(**audit),
    )
