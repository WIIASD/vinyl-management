from __future__ import annotations

import asyncio
import logging
from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException, Query, Request

from app.models import (
    PortfolioStats,
    YearInVinylNarrative,
    YearInVinylNarrativeRequest,
    YearInVinylResponse,
)
from app.services.cover_service import CoverError, CoverFetchError, effective_cover_url
from app.services.llm_client import (
    LLM_NOT_CONFIGURED_DETAIL,
    LLMError,
    LLMNotConfiguredError,
    get_effective_default_llm_model,
)
from app.services.media import shelf_releases
from app.services.palette import (
    TRUE_PALETTES_CACHE_NAME,
    extract_true_cover_colors,
    load_true_palettes_cache,
    save_true_palettes_cache,
)
from app.services.valuation import compute_portfolio_stats
from app.services.year_in_vinyl import compute_year_in_vinyl, generate_year_narrative

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/stats", tags=["stats"])

_TRUE_PALETTES_CACHE_NAME = TRUE_PALETTES_CACHE_NAME
_load_true_palettes_cache = load_true_palettes_cache
_save_true_palettes_cache = save_true_palettes_cache


def _cache_path(request: Request) -> Path:
    return Path(request.app.state.settings.data_dir) / _TRUE_PALETTES_CACHE_NAME


def _release_source_key(
    rel: dict[str, Any],
    overrides: dict[int, dict[str, Any]],
) -> str | None:
    rid = int(rel["release_id"])
    override = overrides.get(rid)
    discogs_cover = rel.get("cover_image") or rel.get("thumb") or None
    cover_url, _src = effective_cover_url(rid, discogs_cover, override)
    return cover_url


@router.get("", response_model=PortfolioStats)
async def get_stats(
    request: Request,
    limit: int = Query(default=10, ge=1, le=50),
) -> PortfolioStats:
    store = request.app.state.store
    app_settings = store.get_settings()
    floor = float(app_settings.get("price_floor_usd", 2.0))
    stats = compute_portfolio_stats(
        releases=shelf_releases(
            store.list_releases(),
            show_non_vinyl=bool(app_settings.get("show_non_vinyl")),
        ),
        purchases_by_rid=store.list_purchases(),
        last_known_prices=store.get_last_known_prices(floor=floor),
        price_snapshots=store.list_price_snapshots(),
        portfolio_snapshots=store.list_portfolio_snapshots(),
        preorders=store.list_preorders(),
        unassigned=store.list_unassigned(),
        floor=floor,
        limit=limit,
        cover_overrides=store.list_cover_overrides(),
        pressing_overrides=store.list_pressing_overrides(),
        release_editions=store.list_release_editions(),
    )
    return PortfolioStats(**stats)


@router.get("/palettes")
async def get_stats_palettes(request: Request) -> dict[str, dict[str, dict[str, str | bool]]]:
    store = request.app.state.store
    cover_service = request.app.state.cover_service
    path = _cache_path(request)
    cache = _load_true_palettes_cache(path)
    releases = store.list_releases()
    overrides = store.list_cover_overrides()
    source_keys: dict[str, str] = {}
    dirty = False

    for rel in releases:
        rid = int(rel["release_id"])
        rid_str = str(rid)
        source_key = _release_source_key(rel, overrides)
        if not source_key:
            continue
        source_keys[rid_str] = source_key

        existing = cache.get(rid_str)
        if existing and existing.get("source_key") == source_key:
            continue

        cached_img = cover_service.get_cached_image_path(rid)
        if cached_img is None:
            continue
        img_path, _ct = cached_img
        try:
            data = img_path.read_bytes()
        except OSError:
            continue
        extracted = extract_true_cover_colors(data)
        if extracted is None:
            continue
        cache[rid_str] = {"source_key": source_key, **extracted}
        dirty = True

    if dirty:
        _save_true_palettes_cache(path, cache)

    palettes: dict[str, dict[str, str | bool]] = {
        str(rid): {
            "primary": p["primary"],
            "secondary": p["secondary"],
            "accent": p["accent"],
            "is_monochrome": bool(p["is_monochrome"]),
        }
        for rid, p in store.list_cover_palettes().items()
    }

    for rid_str, tp in cache.items():
        expected_key = source_keys.get(rid_str)
        if expected_key is None or tp.get("source_key") != expected_key:
            continue
        entry = palettes.get(rid_str)
        if entry is not None:
            entry["raw_primary"] = str(tp["raw_primary"])
            entry["raw_secondary"] = str(tp["raw_secondary"])
            entry["raw_accent"] = str(tp["raw_accent"])
        else:
            palettes[rid_str] = {
                "primary": str(tp["raw_primary"]),
                "secondary": str(tp["raw_secondary"]),
                "accent": str(tp["raw_accent"]),
                "is_monochrome": bool(tp.get("is_monochrome", False)),
                "raw_primary": str(tp["raw_primary"]),
                "raw_secondary": str(tp["raw_secondary"]),
                "raw_accent": str(tp["raw_accent"]),
            }

    return {"palettes": palettes}


@router.post("/palettes/warm")
async def warm_stats_palettes(request: Request) -> dict[str, int]:
    store = request.app.state.store
    cover_service = request.app.state.cover_service
    path = _cache_path(request)
    cache = _load_true_palettes_cache(path)
    releases = store.list_releases()
    overrides = store.list_cover_overrides()

    pending: list[tuple[int, str, str]] = []
    cached_count = 0

    for rel in releases:
        rid = int(rel["release_id"])
        source_key = _release_source_key(rel, overrides)
        if not source_key:
            continue
        rid_str = str(rid)
        existing = cache.get(rid_str)
        if existing and existing.get("source_key") == source_key:
            cached_count += 1
            continue
        pending.append((rid, rid_str, source_key))

    newly_extracted = 0
    failed = 0
    remote_tasks: list[tuple[str, str]] = []

    for rid, rid_str, source_key in pending:
        cached_img = cover_service.get_cached_image_path(rid)
        if cached_img is None:
            remote_tasks.append((rid_str, source_key))
            continue
        img_path, _ct = cached_img
        try:
            data = img_path.read_bytes()
        except OSError:
            failed += 1
            continue
        extracted = extract_true_cover_colors(data)
        if extracted is None:
            failed += 1
            continue
        cache[rid_str] = {"source_key": source_key, **extracted}
        newly_extracted += 1

    if remote_tasks:
        sem = asyncio.Semaphore(8)

        async def _fetch_one(rid_str: str, url: str) -> tuple[str, str, dict[str, Any] | None]:
            async with sem:
                try:
                    data, _ext, _ct, _w, _h = await cover_service._download_and_inspect(url)
                except (CoverError, CoverFetchError) as exc:
                    logger.info("Warm palette fetch failed for release %s: %s", rid_str, exc)
                    return rid_str, url, None
                except Exception:
                    logger.debug("Unexpected warm palette error for %s", rid_str, exc_info=True)
                    return rid_str, url, None
                return rid_str, url, extract_true_cover_colors(data)

        results = await asyncio.gather(*(_fetch_one(r, u) for r, u in remote_tasks))
        for rid_str, source_key, extracted in results:
            if extracted is None:
                failed += 1
            else:
                cache[rid_str] = {"source_key": source_key, **extracted}
                newly_extracted += 1

    if newly_extracted > 0:
        _save_true_palettes_cache(path, cache)
        request.app.state.showcase_exporter.schedule_export()

    total = cached_count + newly_extracted + failed
    return {
        "total": total,
        "cached": cached_count,
        "newly_extracted": newly_extracted,
        "failed": failed,
    }


def _build_year_in_vinyl_summary(
    request: Request,
    *,
    year: int | None,
    confirmed_only: bool,
) -> dict[str, Any]:
    store = request.app.state.store
    app_settings = store.get_settings()
    floor = float(app_settings.get("price_floor_usd", 2.0))
    path = _cache_path(request)
    true_palettes = _load_true_palettes_cache(path)
    return compute_year_in_vinyl(
        releases=shelf_releases(
            store.list_releases(),
            show_non_vinyl=bool(app_settings.get("show_non_vinyl")),
        ),
        purchases_by_rid=store.list_purchases(),
        last_known_prices=store.get_last_known_prices(floor=floor),
        preorders=store.list_preorders(),
        release_series=store.list_release_series(),
        release_editions=store.list_release_editions(),
        pressing_overrides=store.list_pressing_overrides(),
        cover_overrides=store.list_cover_overrides(),
        cover_palettes=store.list_cover_palettes(),
        true_palettes=true_palettes,
        year=year,
        confirmed_only=confirmed_only,
        floor=floor,
    )


@router.get("/year-in-vinyl", response_model=YearInVinylResponse)
async def get_year_in_vinyl(
    request: Request,
    year: int | None = Query(default=None, ge=1900, le=2100),
    confirmed_only: bool = False,
) -> YearInVinylResponse:
    store = request.app.state.store
    llm_client = request.app.state.llm_client
    summary = _build_year_in_vinyl_summary(request, year=year, confirmed_only=confirmed_only)
    selected_year = summary.get("selected_year")
    narrative_obj: YearInVinylNarrative | None = None
    if selected_year is not None:
        cached = store.get_year_narrative(selected_year, summary["date_mode"])
        if cached is not None:
            narrative_obj = YearInVinylNarrative(
                **cached,
                stale=(cached["fingerprint"] != summary["fingerprint"]),
            )
    return YearInVinylResponse(
        **summary,
        narrative=narrative_obj,
        llm_configured=bool(llm_client.is_configured),
        llm_model=(
            get_effective_default_llm_model(store, llm_client)
            if llm_client.is_configured
            else None
        ),
    )


@router.post("/year-in-vinyl/{year}/narrative", response_model=YearInVinylNarrative)
async def create_year_in_vinyl_narrative(
    year: int,
    payload: YearInVinylNarrativeRequest,
    request: Request,
) -> YearInVinylNarrative:
    if not (1900 <= year <= 2100):
        raise HTTPException(status_code=400, detail="Year must be between 1900 and 2100")

    store = request.app.state.store
    llm_client = request.app.state.llm_client
    if not llm_client.is_configured:
        raise HTTPException(
            status_code=503,
            detail=LLM_NOT_CONFIGURED_DETAIL,
        )

    summary = _build_year_in_vinyl_summary(
        request,
        year=year,
        confirmed_only=payload.confirmed_only,
    )
    if summary["footprint"]["total_records"] == 0:
        raise HTTPException(
            status_code=400,
            detail=f"No records found for {year} in the selected date mode.",
        )

    date_mode = summary["date_mode"]
    cached = store.get_year_narrative(year, date_mode)
    if cached is not None and not payload.force and cached["fingerprint"] == summary["fingerprint"]:
        return YearInVinylNarrative(**cached, stale=False)

    effective_model = get_effective_default_llm_model(store, llm_client)
    try:
        generated = await generate_year_narrative(summary, llm_client, model=effective_model)
    except LLMNotConfiguredError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except LLMError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc

    saved = store.upsert_year_narrative(
        year,
        date_mode,
        fingerprint=summary["fingerprint"],
        headline=generated["headline"],
        summary=generated["summary"],
        highlights=generated["highlights"],
        model=generated["model"],
    )
    exporter = getattr(request.app.state, "showcase_exporter", None)
    if exporter is not None:
        exporter.schedule_export()
    return YearInVinylNarrative(**saved, stale=False)
