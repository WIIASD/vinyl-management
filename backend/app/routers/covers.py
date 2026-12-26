from __future__ import annotations

from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import FileResponse

from app.models import (
    CoverApplyInput,
    CoverAuditInfo,
    CoverCandidate,
    CoverCandidatesResponse,
    CoverOverrideResponse,
    CoverPaletteInfo,
    CoverPaletteResponse,
    CoverUploadInput,
)
from app.services.cover_service import (
    CoverError,
    CoverFetchError,
    audit_release_cover,
    effective_cover_url,
)

router = APIRouter(prefix="/covers", tags=["covers"])


@router.get("/{release_id}/image")
async def get_cached_cover_image(release_id: int, request: Request) -> FileResponse:
    service = request.app.state.cover_service
    found = service.get_cached_image_path(release_id)
    if not found:
        raise HTTPException(status_code=404, detail=f"No cached cover for release {release_id}")
    path, content_type = found
    return FileResponse(
        str(path),
        media_type=content_type,
        headers={"Cache-Control": "public, max-age=31536000, immutable"},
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
