from __future__ import annotations

from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import quote

from fastapi import APIRouter, HTTPException, Request, Response
from fastapi.responses import FileResponse

from app.models import (
    InboxItem,
    PreorderArriveInput,
    PreorderInput,
    PreorderRecord,
    PreorderUpdate,
    PurchaseRecord,
    ScreenshotTriageInput,
    ScreenshotTriageResponse,
    TriageMatchCreateInput,
    TriageMatchUpdateInput,
    TriagePreorderApplyInput,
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
from app.services.cover_service import CoverError, effective_cover_url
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

router = APIRouter(tags=["purchases"])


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


# ── Preorders ────────────────────────────────────────────────────────────────
@router.get("/preorders", response_model=list[PreorderRecord])
async def list_preorders(request: Request) -> list[PreorderRecord]:
    return [PreorderRecord(**p) for p in request.app.state.store.list_preorders()]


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
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return PreorderRecord(**saved)


@router.patch("/preorders/{preorder_id}", response_model=PreorderRecord)
async def update_preorder(
    preorder_id: int,
    payload: PreorderUpdate,
    request: Request,
) -> PreorderRecord:
    store = request.app.state.store
    updates = payload.model_dump(exclude_unset=True)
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
    return PreorderRecord(**updated)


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


@router.post("/preorders/{preorder_id}/arrive", response_model=PurchaseRecord)
async def arrive_preorder(
    preorder_id: int,
    payload: PreorderArriveInput,
    request: Request,
) -> PurchaseRecord:
    store = request.app.state.store
    preorder = store.get_preorder(preorder_id)
    if not preorder:
        raise HTTPException(status_code=404, detail=f"Preorder {preorder_id} not found")
    if not store.get_release_by_id(payload.release_id):
        raise HTTPException(
            status_code=404,
            detail=f"Release {payload.release_id} not found in collection",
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
        payload.release_id,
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
            payload.release_id,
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
            {"status": "arrived", "linked_release_id": payload.release_id},
        )
    request.app.state.showcase_exporter.schedule_export()
    return PurchaseRecord(**purchase)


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
