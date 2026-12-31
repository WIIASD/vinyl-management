from __future__ import annotations

import asyncio
import base64
import hashlib
import json
import logging
from pathlib import Path
from typing import Any

from app.db import VinylStore, build_order_notes
from app.services.cover_service import CoverError
from app.services.llm_client import (
    LLM_NOT_CONFIGURED_DETAIL,
    LLMClient,
    LLMError,
    LLMNotConfiguredError,
    get_effective_default_llm_model,
)
from app.services.purchase_triage import (
    build_triage_candidates,
    compute_preorder_landed_usd,
    decode_receipt_data_url_bytes,
    extract_preorders_from_screenshots,
    extract_purchase_dates_from_screenshots,
    extract_receipt_metadata_from_attachments,
    normalize_iso_date,
)

logger = logging.getLogger(__name__)

_EXT_TO_MIME = {
    "png": "image/png",
    "jpg": "image/jpeg",
    "jpeg": "image/jpeg",
    "webp": "image/webp",
    "pdf": "application/pdf",
}


def safe_unlink_in_dir(base_dir: Path, filename: str | None) -> None:
    if not filename:
        return
    try:
        resolved_base = base_dir.resolve()
        candidate = (resolved_base / Path(filename).name).resolve()
        candidate.relative_to(resolved_base)
        candidate.unlink(missing_ok=True)
    except (OSError, ValueError):
        logger.warning("Failed to remove receipt file: %s", filename)


def _split_int(value: int | None, count: int) -> list[int | None]:
    if value is None or count <= 0:
        return [None] * max(0, count)
    base, rem = divmod(int(value), count)
    return [base + (rem if i == 0 else 0) for i in range(count)]


def _split_float(value: float | None, count: int) -> list[float | None]:
    if value is None or count <= 0:
        return [None] * max(0, count)
    share = float(value) / count
    return [share for _ in range(count)]


def _has_summary_values(summary: dict[str, Any] | None) -> bool:
    if not isinstance(summary, dict):
        return False
    return any(
        summary.get(key) not in (None, "")
        for key in (
            "purchase_date",
            "order_number",
            "retailer_detected",
            "currency",
            "item_price",
            "shipping_cost",
            "tax_amount",
            "order_total",
            "evidence",
        )
    )


def _summary_from_order(entry: dict[str, Any]) -> dict[str, Any]:
    return {
        "purchase_date": entry.get("purchase_date"),
        "order_number": entry.get("order_number"),
        "retailer_detected": entry.get("retailer_detected"),
        "currency": entry.get("currency"),
        "item_price": entry.get("item_price"),
        "shipping_cost": entry.get("shipping_cost"),
        "tax_amount": entry.get("tax_amount"),
        "order_total": entry.get("order_total"),
        "evidence": str(entry.get("evidence") or "")[:80],
    }


def _parse_detected_summary(raw_json: Any) -> dict[str, Any] | None:
    if not raw_json or not isinstance(raw_json, str):
        return None
    try:
        parsed = json.loads(raw_json)
    except (TypeError, ValueError):
        return None
    if not isinstance(parsed, dict):
        return None
    summary = parsed.get("receipt_summary")
    if not _has_summary_values(summary):
        return None
    return {
        "purchase_date": summary.get("purchase_date"),
        "order_number": summary.get("order_number"),
        "retailer_detected": summary.get("retailer_detected"),
        "currency": summary.get("currency"),
        "item_price": summary.get("item_price"),
        "shipping_cost": summary.get("shipping_cost"),
        "tax_amount": summary.get("tax_amount"),
        "order_total": summary.get("order_total"),
        "evidence": str(summary.get("evidence") or ""),
    }


def _read_file_as_data_url(path_str: str | None, content_type_hint: str | None = None) -> str:
    if not path_str:
        raise ValueError("Queued receipt file path is missing")
    path = Path(path_str)
    if not path.is_file():
        raise ValueError("Queued receipt file is missing on disk")
    ext = path.suffix.lstrip(".").lower()
    mime = content_type_hint or _EXT_TO_MIME.get(ext, "image/png")
    encoded = base64.b64encode(path.read_bytes()).decode("ascii")
    return f"data:{mime};base64,{encoded}"


class TriageQueueService:
    """Persistent SQLite-backed background queue with permanent receipt archiving."""

    def __init__(
        self,
        store: VinylStore,
        llm_client: LLMClient,
        *,
        receipts_dir: Path,
        batch_size: int = 3,
        max_concurrency: int = 2,
    ) -> None:
        self.store = store
        self.llm_client = llm_client
        self.receipts_dir = Path(receipts_dir)
        self.batch_size = max(1, int(batch_size))
        self.max_concurrency = max(1, int(max_concurrency))
        self._worker_task: asyncio.Task[None] | None = None
        self._active_batch_tasks: set[asyncio.Task[None]] = set()

    def start(self) -> None:
        queued = self.store.recover_interrupted_triage_items()
        if queued and self.llm_client.is_configured:
            self._ensure_worker()

    async def stop(self) -> None:
        await self._cancel_tasks()

    async def _cancel_tasks(self) -> None:
        tasks: list[asyncio.Task[None]] = []
        if self._worker_task is not None and not self._worker_task.done():
            self._worker_task.cancel()
            tasks.append(self._worker_task)
        for task in list(self._active_batch_tasks):
            if not task.done():
                task.cancel()
                tasks.append(task)
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)
        self._worker_task = None
        self._active_batch_tasks.clear()

    def _ensure_worker(self) -> None:
        if self._worker_task is None or self._worker_task.done():
            self._worker_task = asyncio.create_task(self._run_worker())

    def enqueue(
        self,
        files: list[tuple[str, str]],
        *,
        scope: str = "missing_receipts",
    ) -> dict[str, Any]:
        if not self.llm_client.is_configured:
            raise LLMNotConfiguredError(LLM_NOT_CONFIGURED_DETAIL)
        if not files:
            raise ValueError("At least one screenshot or PDF receipt is required")

        # Validate every attachment before writing anything to disk or DB
        validated: list[tuple[str, bytes, str, str, str]] = []
        for idx, (filename, data_url) in enumerate(files, 1):
            raw_label = (filename or "").strip()[:180]
            try:
                raw_bytes, ext, content_type = decode_receipt_data_url_bytes(data_url)
            except (ValueError, CoverError) as exc:
                if raw_label:
                    raise type(exc)(f"{raw_label}: {exc}") from exc
                raise
            safe_name = raw_label or f"receipt-{idx}.{ext}"
            digest = hashlib.sha256(raw_bytes).hexdigest()
            validated.append((safe_name, raw_bytes, ext, content_type, digest))

        self.receipts_dir.mkdir(parents=True, exist_ok=True)
        to_insert: list[dict[str, Any]] = []
        for safe_name, raw_bytes, ext, content_type, digest in validated:
            local_filename = f"{digest[:16]}.{ext}"
            dest = self.receipts_dir / local_filename
            if not dest.is_file():
                dest.write_bytes(raw_bytes)
            receipt = self.store.get_or_create_purchase_receipt(
                sha256=digest,
                filename=safe_name,
                content_type=content_type,
                file_ext=ext,
                local_filename=local_filename,
                byte_size=len(raw_bytes),
            )
            to_insert.append(
                {
                    "filename": safe_name,
                    "file_path": str(dest),
                    "receipt_id": int(receipt["id"]),
                    "content_type": content_type,
                    "scope": scope
                    if scope in ("missing_dates", "missing_receipts", "new_preorders")
                    else "missing_receipts",
                }
            )

        self.store.enqueue_triage_items(to_insert)
        self._ensure_worker()
        return self.get_state()

    def apply_matches(self, items: list[dict[str, Any]]) -> dict[str, Any]:
        fx_rates: dict[str, Any] | None = None
        pending_cache: dict[int, dict[str, Any] | None] = {}
        receipt_link_counts: dict[int, int] = {}
        for entry in items:
            rid = int(entry["release_id"])
            pending = self.store.get_triage_match(rid)
            pending_cache[rid] = pending
            if pending and pending.get("receipt_id") is not None:
                rc_id = int(pending["receipt_id"])
                if rc_id not in receipt_link_counts:
                    receipt_link_counts[rc_id] = self.store.count_receipt_links(rc_id)

        for entry in items:
            release_id = int(entry["release_id"])
            raw_date = str(entry.get("purchase_date") or "")
            norm_date = normalize_iso_date(raw_date)
            if not norm_date:
                raise ValueError(f"Invalid purchase date for release {release_id}: {raw_date!r}")
            purchase = self.store.get_purchase(release_id)
            if purchase:
                new_price_usd = float(purchase["price_usd"])
                existing_currency = str(purchase.get("currency") or "USD")
                new_original = purchase.get("original_amount")
                if entry.get("price_usd") is not None:
                    new_price_usd = round(float(entry["price_usd"]), 2)
                    if new_price_usd < 0:
                        raise ValueError(
                            f"Invalid price_usd for release {release_id}: {new_price_usd}"
                        )
                    if existing_currency.upper() == "USD":
                        new_original = new_price_usd
                new_retailer = str(purchase["retailer"])
                if entry.get("retailer") is not None and str(entry["retailer"]).strip():
                    new_retailer = str(entry["retailer"]).strip()
                new_notes = purchase.get("notes")
                if "notes" in entry and entry["notes"] is not None:
                    new_notes = str(entry["notes"]).strip() or None
                self.store.upsert_purchase(
                    release_id,
                    price_usd=new_price_usd,
                    retailer=new_retailer,
                    purchase_date=norm_date,
                    currency=existing_currency,
                    original_amount=new_original,
                    notes=new_notes,
                )
                continue

            if not self.store.get_release_by_id(release_id):
                raise LookupError(f"Release {release_id} not found in collection")

            pending = pending_cache.get(release_id)
            if fx_rates is None:
                fx_rates = self.store.get_settings().get("fx_rates", {})

            explicit_retailer = str(entry.get("retailer") or "").strip()
            detected_retailer = str((pending or {}).get("retailer_detected") or "").strip()
            retailer = explicit_retailer or detected_retailer or "Unknown"

            cur = str((pending or {}).get("currency") or "USD").upper()
            raw_amount: float | None = None
            if pending:
                receipt_id = pending.get("receipt_id")
                shared_count = (
                    receipt_link_counts.get(int(receipt_id), 1)
                    if receipt_id is not None
                    else 1
                )
                order_total = pending.get("order_total")
                item_price = pending.get("item_price")
                picked = (
                    order_total
                    if (shared_count <= 1 and order_total is not None)
                    else (item_price if item_price is not None else order_total)
                )
                raw_amount = float(picked) if picked is not None else None

            if entry.get("price_usd") is not None:
                price_usd = round(float(entry["price_usd"]), 2)
                if price_usd < 0:
                    raise ValueError(f"Invalid price_usd for release {release_id}: {price_usd}")
                if pending and raw_amount is not None:
                    effective_currency = cur
                    effective_original = round(raw_amount, 2)
                else:
                    effective_currency = "USD"
                    effective_original = price_usd
            else:
                rate = float(fx_rates.get(cur, 1.0 if cur == "USD" else 0.0))
                if raw_amount is None or rate <= 0:
                    raise ValueError(
                        f"Price (USD) is required to create a purchase entry "
                        f"for release {release_id}"
                    )
                price_usd = round(raw_amount * rate, 2)
                effective_currency = cur
                effective_original = round(raw_amount, 2)

            if entry.get("notes") is not None:
                notes = str(entry["notes"]).strip() or None
            elif pending:
                notes = build_order_notes(
                    order_number=pending.get("order_number"),
                    amount=effective_original,
                    currency=effective_currency,
                )
            else:
                notes = None

            self.store.upsert_purchase(
                release_id,
                price_usd=price_usd,
                retailer=retailer,
                purchase_date=norm_date,
                currency=effective_currency,
                original_amount=effective_original,
                notes=notes,
            )
        return self.get_state()

    def apply_preorder_drafts(self, items: list[dict[str, Any]]) -> dict[str, Any]:
        for entry in items:
            draft_id = int(entry["draft_id"])
            draft = self.store.get_triage_preorder_draft(draft_id)
            if not draft:
                raise LookupError(f"Preorder draft {draft_id} not found")

            title = str(
                entry["title"] if entry.get("title") is not None else draft.get("title") or ""
            ).strip()
            if not title:
                raise ValueError(f"Title is required for preorder draft {draft_id}")

            retailer = str(
                entry["retailer"]
                if entry.get("retailer") is not None
                else draft.get("retailer") or ""
            ).strip()
            if not retailer:
                raise ValueError(f"Retailer is required for preorder draft {draft_id}")

            raw_price = (
                entry["price_usd"]
                if entry.get("price_usd") is not None
                else draft.get("price_usd")
            )
            if raw_price is None:
                raise ValueError(f"Price (USD) is required for preorder draft {draft_id}")
            price_usd = round(float(raw_price), 2)
            if price_usd < 0:
                raise ValueError(f"Invalid price_usd for preorder draft {draft_id}: {price_usd}")

            raw_order_date = (
                entry["order_date"] if "order_date" in entry and entry["order_date"] is not None
                else draft.get("order_date")
            )
            norm_order_date: str | None = None
            if raw_order_date is not None and str(raw_order_date).strip():
                norm_order_date = normalize_iso_date(str(raw_order_date))
                if not norm_order_date:
                    raise ValueError(
                        f"Invalid order_date for preorder draft {draft_id}: {raw_order_date!r}"
                    )

            def _pick(key: str) -> Any:
                return entry[key] if key in entry and entry[key] is not None else draft.get(key)

            self.store.create_preorder(
                title=title,
                price_usd=price_usd,
                retailer=retailer,
                order_date=norm_order_date,
                expected_ship_date=_pick("expected_ship_date"),
                order_number=_pick("order_number"),
                currency=_pick("currency"),
                item_price=_pick("item_price"),
                shipping_cost=_pick("shipping_cost"),
                tax_amount=_pick("tax_amount"),
                order_total=_pick("order_total"),
                receipt_id=draft.get("receipt_id"),
                order_type=_pick("order_type") or "order",
                status="pending",
                notes=_pick("notes"),
            )
            self.store.delete_triage_preorder_draft(draft_id)
        for orphan_filename in self.store.prune_completed_preorder_queue_items():
            safe_unlink_in_dir(self.receipts_dir, orphan_filename)
        return self.get_state()

    def dismiss_preorder_draft(self, draft_id: int) -> bool:
        deleted, orphan_filename = self.store.delete_triage_preorder_draft(draft_id)
        if orphan_filename:
            safe_unlink_in_dir(self.receipts_dir, orphan_filename)
        if deleted:
            for extra_orphan in self.store.prune_completed_preorder_queue_items():
                safe_unlink_in_dir(self.receipts_dir, extra_orphan)
        return deleted

    def promote_unmatched_to_preorder_draft(self, unmatched_id: int) -> dict[str, Any]:
        fx_rates = self.store.get_settings().get("fx_rates", {})
        draft = self.store.promote_unmatched_to_preorder_draft(
            unmatched_id,
            fx_rates=fx_rates,
        )
        if draft is None:
            raise LookupError(f"Unmatched order {unmatched_id} not found")
        return self.get_state()

    async def clear(self) -> dict[str, Any]:
        await self._cancel_tasks()
        orphan_filenames = self.store.clear_triage_queue()
        for local_filename in orphan_filenames:
            safe_unlink_in_dir(self.receipts_dir, local_filename)
        return self.get_state()

    async def _run_worker(self) -> None:
        semaphore = asyncio.Semaphore(self.max_concurrency)
        try:
            while True:
                batch = self.store.claim_next_triage_batch(self.batch_size)
                if not batch:
                    if not self._active_batch_tasks:
                        break
                    await asyncio.gather(*list(self._active_batch_tasks), return_exceptions=True)
                    continue

                await semaphore.acquire()

                async def _runner(items: list[dict[str, Any]]) -> None:
                    try:
                        await self._process_batch(items)
                    finally:
                        semaphore.release()

                task = asyncio.create_task(_runner(batch))
                self._active_batch_tasks.add(task)
                task.add_done_callback(self._active_batch_tasks.discard)
        except asyncio.CancelledError:
            raise
        finally:
            if self._active_batch_tasks:
                await asyncio.gather(*list(self._active_batch_tasks), return_exceptions=True)

    async def _process_batch(self, batch: list[dict[str, Any]]) -> None:
        batch_scope = str(batch[0].get("scope") or "missing_dates")
        loaded_items: list[tuple[dict[str, Any], str]] = []

        for item in batch:
            try:
                data_url = _read_file_as_data_url(
                    item.get("file_path"),
                    item.get("content_type"),
                )
                loaded_items.append((item, data_url))
            except ValueError as exc:
                self.store.fail_triage_item(int(item["id"]), str(exc))

        if not loaded_items:
            return

        payload_attachments = [(str(item["filename"]), data_url) for item, data_url in loaded_items]
        target_model = self._effective_model()
        if batch_scope == "new_preorders":
            active_preorders = [
                po for po in self.store.list_preorders() if po.get("status") != "arrived"
            ]
            try:
                result = await extract_preorders_from_screenshots(
                    self.llm_client,
                    payload_attachments,
                    existing_preorders=active_preorders,
                    model=target_model,
                )
                self._persist_preorder_success(loaded_items, result)
            except asyncio.CancelledError:
                raise
            except (LLMError, LLMNotConfiguredError, ValueError) as exc:
                if len(loaded_items) > 1:
                    logger.warning(
                        "Multi-file preorder batch (%d items) failed (%s); falling back 1-by-1",
                        len(loaded_items),
                        exc,
                    )
                    for item, data_url in loaded_items:
                        await self._process_single_preorder_fallback(
                            item, data_url, active_preorders
                        )
                else:
                    item, _url = loaded_items[0]
                    self.store.fail_triage_item(int(item["id"]), str(exc))
            except Exception as exc:
                logger.exception("Unexpected error processing preorder triage batch")
                for item, _url in loaded_items:
                    self.store.fail_triage_item(int(item["id"]), f"Unexpected error: {exc}"[:240])
            return

        candidates = build_triage_candidates(self.store, scope=batch_scope)
        if not candidates:
            try:
                result = await extract_receipt_metadata_from_attachments(
                    self.llm_client,
                    payload_attachments,
                    model=target_model,
                )
                self._persist_metadata_only_success(loaded_items, result)
            except asyncio.CancelledError:
                raise
            except (LLMError, LLMNotConfiguredError, ValueError) as exc:
                if len(loaded_items) > 1:
                    logger.warning(
                        "Multi-file metadata-only batch (%d items) failed (%s); "
                        "falling back 1-by-1",
                        len(loaded_items),
                        exc,
                    )
                    for item, data_url in loaded_items:
                        await self._process_single_metadata_fallback(item, data_url)
                else:
                    item, _url = loaded_items[0]
                    self.store.fail_triage_item(int(item["id"]), str(exc))
            except Exception as exc:
                logger.exception("Unexpected error processing metadata-only triage batch")
                for item, _url in loaded_items:
                    self.store.fail_triage_item(int(item["id"]), f"Unexpected error: {exc}"[:240])
            return

        try:
            result = await extract_purchase_dates_from_screenshots(
                self.llm_client,
                payload_attachments,
                candidates,
                model=target_model,
            )
            self._persist_success(loaded_items, result)
        except asyncio.CancelledError:
            raise
        except (LLMError, LLMNotConfiguredError, ValueError) as exc:
            if len(loaded_items) > 1:
                logger.warning(
                    "Multi-file triage micro-batch (%d items) failed (%s); falling back 1-by-1",
                    len(loaded_items),
                    exc,
                )
                for item, data_url in loaded_items:
                    await self._process_single_fallback(item, data_url, candidates)
            else:
                item, _url = loaded_items[0]
                self.store.fail_triage_item(int(item["id"]), str(exc))
        except Exception as exc:
            logger.exception("Unexpected error processing triage batch")
            for item, _url in loaded_items:
                self.store.fail_triage_item(int(item["id"]), f"Unexpected error: {exc}"[:240])

    def _effective_model(self) -> str:
        return get_effective_default_llm_model(self.store, self.llm_client)

    async def _process_single_preorder_fallback(
        self,
        item: dict[str, Any],
        data_url: str,
        active_preorders: list[dict[str, Any]],
    ) -> None:
        item_id = int(item["id"])
        try:
            result = await extract_preorders_from_screenshots(
                self.llm_client,
                [(str(item["filename"]), data_url)],
                existing_preorders=active_preorders,
                model=self._effective_model(),
            )
            self._persist_preorder_success([(item, data_url)], result)
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            self.store.fail_triage_item(item_id, str(exc))

    def _persist_preorder_success(
        self,
        loaded_items: list[tuple[dict[str, Any], str]],
        result: dict[str, Any],
    ) -> None:
        raw_items = result.get("items") or []
        usage = result.get("usage") or {}
        raw_extracted = result.get("raw_extracted")

        if isinstance(raw_extracted, dict):
            for item, _url in loaded_items:
                if item.get("receipt_id") is not None:
                    self.store.update_receipt_extracted_json(int(item["receipt_id"]), raw_extracted)

        total_loaded = len(loaded_items)
        attributed: list[dict[str, Any]] = []
        draft_counts_by_item: dict[int, int] = {}
        for entry in raw_items:
            src_idx = int(entry.get("source_file_index") or 1)
            if src_idx < 1 or src_idx > total_loaded:
                src_idx = 1
            src_item = loaded_items[src_idx - 1][0]
            src_item_id = int(src_item["id"])
            src_receipt_id = (
                int(src_item["receipt_id"]) if src_item.get("receipt_id") is not None else None
            )
            draft_counts_by_item[src_item_id] = draft_counts_by_item.get(src_item_id, 0) + 1
            attributed.append(
                {
                    **entry,
                    "source_item_id": src_item_id,
                    "receipt_id": src_receipt_id,
                }
            )

        fx_rates = self.store.get_settings().get("fx_rates", {})
        enriched_drafts = compute_preorder_landed_usd(attributed, fx_rates)
        default_source_id = int(loaded_items[0][0]["id"])
        self.store.insert_triage_preorder_drafts(enriched_drafts, source_item_id=default_source_id)

        count = len(loaded_items)
        prompt_shares = _split_int(usage.get("prompt_tokens"), count)
        completion_shares = _split_int(usage.get("completion_tokens"), count)
        total_shares = _split_int(usage.get("total_tokens"), count)
        cost_shares = _split_float(usage.get("cost_usd"), count)
        model = usage.get("model") or self._effective_model()

        for idx, (item, _url) in enumerate(loaded_items):
            item_id = int(item["id"])
            self.store.complete_triage_item(
                item_id,
                match_count=draft_counts_by_item.get(item_id, 0),
                unmatched_count=0,
                prompt_tokens=prompt_shares[idx],
                completion_tokens=completion_shares[idx],
                total_tokens=total_shares[idx],
                cost_usd=cost_shares[idx],
                model=model,
            )

    async def _process_single_metadata_fallback(
        self,
        item: dict[str, Any],
        data_url: str,
    ) -> None:
        item_id = int(item["id"])
        try:
            result = await extract_receipt_metadata_from_attachments(
                self.llm_client,
                [(str(item["filename"]), data_url)],
                model=self._effective_model(),
            )
            self._persist_metadata_only_success([(item, data_url)], result)
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            self.store.fail_triage_item(item_id, str(exc))

    def _persist_metadata_only_success(
        self,
        loaded_items: list[tuple[dict[str, Any], str]],
        result: dict[str, Any],
    ) -> None:
        receipts = result.get("receipts") or []
        usage = result.get("usage") or {}
        by_idx: dict[int, dict[str, Any]] = {}
        for entry in receipts:
            if not isinstance(entry, dict):
                continue
            src_idx = int(entry.get("source_file_index") or 1)
            by_idx[src_idx] = _summary_from_order(entry)

        count = len(loaded_items)
        prompt_shares = _split_int(usage.get("prompt_tokens"), count)
        completion_shares = _split_int(usage.get("completion_tokens"), count)
        total_shares = _split_int(usage.get("total_tokens"), count)
        cost_shares = _split_float(usage.get("cost_usd"), count)
        model = usage.get("model") or self._effective_model()

        for pos, (item, _url) in enumerate(loaded_items):
            summary = by_idx.get(pos + 1)
            if item.get("receipt_id") is not None and _has_summary_values(summary):
                self.store.update_receipt_extracted_json(
                    int(item["receipt_id"]),
                    {"receipt_summary": summary},
                )
            self.store.complete_triage_item(
                int(item["id"]),
                match_count=0,
                unmatched_count=0,
                prompt_tokens=prompt_shares[pos],
                completion_tokens=completion_shares[pos],
                total_tokens=total_shares[pos],
                cost_usd=cost_shares[pos],
                model=model,
            )

    async def _process_single_fallback(
        self,
        item: dict[str, Any],
        data_url: str,
        candidates: list[dict[str, Any]],
    ) -> None:
        item_id = int(item["id"])
        try:
            result = await extract_purchase_dates_from_screenshots(
                self.llm_client,
                [(str(item["filename"]), data_url)],
                candidates,
                model=self._effective_model(),
            )
            self._persist_success([(item, data_url)], result)
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            self.store.fail_triage_item(item_id, str(exc))

    def _persist_success(
        self,
        loaded_items: list[tuple[dict[str, Any], str]],
        result: dict[str, Any],
    ) -> None:
        matches = result.get("matches") or []
        unmatched = result.get("unmatched") or []
        receipt_summaries = result.get("receipt_summaries") or {}
        usage = result.get("usage") or {}
        raw_extracted = result.get("raw_extracted")

        total_loaded = len(loaded_items)
        fallback_summary_by_idx: dict[int, dict[str, Any]] = {}
        for entry in (*matches, *unmatched):
            if not isinstance(entry, dict):
                continue
            src_idx = int(entry.get("source_file_index") or 1)
            if src_idx < 1 or src_idx > total_loaded:
                src_idx = 1
            if src_idx not in fallback_summary_by_idx:
                candidate_summary = _summary_from_order(entry)
                if _has_summary_values(candidate_summary):
                    fallback_summary_by_idx[src_idx] = candidate_summary

        for pos, (item, _url) in enumerate(loaded_items, 1):
            if item.get("receipt_id") is None:
                continue
            payload: dict[str, Any] = dict(raw_extracted) if isinstance(raw_extracted, dict) else {}
            explicit_summary = (
                receipt_summaries.get(pos) if isinstance(receipt_summaries, dict) else None
            )
            chosen_summary = (
                explicit_summary
                if _has_summary_values(explicit_summary)
                else fallback_summary_by_idx.get(pos)
            )
            if _has_summary_values(chosen_summary):
                payload["receipt_summary"] = chosen_summary
            if payload:
                self.store.update_receipt_extracted_json(int(item["receipt_id"]), payload)

        enriched_matches: list[dict[str, Any]] = []
        match_counts_by_item: dict[int, int] = {}
        for match in matches:
            src_idx = int(match.get("source_file_index") or 1)
            if src_idx < 1 or src_idx > total_loaded:
                src_idx = 1
            src_item = loaded_items[src_idx - 1][0]
            src_item_id = int(src_item["id"])
            src_receipt_id = (
                int(src_item["receipt_id"]) if src_item.get("receipt_id") is not None else None
            )
            match_counts_by_item[src_item_id] = match_counts_by_item.get(src_item_id, 0) + 1
            enriched_matches.append(
                {
                    **match,
                    "source_item_id": src_item_id,
                    "receipt_id": src_receipt_id,
                }
            )

        enriched_unmatched: list[dict[str, Any]] = []
        unmatched_counts_by_item: dict[int, int] = {}
        for u_item in unmatched:
            src_idx = int(u_item.get("source_file_index") or 1)
            if src_idx < 1 or src_idx > total_loaded:
                src_idx = 1
            src_item = loaded_items[src_idx - 1][0]
            src_item_id = int(src_item["id"])
            src_receipt_id = (
                int(src_item["receipt_id"]) if src_item.get("receipt_id") is not None else None
            )
            unmatched_counts_by_item[src_item_id] = unmatched_counts_by_item.get(src_item_id, 0) + 1
            enriched_unmatched.append(
                {
                    **u_item,
                    "source_item_id": src_item_id,
                    "receipt_id": src_receipt_id,
                }
            )

        default_source_id = int(loaded_items[0][0]["id"])
        self.store.upsert_triage_matches(enriched_matches, source_item_id=default_source_id)
        self.store.upsert_triage_unmatched(enriched_unmatched, source_item_id=default_source_id)

        count = len(loaded_items)
        prompt_shares = _split_int(usage.get("prompt_tokens"), count)
        completion_shares = _split_int(usage.get("completion_tokens"), count)
        total_shares = _split_int(usage.get("total_tokens"), count)
        cost_shares = _split_float(usage.get("cost_usd"), count)
        model = usage.get("model") or self._effective_model()

        for idx, (item, _url) in enumerate(loaded_items):
            item_id = int(item["id"])
            self.store.complete_triage_item(
                item_id,
                match_count=match_counts_by_item.get(item_id, 0),
                unmatched_count=unmatched_counts_by_item.get(item_id, 0),
                prompt_tokens=prompt_shares[idx],
                completion_tokens=completion_shares[idx],
                total_tokens=total_shares[idx],
                cost_usd=cost_shares[idx],
                model=model,
            )

    def get_state(self) -> dict[str, Any]:
        fx_rates = self.store.get_settings().get("fx_rates", {})
        raw_items = self.store.list_triage_queue_items()
        matches = self.store.list_triage_matches()
        unmatched = self.store.list_triage_unmatched(fx_rates=fx_rates)
        preorder_drafts = self.store.list_triage_preorder_drafts()

        counts = {"queued": 0, "scanning": 0, "done": 0, "error": 0, "total": len(raw_items)}
        prompt_sum = 0
        has_prompt = False
        completion_sum = 0
        has_completion = False
        total_sum = 0
        has_total = False
        cost_sum = 0.0
        has_cost = False
        last_model: str | None = None

        items_out: list[dict[str, Any]] = []
        for row in raw_items:
            status = str(row.get("status") or "queued")
            if status in counts:
                counts[status] += 1
            if row.get("prompt_tokens") is not None:
                prompt_sum += int(row["prompt_tokens"])
                has_prompt = True
            if row.get("completion_tokens") is not None:
                completion_sum += int(row["completion_tokens"])
                has_completion = True
            if row.get("total_tokens") is not None:
                total_sum += int(row["total_tokens"])
                has_total = True
            if row.get("cost_usd") is not None:
                cost_sum += float(row["cost_usd"])
                has_cost = True
            if row.get("model"):
                last_model = str(row["model"])
            receipt_id = int(row["receipt_id"]) if row.get("receipt_id") is not None else None
            items_out.append(
                {
                    "id": int(row["id"]),
                    "filename": str(row["filename"]),
                    "status": status,
                    "scope": str(row.get("scope") or "missing_dates"),
                    "receipt_id": receipt_id,
                    "content_type": row.get("content_type"),
                    "receipt_url": (
                        f"/api/receipts/{receipt_id}/file" if receipt_id is not None else None
                    ),
                    "match_count": int(row.get("match_count") or 0),
                    "unmatched_count": int(row.get("unmatched_count") or 0),
                    "total_tokens": row.get("total_tokens"),
                    "cost_usd": round(float(row["cost_usd"]), 8)
                    if row.get("cost_usd") is not None
                    else None,
                    "model": row.get("model"),
                    "error_message": row.get("error_message"),
                    "detected_summary": _parse_detected_summary(row.get("extracted_json")),
                    "created_at": str(row["created_at"]),
                    "updated_at": str(row["updated_at"]),
                }
            )

        running = bool(
            counts["queued"] > 0
            or counts["scanning"] > 0
            or (self._worker_task is not None and not self._worker_task.done())
            or any(not t.done() for t in self._active_batch_tasks)
        )

        effective_model = self._effective_model()
        return {
            "llm_configured": self.llm_client.is_configured,
            "llm_model": effective_model,
            "running": running,
            "counts": counts,
            "coverage": self.store.get_receipt_coverage(),
            "items": items_out,
            "matches": matches,
            "unmatched": unmatched,
            "preorder_drafts": preorder_drafts,
            "usage": {
                "model": last_model or effective_model,
                "prompt_tokens": prompt_sum if has_prompt else None,
                "completion_tokens": completion_sum if has_completion else None,
                "total_tokens": total_sum if has_total else None,
                "cost_usd": round(cost_sum, 8) if has_cost else None,
            },
        }
