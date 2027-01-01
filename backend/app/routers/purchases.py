from __future__ import annotations

from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from urllib.parse import quote

from fastapi import APIRouter, HTTPException, Query, Request, Response
from fastapi.responses import FileResponse

from app.models import (
    DiscogsReleasePreview,
    DiscogsSearchResult,
    InboxItem,
    PreorderArriveInput,
    PreorderArriveResponse,
    PreorderInput,
    PreorderLinkInput,
    PreorderRecord,
    PreorderUpdate,
    PurchaseRecord,
    ScreenshotTriageInput,
    ScreenshotTriageResponse,
    TriageMatchCreateInput,
    TriageMatchUpdateInput,
    TriagePreorderApplyInput,
    TriagePreorderDraftCreateInput,
    TriagePreorderDraftSplitInput,
    TriagePreorderDraftUpdateInput,
    TriageQueueApplyInput,
    TriageQueueEnqueueInput,
    TriageQueueStateResponse,
    TriageStatusResponse,
    UnassignedAssignInput,
    UnassignedInput,
    UnassignedRecord,
    UnassignedUpdate,
)
from app.routers.collection import _extract_discogs_cover, _parse_discogs_ref
from app.services.cover_service import CoverError, effective_cover_url
from app.services.discogs_client import DiscogsError
from app.services.llm_client import (
    LLM_NOT_CONFIGURED_DETAIL,
    LLMError,
    LLMNotConfiguredError,
    get_effective_default_llm_model,
)
from app.services.note_parser import parse_purchase_note
from app.services.purchase_triage import (
    build_missing_date_candidates,
    extract_purchase_dates_from_screenshot,
    normalize_iso_date,
)
from app.services.triage_queue import safe_unlink_in_dir
from app.services.valuation import extract_clean_artists

router = APIRouter(tags=["purchases"])


def _parse_discogs_release_input(raw: str) -> int:
    text = (raw or "").strip()
    parsed = _parse_discogs_ref(text)
    if parsed is None:
        raise HTTPException(
            status_code=400,
            detail="Enter a valid Discogs release URL or numeric release ID.",
        )
    kind, ref_id = parsed
    if kind == "master":
        raise HTTPException(
            status_code=400,
            detail=(
                "That looks like a Discogs Master release URL — please paste a specific "
                "Release pressing URL or numeric release ID."
            ),
        )
    return ref_id


def _format_summary_from_formats(formats: Any) -> str | None:
    if not isinstance(formats, list):
        return None
    parts: list[str] = []
    for fmt in formats:
        if not isinstance(fmt, dict):
            continue
        name = str(fmt.get("name") or "").strip()
        qty = str(fmt.get("qty") or "").strip()
        if name:
            parts.append(f"{qty}×{name}" if qty and qty != "1" else name)
        descs = fmt.get("descriptions")
        if isinstance(descs, list):
            for d in descs[:2]:
                dt = str(d).strip()
                if dt and dt not in parts:
                    parts.append(dt)
        text = str(fmt.get("text") or "").strip()
        if text and len(parts) < 4 and text not in parts:
            parts.append(text)
    return " · ".join(parts) if parts else None


def _extract_label_catno(labels: Any) -> tuple[str | None, str | None]:
    if not isinstance(labels, list):
        return None, None
    for lbl in labels:
        if not isinstance(lbl, dict):
            continue
        name = str(lbl.get("name") or "").strip() or None
        catno = str(lbl.get("catno") or "").strip() or None
        if name or catno:
            return name, catno
    return None, None


def _preview_from_local_row(
    row: dict[str, Any],
    *,
    in_collection: bool,
    in_wantlist: bool,
) -> DiscogsReleasePreview:
    rid = int(row["release_id"])
    label, catno = _extract_label_catno(row.get("labels"))
    raw_year = row.get("year")
    year = int(raw_year) if isinstance(raw_year, int) and raw_year > 0 else None
    artists = [str(a).strip() for a in (row.get("artists") or []) if str(a).strip()]
    return DiscogsReleasePreview(
        release_id=rid,
        title=str(row.get("title") or f"Release #{rid}"),
        artists=artists,
        year=year,
        thumb=row.get("thumb") or row.get("cover_image") or None,
        cover_image=row.get("cover_image") or row.get("thumb") or None,
        format_summary=_format_summary_from_formats(row.get("formats")),
        catno=catno,
        label=label,
        in_collection=in_collection,
        in_wantlist=in_wantlist,
    )


def _preview_from_discogs_detail(
    details: dict[str, Any],
    release_id: int,
    *,
    in_collection: bool,
    in_wantlist: bool,
) -> DiscogsReleasePreview:
    cover_image, thumb = _extract_discogs_cover(details)
    label, catno = _extract_label_catno(details.get("labels"))
    raw_year = details.get("year")
    year: int | None = None
    if raw_year not in (None, "") and not isinstance(raw_year, bool):
        try:
            parsed_year = int(raw_year)
            if parsed_year > 0:
                year = parsed_year
        except (TypeError, ValueError):
            year = None
    artists = extract_clean_artists(
        [
            a.get("name", "") if isinstance(a, dict) else str(a)
            for a in (details.get("artists") or [])
        ]
    )
    if not artists:
        artists = [
            str(a.get("name", "")).strip()
            for a in (details.get("artists") or [])
            if isinstance(a, dict) and str(a.get("name", "")).strip()
        ]
    return DiscogsReleasePreview(
        release_id=release_id,
        title=str(details.get("title") or f"Release #{release_id}"),
        artists=artists,
        year=year,
        thumb=thumb,
        cover_image=cover_image,
        format_summary=_format_summary_from_formats(details.get("formats")),
        catno=catno,
        label=label,
        in_collection=in_collection,
        in_wantlist=in_wantlist,
    )


def _hydrate_preorder_record(
    po: dict[str, Any],
    *,
    collection_ids: set[int],
    wantlist_ids: set[int],
    store: Any,
) -> PreorderRecord:
    linked_id_raw = po.get("linked_release_id")
    linked_preview: DiscogsReleasePreview | None = None
    if linked_id_raw is not None:
        rid = int(linked_id_raw)
        in_collection = rid in collection_ids
        in_wantlist = rid in wantlist_ids
        meta = po.get("linked_release_meta")
        if isinstance(meta, dict):
            try:
                linked_preview = DiscogsReleasePreview(
                    **{
                        **meta,
                        "release_id": rid,
                        "title": str(meta.get("title") or po.get("title") or f"Release #{rid}"),
                        "in_collection": in_collection,
                        "in_wantlist": in_wantlist,
                    }
                )
            except Exception:
                linked_preview = None
        if linked_preview is None:
            local_rel = store.get_release_by_id(rid) if in_collection else None
            if local_rel:
                linked_preview = _preview_from_local_row(
                    local_rel, in_collection=in_collection, in_wantlist=in_wantlist
                )
            elif in_wantlist:
                wl_row = store.get_wantlist_item(rid)
                if wl_row:
                    linked_preview = _preview_from_local_row(
                        wl_row, in_collection=in_collection, in_wantlist=in_wantlist
                    )
        if linked_preview is None:
            linked_preview = DiscogsReleasePreview(
                release_id=rid,
                title=str(po.get("title") or f"Release #{rid}"),
                in_collection=in_collection,
                in_wantlist=in_wantlist,
            )
    return PreorderRecord(**{**po, "linked_release": linked_preview})


def _build_collection_and_wantlist_sets(store: Any) -> tuple[set[int], set[int]]:
    collection_ids = {int(r["release_id"]) for r in store.list_releases()}
    wantlist_ids = {int(w["release_id"]) for w in store.list_wantlist()}
    return collection_ids, wantlist_ids


def _build_release_record_from_discogs(
    details: dict[str, Any],
    *,
    instance_id: int,
    release_id: int,
    folder_id: int,
    now: str,
) -> dict[str, Any]:
    cover_image, thumb = _extract_discogs_cover(details)
    artists = [
        str(a.get("name", "")).strip()
        for a in (details.get("artists") or [])
        if isinstance(a, dict) and str(a.get("name", "")).strip()
    ]
    labels = [
        {"name": str(lbl.get("name") or ""), "catno": lbl.get("catno")}
        for lbl in (details.get("labels") or [])
        if isinstance(lbl, dict) and lbl.get("name")
    ]
    community_raw = details.get("community") if isinstance(details.get("community"), dict) else {}
    raw_rating = community_raw.get("rating")
    rating_raw = raw_rating if isinstance(raw_rating, dict) else {}
    return {
        "instance_id": instance_id,
        "release_id": release_id,
        "folder_id": int(folder_id),
        "date_added": now,
        "rating": 0,
        "title": str(details.get("title") or f"Release #{release_id}"),
        "artists": artists,
        "year": details.get("year") or None,
        "genres": list(details.get("genres") or []),
        "styles": list(details.get("styles") or []),
        "labels": labels,
        "formats": list(details.get("formats") or []),
        "cover_image": cover_image,
        "thumb": thumb,
        "master_id": details.get("master_id") or None,
        "tracklist": [
            {
                "position": t.get("position", ""),
                "title": t.get("title", ""),
                "duration": t.get("duration", ""),
                "type": t.get("type_", "track"),
            }
            for t in (details.get("tracklist") or [])
            if isinstance(t, dict)
        ],
        "identifiers": [
            {"type": i.get("type", ""), "value": i.get("value", "")}
            for i in (details.get("identifiers") or [])
            if isinstance(i, dict)
        ],
        "community": {
            "have": community_raw.get("have"),
            "want": community_raw.get("want"),
            "rating": rating_raw.get("average"),
        },
        "videos": [
            {"title": v.get("title", ""), "url": v.get("uri", "")}
            for v in (details.get("videos") or [])
            if isinstance(v, dict)
        ],
        "notes": [],
        "media_condition": None,
        "sleeve_condition": None,
        "notes_text": None,
        "lowest_price": details.get("lowest_price"),
        "num_for_sale": details.get("num_for_sale"),
        "price_updated_at": now if details.get("lowest_price") is not None else None,
        "details_fetched_at": now,
        "synced_at": now,
    }


def _meta_dict_from_preview(preview: DiscogsReleasePreview) -> dict[str, Any]:
    return preview.model_dump(exclude={"in_collection", "in_wantlist"})


@router.get("/purchases/inbox", response_model=list[InboxItem])
async def get_purchase_inbox(request: Request) -> list[InboxItem]:
    store = request.app.state.store
    releases = store.list_releases()
    purchases = store.list_purchases()
    cover_overrides = store.list_cover_overrides()
    fx_rates = store.get_settings().get("fx_rates", {})
    retailers = store.list_retailers()

    inbox: list[InboxItem] = []
    for rel in releases:
        rid = int(rel["release_id"])
        if rid in purchases:
            continue
        hint = parse_purchase_note(rel.get("notes_text"), fx_rates, retailers)
        cover_url, _ = effective_cover_url(rid, rel.get("cover_image"), cover_overrides.get(rid))
        inbox.append(
            InboxItem(
                release_id=rid,
                title=rel["title"],
                artists=rel.get("artists") or [],
                year=rel.get("year"),
                cover_image=cover_url,
                date_added=rel.get("date_added"),
                notes_text=rel.get("notes_text"),
                hint=hint,
            )
        )
    return inbox


@router.get("/purchases/retailers", response_model=list[str])
async def list_retailers(request: Request) -> list[str]:
    return request.app.state.store.list_retailers()


@router.get("/purchases/triage/status", response_model=TriageStatusResponse)
async def get_triage_status(request: Request) -> TriageStatusResponse:
    store = request.app.state.store
    llm_client = request.app.state.llm_client
    return TriageStatusResponse(
        llm_configured=llm_client.is_configured,
        llm_model=get_effective_default_llm_model(store, llm_client),
    )


@router.post("/purchases/triage/screenshot", response_model=ScreenshotTriageResponse)
async def triage_purchase_screenshot(
    payload: ScreenshotTriageInput,
    request: Request,
) -> ScreenshotTriageResponse:
    store = request.app.state.store
    llm_client = request.app.state.llm_client
    if not llm_client.is_configured:
        raise HTTPException(
            status_code=503,
            detail=LLM_NOT_CONFIGURED_DETAIL,
        )

    candidates = build_missing_date_candidates(store)
    effective_model = get_effective_default_llm_model(store, llm_client)

    try:
        result = await extract_purchase_dates_from_screenshot(
            llm_client,
            payload.image_data_url,
            candidates,
            model=effective_model,
        )
    except (ValueError, CoverError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except LLMNotConfiguredError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except LLMError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc

    return ScreenshotTriageResponse(**result)


@router.get("/purchases/triage/queue", response_model=TriageQueueStateResponse)
async def get_triage_queue(request: Request) -> TriageQueueStateResponse:
    return TriageQueueStateResponse(**request.app.state.triage_queue.get_state())


@router.post(
    "/purchases/triage/queue",
    response_model=TriageQueueStateResponse,
    status_code=202,
)
async def enqueue_triage_queue(
    payload: TriageQueueEnqueueInput,
    request: Request,
) -> TriageQueueStateResponse:
    queue_service = request.app.state.triage_queue
    images = [(img.filename, img.image_data_url) for img in payload.images]
    try:
        state = queue_service.enqueue(images, scope=payload.scope)
    except LLMNotConfiguredError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except (ValueError, CoverError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return TriageQueueStateResponse(**state)


@router.post("/purchases/triage/queue/apply", response_model=TriageQueueStateResponse)
async def apply_triage_matches(
    payload: TriageQueueApplyInput,
    request: Request,
) -> TriageQueueStateResponse:
    try:
        state = request.app.state.triage_queue.apply_matches(
            [item.model_dump(exclude_unset=True) for item in payload.items]
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    request.app.state.showcase_exporter.schedule_export()
    return TriageQueueStateResponse(**state)


@router.post(
    "/purchases/triage/queue/matches",
    response_model=TriageQueueStateResponse,
    status_code=201,
)
async def create_manual_triage_match(
    payload: TriageMatchCreateInput,
    request: Request,
) -> TriageQueueStateResponse:
    store = request.app.state.store
    purchase_date: str | None = None
    if payload.purchase_date is not None and payload.purchase_date.strip():
        purchase_date = normalize_iso_date(payload.purchase_date)
        if not purchase_date:
            raise HTTPException(
                status_code=400, detail=f"Invalid purchase date: {payload.purchase_date!r}"
            )
    if not purchase_date:
        sibling = next(
            (m for m in store.list_triage_matches() if m.get("receipt_id") == payload.receipt_id),
            None,
        )
        if sibling and sibling.get("purchase_date"):
            purchase_date = str(sibling["purchase_date"])
    if not purchase_date:
        purchase = store.get_purchase(payload.release_id)
        if purchase and (purchase.get("purchase_date") or "").strip():
            purchase_date = normalize_iso_date(str(purchase["purchase_date"]))
    if not purchase_date:
        purchase_date = datetime.now(timezone.utc).date().isoformat()

    try:
        store.create_manual_triage_match(
            payload.release_id,
            payload.receipt_id,
            purchase_date=purchase_date,
            order_number=payload.order_number,
            retailer_detected=payload.retailer_detected,
            currency=payload.currency,
            item_price=payload.item_price,
            shipping_cost=payload.shipping_cost,
            tax_amount=payload.tax_amount,
            order_total=payload.order_total,
            evidence=(
                payload.evidence if payload.evidence is not None else "Manually linked to receipt"
            ),
        )
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return TriageQueueStateResponse(**request.app.state.triage_queue.get_state())


@router.patch(
    "/purchases/triage/queue/matches/{release_id}",
    response_model=TriageQueueStateResponse,
)
async def update_triage_match(
    release_id: int,
    payload: TriageMatchUpdateInput,
    request: Request,
) -> TriageQueueStateResponse:
    updates = {key: getattr(payload, key) for key in payload.model_fields_set}
    if "purchase_date" in updates:
        raw_date = str(updates["purchase_date"] or "").strip()
        norm = normalize_iso_date(raw_date)
        if not norm:
            raise HTTPException(status_code=400, detail=f"Invalid purchase date: {raw_date!r}")
        updates["purchase_date"] = norm
    try:
        updated = request.app.state.store.update_triage_match(release_id, updates)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if not updated:
        raise HTTPException(
            status_code=404,
            detail=f"No pending triage match for release {release_id}",
        )
    return TriageQueueStateResponse(**request.app.state.triage_queue.get_state())


@router.delete("/purchases/triage/queue/matches/{release_id}", status_code=204)
async def dismiss_triage_match(release_id: int, request: Request) -> Response:
    if not request.app.state.store.delete_triage_match(release_id):
        raise HTTPException(
            status_code=404,
            detail=f"No pending triage match for release {release_id}",
        )
    return Response(status_code=204)


@router.post(
    "/purchases/triage/queue/preorders/apply",
    response_model=TriageQueueStateResponse,
)
async def apply_triage_preorder_drafts(
    payload: TriagePreorderApplyInput,
    request: Request,
) -> TriageQueueStateResponse:
    try:
        state = request.app.state.triage_queue.apply_preorder_drafts(
            [item.model_dump(exclude_unset=True) for item in payload.items]
        )
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return TriageQueueStateResponse(**state)


@router.post(
    "/purchases/triage/queue/preorders",
    status_code=201,
    response_model=TriageQueueStateResponse,
)
async def create_triage_preorder_draft(
    payload: TriagePreorderDraftCreateInput,
    request: Request,
) -> TriageQueueStateResponse:
    fields = payload.model_dump(exclude_unset=True)
    if "order_date" in fields:
        raw_date = fields["order_date"]
        if raw_date is None or not str(raw_date).strip():
            fields["order_date"] = None
        else:
            norm = normalize_iso_date(str(raw_date))
            if not norm:
                raise HTTPException(
                    status_code=400, detail=f"Invalid order date: {raw_date!r}"
                )
            fields["order_date"] = norm
    try:
        request.app.state.store.create_manual_triage_preorder_draft(**fields)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return TriageQueueStateResponse(**request.app.state.triage_queue.get_state())


@router.post(
    "/purchases/triage/queue/preorders/{draft_id}/split",
    status_code=201,
    response_model=TriageQueueStateResponse,
)
async def split_triage_preorder_draft(
    draft_id: int,
    payload: TriagePreorderDraftSplitInput,
    request: Request,
) -> TriageQueueStateResponse:
    overrides = payload.model_dump(exclude_unset=True)
    overrides.pop("count", None)
    if "order_date" in overrides:
        raw_date = overrides["order_date"]
        if raw_date is None or not str(raw_date).strip():
            overrides["order_date"] = None
        else:
            norm = normalize_iso_date(str(raw_date))
            if not norm:
                raise HTTPException(
                    status_code=400, detail=f"Invalid order date: {raw_date!r}"
                )
            overrides["order_date"] = norm
    try:
        result = request.app.state.store.split_triage_preorder_draft(
            draft_id,
            count=payload.count,
            overrides=overrides,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if result is None:
        raise HTTPException(status_code=404, detail=f"Preorder draft {draft_id} not found")
    return TriageQueueStateResponse(**request.app.state.triage_queue.get_state())


@router.patch(
    "/purchases/triage/queue/preorders/{draft_id}",
    response_model=TriageQueueStateResponse,
)
async def update_triage_preorder_draft(
    draft_id: int,
    payload: TriagePreorderDraftUpdateInput,
    request: Request,
) -> TriageQueueStateResponse:
    updates = payload.model_dump(exclude_unset=True)
    if "order_date" in updates:
        raw_date = updates["order_date"]
        if raw_date is None or not str(raw_date).strip():
            updates["order_date"] = None
        else:
            norm = normalize_iso_date(str(raw_date))
            if not norm:
                raise HTTPException(
                    status_code=400, detail=f"Invalid order date: {raw_date!r}"
                )
            updates["order_date"] = norm
    try:
        updated = request.app.state.store.update_triage_preorder_draft(draft_id, updates)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if not updated:
        raise HTTPException(status_code=404, detail=f"Preorder draft {draft_id} not found")
    return TriageQueueStateResponse(**request.app.state.triage_queue.get_state())


@router.delete("/purchases/triage/queue/preorders/{draft_id}", status_code=204)
async def dismiss_triage_preorder_draft(draft_id: int, request: Request) -> Response:
    if not request.app.state.triage_queue.dismiss_preorder_draft(draft_id):
        raise HTTPException(status_code=404, detail=f"Preorder draft {draft_id} not found")
    return Response(status_code=204)


@router.post(
    "/purchases/triage/queue/unmatched/{unmatched_id}/preorder",
    response_model=TriageQueueStateResponse,
)
async def promote_unmatched_to_preorder_draft(
    unmatched_id: int,
    request: Request,
) -> TriageQueueStateResponse:
    try:
        state = request.app.state.triage_queue.promote_unmatched_to_preorder_draft(unmatched_id)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    return TriageQueueStateResponse(**state)


@router.delete("/purchases/triage/queue", response_model=TriageQueueStateResponse)
async def clear_triage_queue(request: Request) -> TriageQueueStateResponse:
    state = await request.app.state.triage_queue.clear()
    return TriageQueueStateResponse(**state)


def _build_inline_content_disposition(raw_name: str, fallback_name: str) -> str:
    safe_name = (
        raw_name.replace("\r", "")
        .replace("\n", "")
        .replace('"', "_")
        .replace("\\", "_")
        .strip()[:180]
    )
    fallback = Path(fallback_name).name or "receipt"
    if not safe_name:
        return f'inline; filename="{fallback}"'
    ascii_name = "".join(ch for ch in safe_name if 32 <= ord(ch) <= 126).strip()
    ascii_stem = Path(ascii_name).stem.strip(" ._-")
    if not ascii_name or not any(ch.isalnum() for ch in ascii_stem):
        ascii_name = fallback
    if ascii_name == safe_name:
        return f'inline; filename="{ascii_name}"'
    return f"inline; filename=\"{ascii_name}\"; filename*=UTF-8''{quote(safe_name, safe='')}"


@router.get("/receipts/{receipt_id}/file")
async def get_archived_receipt_file(receipt_id: int, request: Request) -> FileResponse:
    receipt = request.app.state.store.get_purchase_receipt(receipt_id)
    if not receipt:
        raise HTTPException(status_code=404, detail=f"Receipt {receipt_id} not found")
    receipts_dir: Path = request.app.state.triage_queue.receipts_dir.resolve()
    local_filename = str(receipt.get("local_filename") or "")
    target = (receipts_dir / Path(local_filename).name).resolve()
    try:
        target.relative_to(receipts_dir)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail="Receipt file not found") from exc
    if not target.is_file():
        raise HTTPException(status_code=404, detail="Receipt file not found on disk")
    raw_name = str(receipt.get("filename") or local_filename)
    content_type = str(receipt.get("content_type") or "application/octet-stream")
    return FileResponse(
        path=str(target),
        media_type=content_type,
        headers={
            "Content-Disposition": _build_inline_content_disposition(raw_name, local_filename),
            "X-Content-Type-Options": "nosniff",
        },
    )


# ── Discogs Lookup / Search (for Order Linking) ─────────────────────────────
@router.get("/purchases/discogs/lookup", response_model=DiscogsReleasePreview)
async def lookup_discogs_release_for_order(
    request: Request,
    q: str = Query(..., min_length=1, max_length=500),
) -> DiscogsReleasePreview:
    release_id = _parse_discogs_release_input(q)
    store = request.app.state.store
    discogs_client = request.app.state.discogs_client

    local_rel = store.get_release_by_id(release_id)
    local_wl = store.get_wantlist_item(release_id)
    in_collection = local_rel is not None
    in_wantlist = local_wl is not None

    if discogs_client.is_configured:
        try:
            details = await discogs_client.get_release(release_id)
            if isinstance(details, dict):
                return _preview_from_discogs_detail(
                    details,
                    release_id,
                    in_collection=in_collection,
                    in_wantlist=in_wantlist,
                )
        except DiscogsError as exc:
            if local_rel is None and local_wl is None:
                status_code = exc.status_code if exc.status_code in (404, 503) else 502
                raise HTTPException(status_code=status_code, detail=str(exc)) from exc
    elif local_rel is None and local_wl is None:
        raise HTTPException(status_code=503, detail="Discogs token is not configured")

    fallback_row = local_rel if local_rel is not None else local_wl
    assert fallback_row is not None
    return _preview_from_local_row(
        fallback_row,
        in_collection=in_collection,
        in_wantlist=in_wantlist,
    )


@router.get("/purchases/discogs/search", response_model=list[DiscogsSearchResult])
async def search_discogs_releases_for_order(
    request: Request,
    q: str = Query("", max_length=200),
) -> list[DiscogsSearchResult]:
    discogs_client = request.app.state.discogs_client
    if not discogs_client.is_configured:
        raise HTTPException(status_code=503, detail="Discogs token is not configured")
    cleaned = q.strip()
    if len(cleaned) < 2:
        raise HTTPException(
            status_code=400, detail="Enter at least 2 characters to search Discogs."
        )
    try:
        items = await discogs_client.search_releases(cleaned, per_page=12)
    except DiscogsError as exc:
        status_code = exc.status_code if exc.status_code in (400, 404, 429, 503) else 502
        raise HTTPException(status_code=status_code, detail=str(exc)) from exc

    collection_ids, wantlist_ids = _build_collection_and_wantlist_sets(request.app.state.store)
    return [
        DiscogsSearchResult(
            **item,
            in_collection=int(item["release_id"]) in collection_ids,
            in_wantlist=int(item["release_id"]) in wantlist_ids,
        )
        for item in items
    ]


# ── Preorders ────────────────────────────────────────────────────────────────
@router.get("/preorders", response_model=list[PreorderRecord])
async def list_preorders(request: Request) -> list[PreorderRecord]:
    store = request.app.state.store
    collection_ids, wantlist_ids = _build_collection_and_wantlist_sets(store)
    return [
        _hydrate_preorder_record(
            p,
            collection_ids=collection_ids,
            wantlist_ids=wantlist_ids,
            store=store,
        )
        for p in store.list_preorders()
    ]


@router.post("/preorders", response_model=PreorderRecord, status_code=201)
async def create_preorder(payload: PreorderInput, request: Request) -> PreorderRecord:
    store = request.app.state.store
    if payload.receipt_id is not None and not store.get_purchase_receipt(payload.receipt_id):
        raise HTTPException(status_code=404, detail=f"Receipt {payload.receipt_id} not found")
    try:
        saved = store.create_preorder(
            title=payload.title,
            price_usd=payload.price_usd,
            retailer=payload.retailer,
            order_date=payload.order_date,
            expected_ship_date=payload.expected_ship_date,
            order_number=payload.order_number,
            currency=payload.currency,
            item_price=payload.item_price,
            shipping_cost=payload.shipping_cost,
            tax_amount=payload.tax_amount,
            order_total=payload.order_total,
            receipt_id=payload.receipt_id,
            order_type=payload.order_type,
            status=payload.status,
            notes=payload.notes,
            linked_release_id=payload.linked_release_id,
            linked_release_meta=payload.linked_release_meta,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    collection_ids, wantlist_ids = _build_collection_and_wantlist_sets(store)
    return _hydrate_preorder_record(
        saved,
        collection_ids=collection_ids,
        wantlist_ids=wantlist_ids,
        store=store,
    )


@router.patch("/preorders/{preorder_id}", response_model=PreorderRecord)
async def update_preorder(
    preorder_id: int,
    payload: PreorderUpdate,
    request: Request,
) -> PreorderRecord:
    store = request.app.state.store
    updates = payload.model_dump(exclude_unset=True)
    if "order_date" in updates:
        raw_date = updates["order_date"]
        if raw_date is None or not str(raw_date).strip():
            updates["order_date"] = None
        else:
            norm = normalize_iso_date(str(raw_date))
            if not norm:
                raise HTTPException(
                    status_code=400, detail=f"Invalid order date: {raw_date!r}"
                )
            updates["order_date"] = norm
    if (
        "receipt_id" in updates
        and updates["receipt_id"] is not None
        and not store.get_purchase_receipt(int(updates["receipt_id"]))
    ):
        raise HTTPException(
            status_code=404, detail=f"Receipt {updates['receipt_id']} not found"
        )
    try:
        updated = store.update_preorder(preorder_id, updates)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if not updated:
        raise HTTPException(status_code=404, detail=f"Preorder {preorder_id} not found")
    collection_ids, wantlist_ids = _build_collection_and_wantlist_sets(store)
    return _hydrate_preorder_record(
        updated,
        collection_ids=collection_ids,
        wantlist_ids=wantlist_ids,
        store=store,
    )


@router.post("/preorders/{preorder_id}/link", response_model=PreorderRecord)
async def link_preorder_discogs(
    preorder_id: int,
    payload: PreorderLinkInput,
    request: Request,
) -> PreorderRecord:
    store = request.app.state.store
    discogs_client = request.app.state.discogs_client
    preorder = store.get_preorder(preorder_id)
    if not preorder:
        raise HTTPException(status_code=404, detail=f"Preorder {preorder_id} not found")

    raw_url = (payload.url_or_id or "").strip()
    if payload.release_id is None and not raw_url:
        updated = store.update_preorder(
            preorder_id,
            {"linked_release_id": None, "linked_release_meta": None},
        )
        assert updated is not None
        collection_ids, wantlist_ids = _build_collection_and_wantlist_sets(store)
        return _hydrate_preorder_record(
            updated,
            collection_ids=collection_ids,
            wantlist_ids=wantlist_ids,
            store=store,
        )

    if payload.release_id is not None:
        if payload.release_id <= 0:
            raise HTTPException(status_code=400, detail="release_id must be a positive integer")
        target_release_id = int(payload.release_id)
    else:
        target_release_id = _parse_discogs_release_input(raw_url)

    local_rel = store.get_release_by_id(target_release_id)
    local_wl = store.get_wantlist_item(target_release_id)
    in_collection = local_rel is not None
    in_wantlist = local_wl is not None

    resolved_preview: DiscogsReleasePreview | None = None
    if payload.preview is not None and int(payload.preview.release_id) == target_release_id:
        resolved_preview = payload.preview.model_copy(
            update={"in_collection": in_collection, "in_wantlist": in_wantlist}
        )
    elif local_rel is not None:
        resolved_preview = _preview_from_local_row(
            local_rel, in_collection=in_collection, in_wantlist=in_wantlist
        )
    elif local_wl is not None:
        resolved_preview = _preview_from_local_row(
            local_wl, in_collection=in_collection, in_wantlist=in_wantlist
        )
    elif discogs_client.is_configured:
        try:
            details = await discogs_client.get_release(target_release_id)
            if isinstance(details, dict):
                resolved_preview = _preview_from_discogs_detail(
                    details,
                    target_release_id,
                    in_collection=in_collection,
                    in_wantlist=in_wantlist,
                )
        except DiscogsError:
            resolved_preview = None

    if resolved_preview is None:
        resolved_preview = DiscogsReleasePreview(
            release_id=target_release_id,
            title=str(preorder.get("title") or f"Release #{target_release_id}"),
            in_collection=in_collection,
            in_wantlist=in_wantlist,
        )

    updated = store.update_preorder(
        preorder_id,
        {
            "linked_release_id": target_release_id,
            "linked_release_meta": _meta_dict_from_preview(resolved_preview),
        },
    )
    assert updated is not None
    collection_ids, wantlist_ids = _build_collection_and_wantlist_sets(store)
    return _hydrate_preorder_record(
        updated,
        collection_ids=collection_ids,
        wantlist_ids=wantlist_ids,
        store=store,
    )


@router.delete("/preorders/{preorder_id}", status_code=204)
async def delete_preorder(preorder_id: int, request: Request) -> Response:
    store = request.app.state.store
    existing = store.get_preorder(preorder_id)
    if not existing:
        raise HTTPException(status_code=404, detail=f"Preorder {preorder_id} not found")
    store.delete_preorder(preorder_id)
    if existing.get("receipt_id") is not None:
        orphans = store.cleanup_orphan_receipts([int(existing["receipt_id"])])
        receipts_dir: Path = request.app.state.triage_queue.receipts_dir
        for local_filename in orphans:
            safe_unlink_in_dir(receipts_dir, local_filename)
    return Response(status_code=204)


@router.post("/preorders/{preorder_id}/arrive", response_model=PreorderArriveResponse)
async def arrive_preorder(
    preorder_id: int,
    payload: PreorderArriveInput,
    request: Request,
) -> PreorderArriveResponse:
    store = request.app.state.store
    discogs_client = request.app.state.discogs_client
    sync_service = request.app.state.sync_service

    preorder = store.get_preorder(preorder_id)
    if not preorder:
        raise HTTPException(status_code=404, detail=f"Preorder {preorder_id} not found")

    target_release_id_raw = (
        payload.release_id if payload.release_id is not None else preorder.get("linked_release_id")
    )
    if not target_release_id_raw or int(target_release_id_raw) <= 0:
        raise HTTPException(
            status_code=400,
            detail="Select or link a Discogs release before marking this order arrived.",
        )
    target_release_id = int(target_release_id_raw)
    already_in_collection = store.get_release_by_id(target_release_id) is not None

    added_to_discogs = False
    discogs_instance_id: int | None = None
    removed_from_wantlist = False
    warnings: list[str] = []

    if payload.add_to_discogs:
        if not discogs_client.is_configured:
            raise HTTPException(status_code=503, detail="Discogs token is not configured")
        if already_in_collection and not payload.allow_duplicate:
            raise HTTPException(
                status_code=409,
                detail=(
                    f"Release {target_release_id} is already in your collection. "
                    "Confirm duplicate copy to add another instance on Discogs."
                ),
            )
        try:
            username = await sync_service.resolve_username()
            created = await discogs_client.add_to_collection(
                username, payload.folder_id, target_release_id
            )
            discogs_instance_id = int(created["instance_id"])
            added_to_discogs = True
        except DiscogsError as exc:
            status_code = exc.status_code if exc.status_code in (400, 404, 429, 503) else 502
            raise HTTPException(status_code=status_code, detail=str(exc)) from exc

        now = datetime.now(timezone.utc).isoformat()
        try:
            details = await discogs_client.get_release(target_release_id)
            rec = _build_release_record_from_discogs(
                details,
                instance_id=discogs_instance_id,
                release_id=target_release_id,
                folder_id=payload.folder_id,
                now=now,
            )
            store.upsert_releases_bulk([rec], delete_missing=False)
        except Exception as exc:
            meta = preorder.get("linked_release_meta")
            meta_dict = meta if isinstance(meta, dict) else {}
            labels_fallback = (
                [{"name": meta_dict.get("label"), "catno": meta_dict.get("catno")}]
                if meta_dict.get("label") or meta_dict.get("catno")
                else []
            )
            store.upsert_releases_bulk(
                [
                    {
                        "instance_id": discogs_instance_id,
                        "release_id": target_release_id,
                        "folder_id": int(payload.folder_id),
                        "date_added": now,
                        "rating": 0,
                        "title": str(
                            meta_dict.get("title")
                            or preorder.get("title")
                            or f"Release #{target_release_id}"
                        ),
                        "artists": list(meta_dict.get("artists") or []),
                        "year": meta_dict.get("year") or None,
                        "genres": [],
                        "styles": [],
                        "labels": labels_fallback,
                        "formats": [],
                        "cover_image": meta_dict.get("cover_image") or meta_dict.get("thumb"),
                        "thumb": meta_dict.get("thumb") or meta_dict.get("cover_image"),
                        "synced_at": now,
                    }
                ],
                delete_missing=False,
            )
            warnings.append(
                f"Added to Discogs, but full release metadata failed to load ({exc}). "
                "A minimal local entry was created — run a sync to populate full details."
            )

        if payload.remove_from_wantlist:
            try:
                await discogs_client.delete_wantlist_item(username, target_release_id)
                store.delete_wantlist_item(target_release_id)
                removed_from_wantlist = True
            except Exception as exc:
                warnings.append(
                    f"Added to Discogs, but failed to remove from Wantlist ({exc})."
                )
    elif not already_in_collection:
        raise HTTPException(
            status_code=404,
            detail=f"Release {target_release_id} not found in collection",
        )

    effective_price_usd = (
        payload.price_usd if payload.price_usd is not None else float(preorder["price_usd"])
    )
    effective_retailer = payload.retailer or preorder["retailer"]
    effective_purchase_date = payload.purchase_date or preorder.get("order_date")
    po_currency = str(preorder.get("currency") or "").strip().upper()
    receipt_id = preorder.get("receipt_id")

    if po_currency and po_currency != "USD" and payload.price_usd is None:
        effective_currency = po_currency
        is_shared = (
            receipt_id is not None and store.count_preorder_receipt_links(int(receipt_id)) > 1
        )
        if is_shared and preorder.get("item_price") is not None:
            effective_original = float(preorder["item_price"])
        elif preorder.get("order_total") is not None:
            effective_original = float(preorder["order_total"])
        elif preorder.get("item_price") is not None:
            effective_original = float(preorder["item_price"])
        else:
            effective_original = effective_price_usd
    else:
        effective_currency = "USD"
        effective_original = effective_price_usd

    has_receipt_to_carry = receipt_id is not None and bool(
        store.get_purchase_receipt(int(receipt_id))
    )
    purchase = store.upsert_purchase(
        target_release_id,
        price_usd=effective_price_usd,
        retailer=effective_retailer,
        purchase_date=effective_purchase_date,
        currency=effective_currency,
        original_amount=effective_original,
        notes=payload.notes if payload.notes is not None else preorder.get("notes"),
        no_receipt=False if has_receipt_to_carry else None,
    )
    # Carry over archived receipt BEFORE deleting/updating preorder so orphan cleanup keeps it.
    if has_receipt_to_carry:
        store.upsert_release_receipt(
            target_release_id,
            int(receipt_id),
            purchase_date=effective_purchase_date,
            order_number=preorder.get("order_number"),
            retailer_detected=effective_retailer,
            currency=preorder.get("currency"),
            item_price=preorder.get("item_price"),
            shipping_cost=preorder.get("shipping_cost"),
            tax_amount=preorder.get("tax_amount"),
            order_total=preorder.get("order_total"),
            confidence="high",
            evidence=(
                "Carried over from preorder"
                if preorder.get("order_type") == "preorder"
                else "Carried over from order"
            ),
        )
    if payload.remove_preorder:
        store.delete_preorder(preorder_id)
    else:
        store.update_preorder(
            preorder_id,
            {"status": "arrived", "linked_release_id": target_release_id},
        )
    request.app.state.showcase_exporter.schedule_export()
    return PreorderArriveResponse(
        **purchase,
        added_to_discogs=added_to_discogs,
        discogs_instance_id=discogs_instance_id,
        removed_from_wantlist=removed_from_wantlist,
        warnings=warnings,
    )


# ── Unassigned Purchases ─────────────────────────────────────────────────────
@router.get("/unassigned", response_model=list[UnassignedRecord])
async def list_unassigned(request: Request) -> list[UnassignedRecord]:
    return [UnassignedRecord(**u) for u in request.app.state.store.list_unassigned()]


@router.post("/unassigned", response_model=UnassignedRecord, status_code=201)
async def create_unassigned(payload: UnassignedInput, request: Request) -> UnassignedRecord:
    saved = request.app.state.store.create_unassigned(
        title=payload.title,
        price_usd=payload.price_usd,
        retailer=payload.retailer,
        purchase_date=payload.purchase_date,
        notes=payload.notes,
    )
    return UnassignedRecord(**saved)


@router.patch("/unassigned/{item_id}", response_model=UnassignedRecord)
async def update_unassigned(
    item_id: int,
    payload: UnassignedUpdate,
    request: Request,
) -> UnassignedRecord:
    updates = payload.model_dump(exclude_unset=True)
    updated = request.app.state.store.update_unassigned(item_id, updates)
    if not updated:
        raise HTTPException(status_code=404, detail=f"Unassigned purchase {item_id} not found")
    return UnassignedRecord(**updated)


@router.delete("/unassigned/{item_id}", status_code=204)
async def delete_unassigned(item_id: int, request: Request) -> Response:
    if not request.app.state.store.delete_unassigned(item_id):
        raise HTTPException(status_code=404, detail=f"Unassigned purchase {item_id} not found")
    return Response(status_code=204)


@router.post("/unassigned/{item_id}/assign", response_model=PurchaseRecord)
async def assign_unassigned(
    item_id: int,
    payload: UnassignedAssignInput,
    request: Request,
) -> PurchaseRecord:
    store = request.app.state.store
    item = store.get_unassigned(item_id)
    if not item:
        raise HTTPException(status_code=404, detail=f"Unassigned purchase {item_id} not found")
    if not store.get_release_by_id(payload.release_id):
        raise HTTPException(
            status_code=404,
            detail=f"Release {payload.release_id} not found in collection",
        )

    purchase = store.upsert_purchase(
        payload.release_id,
        price_usd=payload.price_usd if payload.price_usd is not None else float(item["price_usd"]),
        retailer=payload.retailer or item["retailer"],
        purchase_date=payload.purchase_date or item.get("purchase_date"),
        currency="USD",
        original_amount=payload.price_usd
        if payload.price_usd is not None
        else float(item["price_usd"]),
        notes=payload.notes if payload.notes is not None else item.get("notes"),
    )
    store.delete_unassigned(item_id)
    request.app.state.showcase_exporter.schedule_export()
    return PurchaseRecord(**purchase)
