from __future__ import annotations

import asyncio
import base64
import hashlib
import logging
from pathlib import Path
from typing import Any

from app.db import VinylStore
from app.services.llm_client import LLMClient, LLMError, LLMNotConfiguredError
from app.services.purchase_triage import (
    build_triage_candidates,
    decode_receipt_data_url_bytes,
    extract_purchase_dates_from_screenshots,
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

_CURRENCY_SYMBOLS = {
    "USD": "$",
    "CNY": "¥",
    "JPY": "¥",
    "EUR": "€",
    "GBP": "£",
}


def _format_currency_amount(amount: float, currency: str) -> str:
    code = currency.upper()
    sym = _CURRENCY_SYMBOLS.get(code)
    if sym:
        return f"{sym}{amount:.2f}"
    return f"{amount:.2f} {code}"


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
            raise LLMNotConfiguredError(
                "LLM provider is not configured. "
                "Set LLM_ENV_FILE or LLM_API_KEY / OPENROUTER_API_KEY."
            )
        if not files:
            raise ValueError("At least one screenshot or PDF receipt is required")

        # Validate every attachment before writing anything to disk or DB
        validated: list[tuple[str, bytes, str, str, str]] = []
        for idx, (filename, data_url) in enumerate(files, 1):
            raw_bytes, ext, content_type = decode_receipt_data_url_bytes(data_url)
            safe_name = (filename or f"receipt-{idx}.{ext}").strip()[:180] or f"receipt-{idx}.{ext}"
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
                    if scope in ("missing_dates", "missing_receipts")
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
                self.store.upsert_purchase(
                    release_id,
                    price_usd=float(purchase["price_usd"]),
                    retailer=str(purchase["retailer"]),
                    purchase_date=norm_date,
                    currency=str(purchase.get("currency") or "USD"),
                    original_amount=purchase.get("original_amount"),
                    notes=purchase.get("notes"),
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
                order_number = str(pending.get("order_number") or "").strip()
                non_usd_str = (
                    _format_currency_amount(effective_original, effective_currency)
                    if effective_currency != "USD" and effective_original is not None
                    else ""
                )
                if order_number and non_usd_str:
                    notes = f"Order #{order_number} ({non_usd_str})"
                elif order_number:
                    notes = f"Order #{order_number}"
                elif non_usd_str:
                    notes = non_usd_str
                else:
                    notes = None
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
        candidates = build_triage_candidates(self.store, scope=batch_scope)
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
        try:
            result = await extract_purchase_dates_from_screenshots(
                self.llm_client,
                payload_attachments,
                candidates,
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
        usage = result.get("usage") or {}
        raw_extracted = result.get("raw_extracted")

        if isinstance(raw_extracted, dict):
            for item, _url in loaded_items:
                if item.get("receipt_id") is not None:
                    self.store.update_receipt_extracted_json(int(item["receipt_id"]), raw_extracted)

        enriched_matches: list[dict[str, Any]] = []
        match_counts_by_item: dict[int, int] = {}
        total_loaded = len(loaded_items)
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

        default_source_id = int(loaded_items[0][0]["id"])
        self.store.upsert_triage_matches(enriched_matches, source_item_id=default_source_id)
        self.store.upsert_triage_unmatched(unmatched, source_item_id=default_source_id)

        count = len(loaded_items)
        prompt_shares = _split_int(usage.get("prompt_tokens"), count)
        completion_shares = _split_int(usage.get("completion_tokens"), count)
        total_shares = _split_int(usage.get("total_tokens"), count)
        cost_shares = _split_float(usage.get("cost_usd"), count)
        model = usage.get("model") or self.llm_client.default_model

        for idx, (item, _url) in enumerate(loaded_items):
            item_id = int(item["id"])
            self.store.complete_triage_item(
                item_id,
                match_count=match_counts_by_item.get(item_id, 0),
                unmatched_count=len(unmatched) if idx == 0 else 0,
                prompt_tokens=prompt_shares[idx],
                completion_tokens=completion_shares[idx],
                total_tokens=total_shares[idx],
                cost_usd=cost_shares[idx],
                model=model,
            )

    def get_state(self) -> dict[str, Any]:
        raw_items = self.store.list_triage_queue_items()
        matches = self.store.list_triage_matches()
        unmatched = self.store.list_triage_unmatched()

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

        return {
            "llm_configured": self.llm_client.is_configured,
            "llm_model": self.llm_client.default_model,
            "running": running,
            "counts": counts,
            "coverage": self.store.get_receipt_coverage(),
            "items": items_out,
            "matches": matches,
            "unmatched": unmatched,
            "usage": {
                "model": last_model or self.llm_client.default_model,
                "prompt_tokens": prompt_sum if has_prompt else None,
                "completion_tokens": completion_sum if has_completion else None,
                "total_tokens": total_sum if has_total else None,
                "cost_usd": round(cost_sum, 8) if has_cost else None,
            },
        }
