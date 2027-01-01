from __future__ import annotations

import base64
import hashlib
import logging
import re

from fastapi import APIRouter, HTTPException, Query, Request, Response
from fastapi.concurrency import run_in_threadpool

from app.models import (
    CollectionFacets,
    CollectionResponse,
    CoverAuditInfo,
    CoverPaletteInfo,
    DirectReceiptAttachInput,
    DirectReceiptAttachResponse,
    DiscogsUpdateInput,
    EditionBackfillCandidate,
    EditionBackfillResponse,
    EditionHint,
    MediaArtInfo,
    PressingOverrideInput,
    PressingOverrideRecord,
    PressingOverrideResponse,
    PurchaseInput,
    PurchaseRecord,
    ReleaseDetail,
    ReleaseEditionInput,
    ReleaseEditionRecord,
    ReleaseEditionResponse,
    ReleaseReceiptRecord,
    ReleaseReceiptUpdateInput,
    ReleaseSummary,
    ScreenshotTriageUsage,
    SeriesTag,
)
from app.services.cover_service import audit_release_cover, effective_cover_url
from app.services.discogs_client import DiscogsError
from app.services.llm_client import (
    LLMError,
    LLMNotConfiguredError,
    get_effective_default_llm_model,
)
from app.services.media import shelf_releases
from app.services.media_art import (
    describe_release_ai_targets,
    effective_back_cover,
    effective_gatefold,
    effective_inner_sleeves,
    media_art_enabled,
    release_ai_model,
    release_media_art_state,
    release_media_kind,
    vinyl_sleeve_count,
)
from app.services.note_parser import extract_edition_hint
from app.services.plex_service import plex_release_urls, plex_stream_path
from app.services.preview_service import (
    attach_previews_to_tracklist,
    infer_external_listen_label,
    is_valid_external_listen_url,
)
from app.services.purchase_triage import (
    decode_receipt_data_url_bytes,
    extract_receipt_metadata_from_attachments,
    normalize_iso_date,
)
from app.services.valuation import (
    compute_release_valuation,
    extract_clean_artists,
    extract_format_tags,
)

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/collection", tags=["collection"])


def _plex_urls(store, release_id: int) -> dict[str, str]:
    """The owner always gets Plex links for a matched release."""
    link = store.list_plex_links().get(int(release_id))
    if not link:
        return {}
    server_id = store.get_plex_connection().get("server_id")
    return plex_release_urls(server_id, link["rating_key"]) or {}


def _with_plex_streams(store, release_id: int, tracklist: list) -> list:
    """Point each track the owner's Plex has at the full-song stream."""
    plex_tracks = store.list_plex_tracks(release_id)
    return [
        {**tr, "plex_stream_url": plex_stream_path(release_id, idx)}
        if isinstance(tr, dict) and idx in plex_tracks
        else tr
        for idx, tr in enumerate(tracklist)
    ]


def _series_tag_from_row(row: dict | None) -> SeriesTag | None:
    if not row:
        return None
    raw_name = row.get("series_name")
    if not raw_name or not str(raw_name).strip():
        return None
    return SeriesTag(
        name=str(raw_name).strip(),
        media_type=row.get("media_type") or "other",
        source=row.get("source") or "manual",
        confidence=row.get("confidence") or "high",
    )


def _build_release_summary(
    rel: dict,
    purchase: dict | None,
    last_known_price: float | None,
    floor: float,
    cover_override: dict | None = None,
    receipt_count: int = 0,
    series_row: dict | None = None,
    pressing_override: dict | None = None,
    edition: dict | None = None,
) -> ReleaseSummary:
    purchase_price = (
        float(purchase["price_usd"]) if purchase and purchase.get("price_usd") is not None else None
    )
    val = compute_release_valuation(
        rel.get("lowest_price"),
        last_known_price,
        purchase_price,
        floor=floor,
    )
    track_titles = [
        str(t.get("title", "")).strip() for t in (rel.get("tracklist") or []) if t.get("title")
    ]
    discogs_cover = rel.get("cover_image") or rel.get("thumb") or None
    cover_url, cover_source = effective_cover_url(
        int(rel["release_id"]), discogs_cover, cover_override
    )
    thumb_url = cover_url if cover_override else rel.get("thumb")
    audit = audit_release_cover(rel, cover_override)
    return ReleaseSummary(
        instance_id=rel["instance_id"],
        release_id=rel["release_id"],
        folder_id=rel["folder_id"],
        date_added=rel.get("date_added"),
        rating=int(rel.get("rating") or 0),
        title=rel["title"],
        artists=rel.get("artists") or [],
        year=rel.get("year"),
        genres=rel.get("genres") or [],
        styles=rel.get("styles") or [],
        labels=rel.get("labels") or [],
        formats=rel.get("formats") or [],
        cover_image=cover_url,
        thumb=thumb_url,
        cover_source=cover_source,
        discogs_cover_image=discogs_cover,
        cover_audit=CoverAuditInfo(**audit),
        master_id=rel.get("master_id"),
        media_condition=rel.get("media_condition"),
        sleeve_condition=rel.get("sleeve_condition"),
        notes_text=rel.get("notes_text"),
        lowest_price=rel.get("lowest_price"),
        num_for_sale=rel.get("num_for_sale"),
        price_updated_at=rel.get("price_updated_at"),
        track_titles=track_titles,
        purchase=PurchaseRecord(**purchase) if purchase else None,
        receipt_count=receipt_count,
        series=_series_tag_from_row(series_row),
        pressing_override=(
            PressingOverrideRecord(**pressing_override) if pressing_override else None
        ),
        edition=ReleaseEditionRecord(**edition) if edition else None,
        valuation=val.to_dict(),
    )


@router.get("", response_model=CollectionResponse)
async def list_collection(request: Request) -> CollectionResponse:
    store = request.app.state.store
    app_settings = store.get_settings()
    floor = float(app_settings.get("price_floor_usd", 2.0))

    releases = shelf_releases(
        store.list_releases(),
        show_non_vinyl=bool(app_settings.get("show_non_vinyl")),
    )
    purchases = store.list_purchases()
    last_known = store.get_last_known_prices(floor=floor)
    cover_overrides = store.list_cover_overrides()
    pressing_overrides = store.list_pressing_overrides()
    editions = store.list_release_editions()
    receipt_counts = store.get_receipt_counts()
    series_map = store.list_release_series()

    items: list[ReleaseSummary] = []
    genres: set[str] = set()
    styles: set[str] = set()
    formats: set[str] = set()
    retailers: set[str] = set()
    artists_by_lower: dict[str, str] = {}
    artist_names: set[str] = set()
    series_names: set[str] = set()

    for rel in releases:
        rid = int(rel["release_id"])
        purchase = purchases.get(rid)
        series_row = series_map.get(rid)
        items.append(
            _build_release_summary(
                rel,
                purchase,
                last_known.get(rid),
                floor,
                cover_override=cover_overrides.get(rid),
                receipt_count=receipt_counts.get(rid, 0),
                series_row=series_row,
                pressing_override=pressing_overrides.get(rid),
                edition=editions.get(rid),
            )
        )
        genres.update(rel.get("genres") or [])
        styles.update(rel.get("styles") or [])
        formats.update(extract_format_tags(rel.get("formats") or []))
        for artist in extract_clean_artists(rel.get("artists") or []):
            artists_by_lower.setdefault(artist.casefold(), artist)
            artist_names.add(artist)
        if series_row and series_row.get("series_name"):
            s_name = str(series_row["series_name"]).strip()
            if s_name:
                series_names.add(s_name)
        if purchase and purchase.get("retailer"):
            retailers.add(str(purchase["retailer"]))

    facets = CollectionFacets(
        genres=sorted(genres),
        styles=sorted(styles),
        retailers=sorted(retailers),
        formats=sorted(formats),
        artists=sorted(artists_by_lower.values(), key=str.casefold),
        series=sorted(series_names, key=str.casefold),
        folders=store.list_folders(),
        fields=store.list_fields(),
    )
    return CollectionResponse(
        items=items,
        facets=facets,
        total=len(items),
        price_floor_usd=floor,
        artist_sort_names={
            name: sort_name
            for name, sort_name in store.get_artist_sort_names().items()
            if name in artist_names
        },
        artist_websites={
            name: url
            for name, url in store.get_artist_websites().items()
            if name in artist_names
        },
    )


@router.post("/editions/backfill", response_model=EditionBackfillResponse)
async def backfill_release_editions(
    request: Request,
    dry_run: bool = Query(default=True),
) -> EditionBackfillResponse:
    store = request.app.state.store
    releases = store.list_releases()
    purchases = store.list_purchases()
    existing_editions = store.list_release_editions()

    seen_ids: set[int] = set()
    scanned = 0
    candidates: list[EditionBackfillCandidate] = []
    applied = 0

    for rel in releases:
        rid = int(rel["release_id"])
        if rid in seen_ids:
            continue
        seen_ids.add(rid)
        if rid in existing_editions:
            continue
        scanned += 1
        purchase = purchases.get(rid)
        hint = extract_edition_hint(
            rel.get("notes_text"),
            purchase.get("notes") if purchase else None,
            rel.get("formats"),
        )
        if not hint:
            continue
        candidates.append(
            EditionBackfillCandidate(
                release_id=rid,
                title=str(rel.get("title") or ""),
                edition_number=hint["edition_number"],
                edition_total=hint["edition_total"],
                source=hint["source"],
                matched_text=hint["matched_text"],
            )
        )
        if not dry_run:
            store.upsert_release_edition(
                rid,
                edition_number=hint["edition_number"],
                edition_total=hint["edition_total"],
                edition_note=None,
            )
            applied += 1

    if not dry_run and applied > 0:
        request.app.state.showcase_exporter.schedule_export()

    return EditionBackfillResponse(
        dry_run=dry_run,
        scanned=scanned,
        matched=len(candidates),
        applied=applied,
        candidates=candidates,
    )


_DISCOGS_RELEASE_URL_RE = re.compile(
    r"^(?:https?://)?(?:www\.)?discogs\.com/(?:[a-z]{2}/)?(?:sell/)?release/(\d+)(?:[-/?#].*)?$",
    re.IGNORECASE,
)
_DISCOGS_MASTER_URL_RE = re.compile(
    r"^(?:https?://)?(?:www\.)?discogs\.com/(?:[a-z]{2}/)?master/(\d+)(?:[-/?#].*)?$",
    re.IGNORECASE,
)
_DISCOGS_BARE_RELEASE_RE = re.compile(r"^(?:\[r(\d+)\]|r(\d+)|(\d+))$", re.IGNORECASE)
_DISCOGS_BARE_MASTER_RE = re.compile(r"^(?:\[m(\d+)\]|m(\d+))$", re.IGNORECASE)


def _parse_discogs_ref(raw: str) -> tuple[str, int] | None:
    text = raw.strip()
    if not text:
        return None
    for kind, pattern in (
        ("release", _DISCOGS_RELEASE_URL_RE),
        ("master", _DISCOGS_MASTER_URL_RE),
        ("release", _DISCOGS_BARE_RELEASE_RE),
        ("master", _DISCOGS_BARE_MASTER_RE),
    ):
        match = pattern.match(text)
        if not match:
            continue
        id_str = next((g for g in match.groups() if g), "")
        if not id_str:
            return None
        parsed_id = int(id_str)
        return (kind, parsed_id) if parsed_id > 0 else None
    return None


def _safe_http_image_url(value: object) -> str | None:
    if not isinstance(value, str):
        return None
    cleaned = value.strip()
    if not cleaned or any(ord(ch) < 32 or ord(ch) == 127 or ch.isspace() for ch in cleaned):
        return None
    if cleaned.startswith(("https://", "http://")):
        return cleaned
    return None


def _extract_discogs_cover(details: dict) -> tuple[str | None, str | None]:
    images = [img for img in (details.get("images") or []) if isinstance(img, dict)]
    primary_uri: str | None = None
    fallback_uri: str | None = None
    fallback_uri150: str | None = None
    for img in images:
        uri = _safe_http_image_url(img.get("uri"))
        uri150 = _safe_http_image_url(img.get("uri150"))
        if img.get("type") == "primary" and uri and primary_uri is None:
            primary_uri = uri
        if uri and fallback_uri is None:
            fallback_uri = uri
        if uri150 and fallback_uri150 is None:
            fallback_uri150 = uri150
    raw_thumb = _safe_http_image_url(details.get("thumb"))
    cover_image = primary_uri or fallback_uri or fallback_uri150 or raw_thumb
    thumb = raw_thumb or fallback_uri150 or cover_image
    return cover_image, thumb


@router.get("/sandbox/discogs", response_model=ReleaseDetail)
async def lookup_sandbox_discogs_release(
    request: Request,
    ref: str = Query(..., min_length=1, max_length=500),
) -> ReleaseDetail:
    parsed = _parse_discogs_ref(ref)
    if parsed is None:
        raise HTTPException(
            status_code=422,
            detail="Enter a Discogs release/master URL or numeric release ID",
        )
    kind, ref_id = parsed

    client = request.app.state.discogs_client
    if not client.is_configured:
        raise HTTPException(status_code=503, detail="Discogs token is not configured")

    try:
        target_release_id = ref_id
        if kind == "master":
            master = await client.get_master(ref_id)
            main_release = master.get("main_release") if isinstance(master, dict) else None
            if (
                not isinstance(main_release, int)
                or isinstance(main_release, bool)
                or main_release <= 0
            ):
                raise HTTPException(
                    status_code=404,
                    detail=f"Discogs master {ref_id} has no main release",
                )
            target_release_id = main_release
        details = await client.get_release(target_release_id)
    except DiscogsError as exc:
        if exc.status_code == 404:
            status = 404
        elif exc.status_code in (429, 503):
            status = exc.status_code
        else:
            status = 502
        raise HTTPException(status_code=status, detail=str(exc)) from exc

    if not isinstance(details, dict):
        raise HTTPException(status_code=502, detail="Unexpected response from Discogs")

    raw_id = details.get("id")
    rid = (
        raw_id
        if isinstance(raw_id, int) and not isinstance(raw_id, bool) and raw_id > 0
        else target_release_id
    )
    cover_image, thumb = _extract_discogs_cover(details)
    artists = [
        str(a.get("name", "")).strip()
        for a in (details.get("artists") or [])
        if isinstance(a, dict) and str(a.get("name", "")).strip()
    ]
    labels = [
        {
            "name": str(lb.get("name", "")).strip(),
            "catno": str(lb.get("catno") or "").strip() or None,
        }
        for lb in (details.get("labels") or [])
        if isinstance(lb, dict) and str(lb.get("name", "")).strip()
    ]
    formats = [
        {
            "name": str(f.get("name")).strip() if f.get("name") else None,
            "qty": str(f.get("qty")) if f.get("qty") is not None else None,
            "text": str(f.get("text")) if f.get("text") is not None else None,
            "descriptions": [str(d) for d in (f.get("descriptions") or []) if d is not None],
        }
        for f in (details.get("formats") or [])
        if isinstance(f, dict)
    ]
    tracklist = [
        {
            "position": str(t.get("position") or ""),
            "title": str(t.get("title") or ""),
            "duration": str(t.get("duration") or ""),
            "type": str(t.get("type_") or "track"),
        }
        for t in (details.get("tracklist") or [])
        if isinstance(t, dict)
    ]
    track_titles = [t["title"].strip() for t in tracklist if t["title"].strip()]
    identifiers = [
        {"type": str(i.get("type") or ""), "value": str(i.get("value") or "")}
        for i in (details.get("identifiers") or [])
        if isinstance(i, dict)
    ]
    community_raw = details.get("community")
    rating_raw = community_raw.get("rating") if isinstance(community_raw, dict) else None
    community = {
        "have": community_raw.get("have") if isinstance(community_raw, dict) else None,
        "want": community_raw.get("want") if isinstance(community_raw, dict) else None,
        "rating": rating_raw.get("average") if isinstance(rating_raw, dict) else None,
    }
    videos = [
        {"title": str(v.get("title") or ""), "url": str(v.get("uri") or "")}
        for v in (details.get("videos") or [])
        if isinstance(v, dict)
    ]

    raw_lowest = details.get("lowest_price")
    lowest_price = (
        float(raw_lowest)
        if isinstance(raw_lowest, (int, float)) and not isinstance(raw_lowest, bool)
        else None
    )
    raw_for_sale = details.get("num_for_sale")
    num_for_sale = (
        int(raw_for_sale)
        if isinstance(raw_for_sale, int) and not isinstance(raw_for_sale, bool)
        else None
    )
    raw_year = details.get("year")
    year = (
        int(raw_year)
        if isinstance(raw_year, int) and not isinstance(raw_year, bool) and raw_year > 0
        else None
    )
    raw_master = details.get("master_id")
    master_id = (
        int(raw_master)
        if isinstance(raw_master, int) and not isinstance(raw_master, bool) and raw_master > 0
        else None
    )

    floor = float(request.app.state.store.get_settings().get("price_floor_usd", 2.0))
    valuation = compute_release_valuation(lowest_price, None, None, floor=floor)

    return ReleaseDetail(
        instance_id=rid,
        release_id=rid,
        folder_id=0,
        date_added=None,
        rating=0,
        title=str(details.get("title") or f"Discogs Release {rid}"),
        artists=artists,
        year=year,
        genres=[str(g) for g in (details.get("genres") or []) if g],
        styles=[str(s) for s in (details.get("styles") or []) if s],
        labels=labels,
        formats=formats,
        cover_image=cover_image,
        thumb=thumb,
        cover_source="discogs",
        discogs_cover_image=cover_image,
        master_id=master_id,
        lowest_price=lowest_price,
        num_for_sale=num_for_sale,
        track_titles=track_titles,
        tracklist=tracklist,
        identifiers=identifiers,
        community=community,
        videos=videos,
        valuation=valuation.to_dict(),
        price_history=[],
        receipts=[],
    )


@router.get("/{release_id}", response_model=ReleaseDetail)
def get_release_detail(release_id: int, request: Request) -> ReleaseDetail:
    store = request.app.state.store
    rel = store.get_release_by_id(release_id)
    if not rel:
        raise HTTPException(status_code=404, detail=f"Release {release_id} not found")

    floor = float(store.get_settings().get("price_floor_usd", 2.0))
    purchase = store.get_purchase(release_id)
    last_known = store.get_last_known_prices(floor=floor, release_id=release_id).get(release_id)
    cover_override = store.get_cover_override(release_id)
    pressing_override = store.get_pressing_override(release_id)
    edition = store.get_release_edition(release_id)
    edition_hint = (
        None
        if edition
        else extract_edition_hint(
            rel.get("notes_text"),
            purchase.get("notes") if purchase else None,
            rel.get("formats"),
        )
    )
    receipts = [
        {
            "id": int(r["id"]),
            "release_id": int(r["release_id"]),
            "receipt_id": int(r["receipt_id"]),
            "filename": r["filename"],
            "content_type": r["content_type"],
            "byte_size": int(r["byte_size"]),
            "file_url": f"/api/receipts/{int(r['receipt_id'])}/file",
            "purchase_date": r.get("purchase_date"),
            "order_number": r.get("order_number"),
            "retailer_detected": r.get("retailer_detected"),
            "currency": r.get("currency"),
            "item_price": r.get("item_price"),
            "shipping_cost": r.get("shipping_cost"),
            "tax_amount": r.get("tax_amount"),
            "order_total": r.get("order_total"),
            "confidence": r.get("confidence") or "medium",
            "evidence": r.get("evidence") or "",
            "created_at": str(r["created_at"]),
            "updated_at": str(r["updated_at"]),
        }
        for r in store.list_release_receipts(release_id)
    ]
    summary = _build_release_summary(
        rel,
        purchase,
        last_known,
        floor,
        cover_override=cover_override,
        receipt_count=len(receipts),
        series_row=store.get_release_series(release_id),
        pressing_override=pressing_override,
        edition=edition,
    )
    history = [
        {
            "snapshot_date": s["snapshot_date"],
            "lowest_price": s["lowest_price"],
            "num_for_sale": s["num_for_sale"],
            "source": s.get("source") or "discogs",
        }
        for s in store.list_price_snapshots(release_id=release_id)
    ]

    cached_palette = store.get_cover_palette(release_id)
    cover_palette = (
        CoverPaletteInfo(
            primary=cached_palette["primary"],
            secondary=cached_palette["secondary"],
            accent=cached_palette["accent"],
            is_monochrome=cached_palette["is_monochrome"],
        )
        if cached_palette
        and summary.cover_image
        and cached_palette["source_key"] == summary.cover_image
        else None
    )

    track_previews = store.get_release_track_previews(release_id)
    preview_meta = store.get_release_preview_meta(release_id)
    raw_ext_url = preview_meta.get("external_listen_url") if preview_meta else None
    ext_url = (
        str(raw_ext_url).strip()
        if is_valid_external_listen_url(raw_ext_url)
        else None
    )
    raw_ext_label = preview_meta.get("external_listen_label") if preview_meta else None
    ext_label = (
        (str(raw_ext_label).strip() or infer_external_listen_label(ext_url))
        if ext_url
        else None
    )
    media_art, media_art_hidden = release_media_art_state(
        store, release_id, media_dir=request.app.state.media_art_service.media_dir
    )
    media_enabled = media_art_enabled(store)
    media_row = store.get_media_art(release_id) if media_enabled else None
    media_art_ai_model = release_ai_model(media_row) if media_row else None
    back_pick = store.get_back_cover(release_id)
    gf_pick = store.get_gatefold_interior(release_id)
    inner_picks = store.list_inner_sleeve_picks(release_id).get(release_id, {})
    back_cover, back_cover_automatic = effective_back_cover(
        back_pick,
        media_row,
    )
    eff_gf = effective_gatefold(
        gf_pick,
        media_row,
    )
    media_art_targets = (
        describe_release_ai_targets(
            rel,
            media_row,
            back_pick=back_pick,
            gatefold_pick=gf_pick,
            inner_picks=inner_picks,
            pressing_override=pressing_override,
            media_dir=request.app.state.media_art_service.media_dir,
        )
        if media_enabled and release_media_kind(rel.get("formats")) is not None
        else None
    )
    return ReleaseDetail(
        **summary.model_dump(),
        gatefold_image=eff_gf.image,
        gatefold_center_image=eff_gf.center_image,
        gatefold_right_image=eff_gf.right_image,
        gatefold_panels=eff_gf.panel_count,
        gatefold_automatic=eff_gf.automatic,
        inner_sleeves=effective_inner_sleeves(
            vinyl_sleeve_count(rel, pressing_override),
            inner_picks,
            media_row,
            jacket_back=back_cover,
            gatefold_urls=eff_gf.urls(),
        ),
        tracklist=attach_previews_to_tracklist(
            _with_plex_streams(store, release_id, rel.get("tracklist") or []), track_previews
        ),
        identifiers=rel.get("identifiers") or [],
        community=rel.get("community") or {},
        videos=rel.get("videos") or [],
        details_fetched_at=rel.get("details_fetched_at"),
        synced_at=rel.get("synced_at"),
        price_history=history,
        receipts=receipts,
        cover_palette=cover_palette,
        external_listen_url=ext_url,
        external_listen_label=ext_label,
        **_plex_urls(store, release_id),
        edition_hint=EditionHint(**edition_hint) if edition_hint else None,
        media_art=MediaArtInfo(**media_art) if media_art else None,
        media_art_hidden=media_art_hidden,
        media_art_ai_model=media_art_ai_model,
        media_art_targets=media_art_targets,
        back_cover_image=back_cover,
        back_cover_automatic=back_cover_automatic,
    )


@router.patch("/{release_id}/discogs", response_model=ReleaseDetail)
async def update_release_discogs(
    release_id: int,
    payload: DiscogsUpdateInput,
    request: Request,
) -> ReleaseDetail:
    store = request.app.state.store
    client = request.app.state.discogs_client
    sync_service = request.app.state.sync_service

    rel = store.get_release_by_id(release_id)
    if not rel:
        raise HTTPException(status_code=404, detail=f"Release {release_id} not found")
    if not client.is_configured:
        raise HTTPException(status_code=503, detail="Discogs token is not configured")

    try:
        username = await sync_service.resolve_username()
    except DiscogsError as exc:
        status = 502 if exc.status_code is None or exc.status_code >= 500 else exc.status_code
        raise HTTPException(status_code=status, detail=str(exc)) from exc

    current_folder = int(rel["folder_id"])
    instance_id = int(rel["instance_id"])
    target_folder = int(payload.folder_id) if payload.folder_id is not None else current_folder

    try:
        # 1. Update rating / folder on Discogs first
        rating_arg = payload.rating if payload.rating is not None else None
        new_folder_arg = (
            target_folder
            if (payload.folder_id is not None and target_folder != current_folder)
            else None
        )
        if rating_arg is not None or new_folder_arg is not None:
            await client.update_instance(
                username,
                current_folder,
                release_id,
                instance_id,
                rating=rating_arg,
                new_folder_id=new_folder_arg,
            )

        # 2. Update custom fields (1=Media, 2=Sleeve, 3=Notes) using effective folder_id
        effective_folder = target_folder
        if payload.media_condition is not None:
            await client.update_custom_field(
                username,
                effective_folder,
                release_id,
                instance_id,
                1,
                payload.media_condition.strip(),
            )
        if payload.sleeve_condition is not None:
            await client.update_custom_field(
                username,
                effective_folder,
                release_id,
                instance_id,
                2,
                payload.sleeve_condition.strip(),
            )
        if payload.notes_text is not None:
            await client.update_custom_field(
                username, effective_folder, release_id, instance_id, 3, payload.notes_text.strip()
            )
    except DiscogsError as exc:
        status = 502 if exc.status_code is None or exc.status_code >= 500 else exc.status_code
        raise HTTPException(status_code=status, detail=str(exc)) from exc

    # 3. Persist locally only after Discogs succeeds
    store.update_release_discogs_fields(
        instance_id,
        rating=payload.rating,
        folder_id=payload.folder_id,
        media_condition=payload.media_condition,
        sleeve_condition=payload.sleeve_condition,
        notes_text=payload.notes_text,
    )
    return await run_in_threadpool(get_release_detail, release_id, request)


@router.delete("/{release_id}", status_code=204)
async def delete_release(
    release_id: int,
    request: Request,
    delete_purchase: bool = Query(default=False),
) -> Response:
    store = request.app.state.store
    client = request.app.state.discogs_client
    sync_service = request.app.state.sync_service

    rel = store.get_release_by_id(release_id)
    if not rel:
        raise HTTPException(status_code=404, detail=f"Release {release_id} not found")
    if not client.is_configured:
        raise HTTPException(status_code=503, detail="Discogs token is not configured")

    try:
        username = await sync_service.resolve_username()
        await client.delete_instance(
            username,
            int(rel["folder_id"]),
            release_id,
            int(rel["instance_id"]),
        )
    except DiscogsError as exc:
        status = 502 if exc.status_code is None or exc.status_code >= 500 else exc.status_code
        raise HTTPException(status_code=status, detail=str(exc)) from exc

    store.delete_release_by_instance(int(rel["instance_id"]))
    if delete_purchase:
        store.delete_purchase(release_id)
    request.app.state.showcase_exporter.schedule_export()
    return Response(status_code=204)


@router.put("/{release_id}/purchase", response_model=PurchaseRecord)
async def upsert_purchase(
    release_id: int,
    payload: PurchaseInput,
    request: Request,
) -> PurchaseRecord:
    store = request.app.state.store
    if not store.get_release_by_id(release_id):
        raise HTTPException(status_code=404, detail=f"Release {release_id} not found in collection")
    saved = store.upsert_purchase(
        release_id,
        price_usd=payload.price_usd,
        retailer=payload.retailer,
        purchase_date=payload.purchase_date,
        currency=payload.currency,
        original_amount=payload.original_amount,
        notes=payload.notes,
        no_receipt=payload.no_receipt,
    )
    return PurchaseRecord(**saved)


@router.delete("/{release_id}/purchase", status_code=204)
async def delete_purchase(release_id: int, request: Request) -> Response:
    store = request.app.state.store
    removed = store.delete_purchase(release_id)
    if not removed:
        raise HTTPException(
            status_code=404, detail=f"No purchase entry found for release {release_id}"
        )
    return Response(status_code=204)


@router.get("/{release_id}/pressing", response_model=PressingOverrideResponse)
async def get_pressing_override(release_id: int, request: Request) -> PressingOverrideResponse:
    store = request.app.state.store
    if not store.get_release_by_id(release_id):
        raise HTTPException(status_code=404, detail=f"Release {release_id} not found")
    row = store.get_pressing_override(release_id)
    return PressingOverrideResponse(
        release_id=release_id,
        override=PressingOverrideRecord(**row) if row else None,
    )


@router.put("/{release_id}/pressing", response_model=PressingOverrideResponse)
async def upsert_pressing_override(
    release_id: int,
    payload: PressingOverrideInput,
    request: Request,
) -> PressingOverrideResponse:
    store = request.app.state.store
    if not store.get_release_by_id(release_id):
        raise HTTPException(status_code=404, detail=f"Release {release_id} not found")
    discs = [{**d.model_dump(), "label": d.label.strip()} for d in payload.discs]
    saved = store.upsert_pressing_override(release_id, payload.packaging, discs)
    request.app.state.showcase_exporter.schedule_export()
    return PressingOverrideResponse(
        release_id=release_id,
        override=PressingOverrideRecord(**saved),
    )


@router.delete("/{release_id}/pressing", response_model=PressingOverrideResponse)
async def delete_pressing_override(
    release_id: int,
    request: Request,
) -> PressingOverrideResponse:
    store = request.app.state.store
    if not store.get_release_by_id(release_id):
        raise HTTPException(status_code=404, detail=f"Release {release_id} not found")
    store.delete_pressing_override(release_id)
    request.app.state.showcase_exporter.schedule_export()
    return PressingOverrideResponse(release_id=release_id, override=None)


@router.get("/{release_id}/edition", response_model=ReleaseEditionResponse)
async def get_release_edition(release_id: int, request: Request) -> ReleaseEditionResponse:
    store = request.app.state.store
    if not store.get_release_by_id(release_id):
        raise HTTPException(status_code=404, detail=f"Release {release_id} not found")
    row = store.get_release_edition(release_id)
    return ReleaseEditionResponse(
        release_id=release_id,
        edition=ReleaseEditionRecord(**row) if row else None,
    )


@router.put("/{release_id}/edition", response_model=ReleaseEditionResponse)
async def upsert_release_edition(
    release_id: int,
    payload: ReleaseEditionInput,
    request: Request,
) -> ReleaseEditionResponse:
    store = request.app.state.store
    if not store.get_release_by_id(release_id):
        raise HTTPException(status_code=404, detail=f"Release {release_id} not found")
    saved = store.upsert_release_edition(
        release_id,
        edition_number=payload.edition_number,
        edition_total=payload.edition_total,
        edition_note=payload.edition_note,
    )
    request.app.state.showcase_exporter.schedule_export()
    return ReleaseEditionResponse(
        release_id=release_id,
        edition=ReleaseEditionRecord(**saved),
    )


@router.delete("/{release_id}/edition", response_model=ReleaseEditionResponse)
async def delete_release_edition(
    release_id: int,
    request: Request,
) -> ReleaseEditionResponse:
    store = request.app.state.store
    if not store.get_release_by_id(release_id):
        raise HTTPException(status_code=404, detail=f"Release {release_id} not found")
    store.delete_release_edition(release_id)
    request.app.state.showcase_exporter.schedule_export()
    return ReleaseEditionResponse(release_id=release_id, edition=None)


@router.post(
    "/{release_id}/receipts",
    response_model=DirectReceiptAttachResponse,
    status_code=201,
)
async def attach_release_receipt(
    release_id: int,
    payload: DirectReceiptAttachInput,
    request: Request,
) -> DirectReceiptAttachResponse:
    store = request.app.state.store
    if not store.get_release_by_id(release_id):
        raise HTTPException(status_code=404, detail=f"Release {release_id} not found")

    try:
        raw_bytes, ext, content_type = decode_receipt_data_url_bytes(payload.image_data_url)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    explicit_date: str | None = None
    if payload.purchase_date is not None and payload.purchase_date.strip():
        explicit_date = normalize_iso_date(payload.purchase_date)
        if not explicit_date:
            raise HTTPException(
                status_code=400,
                detail=f"Invalid purchase date: {payload.purchase_date!r}",
            )

    safe_name = (payload.filename or f"receipt.{ext}").strip()[:180] or f"receipt.{ext}"
    digest = hashlib.sha256(raw_bytes).hexdigest()
    receipts_dir = request.app.state.triage_queue.receipts_dir
    receipts_dir.mkdir(parents=True, exist_ok=True)
    local_filename = f"{digest[:16]}.{ext}"
    dest = receipts_dir / local_filename
    if not dest.is_file():
        dest.write_bytes(raw_bytes)

    receipt_row = store.get_or_create_purchase_receipt(
        sha256=digest,
        filename=safe_name,
        content_type=content_type,
        file_ext=ext,
        local_filename=local_filename,
        byte_size=len(raw_bytes),
    )
    receipt_id = int(receipt_row["id"])

    ai_summary: dict | None = None
    ai_extracted = False
    usage_dict: dict | None = None
    llm_client = request.app.state.llm_client
    if payload.extract_ai and llm_client.is_configured:
        norm_url = f"data:{content_type};base64,{base64.b64encode(raw_bytes).decode('ascii')}"
        try:
            ai_res = await extract_receipt_metadata_from_attachments(
                llm_client,
                [(safe_name, norm_url)],
                model=get_effective_default_llm_model(store, llm_client),
            )
            extracted_list = ai_res.get("receipts") or []
            if extracted_list:
                ai_summary = extracted_list[0]
            ai_extracted = True
            usage_dict = ai_res.get("usage")
        except (LLMError, LLMNotConfiguredError, ValueError) as exc:
            logger.warning(
                "Direct receipt AI extraction failed for release %s (%s); saving receipt anyway",
                release_id,
                exc,
            )

    def _pick_str(explicit: str | None, ai_key: str) -> str | None:
        if explicit is not None and explicit.strip():
            return explicit.strip()
        if ai_summary and ai_summary.get(ai_key):
            return str(ai_summary[ai_key]).strip() or None
        return None

    def _pick_num(explicit: float | None, ai_key: str) -> float | None:
        if explicit is not None:
            return round(float(explicit), 2)
        if ai_summary and ai_summary.get(ai_key) is not None:
            return round(float(ai_summary[ai_key]), 2)
        return None

    raw_cur = _pick_str(payload.currency, "currency")
    currency = raw_cur.upper()[:3] if raw_cur else None
    merged_summary = {
        "purchase_date": explicit_date or (ai_summary.get("purchase_date") if ai_summary else None),
        "order_number": _pick_str(payload.order_number, "order_number"),
        "retailer_detected": _pick_str(payload.retailer_detected, "retailer_detected"),
        "currency": currency,
        "item_price": _pick_num(payload.item_price, "item_price"),
        "shipping_cost": _pick_num(payload.shipping_cost, "shipping_cost"),
        "tax_amount": _pick_num(payload.tax_amount, "tax_amount"),
        "order_total": _pick_num(payload.order_total, "order_total"),
        "evidence": (
            payload.evidence.strip()[:240]
            if payload.evidence is not None and payload.evidence.strip()
            else (str(ai_summary.get("evidence") or "")[:80] if ai_summary else "")
        ),
    }

    store.update_receipt_extracted_json(receipt_id, {"receipt_summary": merged_summary})
    store.upsert_release_receipt(
        release_id,
        receipt_id,
        purchase_date=merged_summary["purchase_date"],
        order_number=merged_summary["order_number"],
        retailer_detected=merged_summary["retailer_detected"],
        currency=merged_summary["currency"],
        item_price=merged_summary["item_price"],
        shipping_cost=merged_summary["shipping_cost"],
        tax_amount=merged_summary["tax_amount"],
        order_total=merged_summary["order_total"],
        confidence="medium" if ai_extracted else "high",
        evidence=merged_summary["evidence"] or "Directly attached receipt",
    )

    existing_purchase = store.get_purchase(release_id)
    if existing_purchase and existing_purchase.get("no_receipt"):
        store.upsert_purchase(
            release_id,
            price_usd=float(existing_purchase["price_usd"]),
            retailer=str(existing_purchase["retailer"]),
            purchase_date=existing_purchase.get("purchase_date"),
            currency=str(existing_purchase.get("currency") or "USD"),
            original_amount=existing_purchase.get("original_amount"),
            notes=existing_purchase.get("notes"),
            no_receipt=False,
        )

    fx_rates = store.get_settings().get("fx_rates", {})
    raw_amount = (
        merged_summary["order_total"]
        if merged_summary["order_total"] is not None
        else merged_summary["item_price"]
    )
    cur_code = str(merged_summary["currency"] or "USD").upper()
    rate = float(fx_rates.get(cur_code, 1.0 if cur_code == "USD" else 0.0))
    suggested_price_usd = (
        round(float(raw_amount) * rate, 2) if raw_amount is not None and rate > 0 else None
    )

    saved_row = next(
        (r for r in store.list_release_receipts(release_id) if int(r["receipt_id"]) == receipt_id),
        None,
    )
    if not saved_row:
        raise HTTPException(status_code=500, detail="Failed to load attached receipt")

    record = ReleaseReceiptRecord(
        id=int(saved_row["id"]),
        release_id=int(saved_row["release_id"]),
        receipt_id=int(saved_row["receipt_id"]),
        filename=saved_row["filename"],
        content_type=saved_row["content_type"],
        byte_size=int(saved_row["byte_size"]),
        file_url=f"/api/receipts/{int(saved_row['receipt_id'])}/file",
        purchase_date=saved_row.get("purchase_date"),
        order_number=saved_row.get("order_number"),
        retailer_detected=saved_row.get("retailer_detected"),
        currency=saved_row.get("currency"),
        item_price=saved_row.get("item_price"),
        shipping_cost=saved_row.get("shipping_cost"),
        tax_amount=saved_row.get("tax_amount"),
        order_total=saved_row.get("order_total"),
        confidence=saved_row.get("confidence") or "medium",
        evidence=saved_row.get("evidence") or "",
        created_at=str(saved_row["created_at"]),
        updated_at=str(saved_row["updated_at"]),
    )
    return DirectReceiptAttachResponse(
        receipt=record,
        suggested_price_usd=suggested_price_usd,
        ai_extracted=ai_extracted,
        usage=ScreenshotTriageUsage(**usage_dict) if usage_dict else None,
    )


@router.patch("/{release_id}/receipts/{receipt_id}", response_model=ReleaseReceiptRecord)
async def update_release_receipt(
    release_id: int,
    receipt_id: int,
    payload: ReleaseReceiptUpdateInput,
    request: Request,
) -> ReleaseReceiptRecord:
    updates = {key: getattr(payload, key) for key in payload.model_fields_set}
    if "purchase_date" in updates:
        raw_date = str(updates["purchase_date"] or "").strip()
        if not raw_date:
            updates["purchase_date"] = None
        else:
            norm = normalize_iso_date(raw_date)
            if not norm:
                raise HTTPException(status_code=400, detail=f"Invalid purchase date: {raw_date!r}")
            updates["purchase_date"] = norm
    try:
        row = request.app.state.store.update_release_receipt(release_id, receipt_id, updates)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if not row:
        raise HTTPException(
            status_code=404,
            detail=f"Receipt {receipt_id} is not linked to release {release_id}",
        )
    return ReleaseReceiptRecord(
        id=int(row["id"]),
        release_id=int(row["release_id"]),
        receipt_id=int(row["receipt_id"]),
        filename=row["filename"],
        content_type=row["content_type"],
        byte_size=int(row["byte_size"]),
        file_url=f"/api/receipts/{int(row['receipt_id'])}/file",
        purchase_date=row.get("purchase_date"),
        order_number=row.get("order_number"),
        retailer_detected=row.get("retailer_detected"),
        currency=row.get("currency"),
        item_price=row.get("item_price"),
        shipping_cost=row.get("shipping_cost"),
        tax_amount=row.get("tax_amount"),
        order_total=row.get("order_total"),
        confidence=row.get("confidence") or "medium",
        evidence=row.get("evidence") or "",
        created_at=str(row["created_at"]),
        updated_at=str(row["updated_at"]),
    )


@router.delete("/{release_id}/receipts/{receipt_id}", status_code=204)
async def delete_release_receipt(
    release_id: int,
    receipt_id: int,
    request: Request,
) -> Response:
    from app.services.triage_queue import safe_unlink_in_dir

    removed, orphan_filename = request.app.state.store.delete_release_receipt(
        release_id, receipt_id
    )
    if not removed:
        raise HTTPException(
            status_code=404,
            detail=f"Receipt {receipt_id} is not linked to release {release_id}",
        )
    if orphan_filename:
        safe_unlink_in_dir(request.app.state.triage_queue.receipts_dir, orphan_filename)
    return Response(status_code=204)
