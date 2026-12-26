from __future__ import annotations

import base64
import hashlib
import logging

from fastapi import APIRouter, HTTPException, Query, Request, Response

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
from app.services.llm_client import LLMError, LLMNotConfiguredError
from app.services.note_parser import extract_edition_hint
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

    releases = store.list_releases()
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


@router.get("/{release_id}", response_model=ReleaseDetail)
async def get_release_detail(release_id: int, request: Request) -> ReleaseDetail:
    store = request.app.state.store
    rel = store.get_release_by_id(release_id)
    if not rel:
        raise HTTPException(status_code=404, detail=f"Release {release_id} not found")

    floor = float(store.get_settings().get("price_floor_usd", 2.0))
    purchase = store.get_purchase(release_id)
    last_known = store.get_last_known_prices(floor=floor).get(release_id)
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
    return ReleaseDetail(
        **summary.model_dump(),
        tracklist=attach_previews_to_tracklist(rel.get("tracklist") or [], track_previews),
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
        edition_hint=EditionHint(**edition_hint) if edition_hint else None,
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
    return await get_release_detail(release_id, request)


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
