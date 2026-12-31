from __future__ import annotations

from fastapi import APIRouter, HTTPException, Request

from app.models import (
    ReleaseSeriesInput,
    ReleaseSeriesResponse,
    SeriesAutoTagInput,
    SeriesAutoTagResponse,
    SeriesRenameInput,
    SeriesRenameResponse,
    SeriesStatusResponse,
    SeriesTag,
)
from app.services.llm_client import (
    LLM_NOT_CONFIGURED_DETAIL,
    LLMError,
    LLMNotConfiguredError,
    get_effective_default_llm_model,
)
from app.services.series_tagger import auto_tag_collection_series

router = APIRouter(prefix="/series", tags=["series"])


@router.get("/status", response_model=SeriesStatusResponse)
async def get_series_status(request: Request) -> SeriesStatusResponse:
    store = request.app.state.store
    llm_client = request.app.state.llm_client

    unique_ids = {int(rel["release_id"]) for rel in store.list_releases()}
    series_rows = store.list_release_series()

    tagged_count = 0
    standalone_count = 0
    manual_count = 0
    for rid in unique_ids:
        row = series_rows.get(rid)
        if row is None:
            continue
        if str(row.get("source")) == "manual":
            manual_count += 1
        name = row.get("series_name")
        if name and str(name).strip():
            tagged_count += 1
        else:
            standalone_count += 1

    untagged_count = max(0, len(unique_ids) - tagged_count - standalone_count)
    return SeriesStatusResponse(
        llm_configured=llm_client.is_configured,
        llm_model=get_effective_default_llm_model(store, llm_client),
        total_releases=len(unique_ids),
        tagged_count=tagged_count,
        standalone_count=standalone_count,
        untagged_count=untagged_count,
        manual_count=manual_count,
        series=store.list_distinct_series(),
    )


@router.post("/auto-tag", response_model=SeriesAutoTagResponse)
async def trigger_series_auto_tag(
    payload: SeriesAutoTagInput,
    request: Request,
) -> SeriesAutoTagResponse:
    store = request.app.state.store
    llm_client = request.app.state.llm_client

    if not llm_client.is_configured:
        raise HTTPException(
            status_code=503,
            detail=LLM_NOT_CONFIGURED_DETAIL,
        )

    try:
        result = await auto_tag_collection_series(store, llm_client, mode=payload.mode)
    except LLMNotConfiguredError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except LLMError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc

    request.app.state.showcase_exporter.schedule_export()
    return SeriesAutoTagResponse(**result)


@router.put("/releases/{release_id}", response_model=ReleaseSeriesResponse)
async def set_release_series(
    release_id: int,
    payload: ReleaseSeriesInput,
    request: Request,
) -> ReleaseSeriesResponse:
    store = request.app.state.store
    if not store.get_release_by_id(release_id):
        raise HTTPException(status_code=404, detail=f"Release {release_id} not found in collection")

    saved = store.upsert_release_series(
        release_id,
        series_name=payload.series_name,
        media_type=payload.media_type,
        source="manual",
        confidence="high",
    )
    name = saved.get("series_name")
    tag = (
        SeriesTag(
            name=str(name),
            media_type=saved.get("media_type") or "other",
            source=saved.get("source") or "manual",
            confidence=saved.get("confidence") or "high",
        )
        if name
        else None
    )
    request.app.state.showcase_exporter.schedule_export()
    return ReleaseSeriesResponse(release_id=release_id, series=tag)


@router.post("/rename", response_model=SeriesRenameResponse)
async def rename_series(
    payload: SeriesRenameInput,
    request: Request,
) -> SeriesRenameResponse:
    store = request.app.state.store
    old_name = payload.old_name.strip()
    if not old_name:
        raise HTTPException(status_code=400, detail="old_name cannot be empty")
    new_name = payload.new_name.strip()
    updated = store.rename_or_merge_series(
        old_name,
        new_name,
        media_type=payload.media_type,
    )
    if updated == 0:
        raise HTTPException(status_code=404, detail=f"Series {old_name!r} not found")
    request.app.state.showcase_exporter.schedule_export()
    return SeriesRenameResponse(
        old_name=old_name,
        new_name=new_name or None,
        updated=updated,
    )
