from __future__ import annotations

import asyncio
import base64
import logging
from pathlib import Path
from typing import Any
from uuid import uuid4

from app.db import VinylStore
from app.services.llm_client import LLMClient, LLMError, LLMNotConfiguredError
from app.services.purchase_triage import (
    build_missing_date_candidates,
    decode_image_data_url_bytes,
    extract_purchase_dates_from_screenshots,
)

logger = logging.getLogger(__name__)

_EXT_TO_MIME = {
    "png": "image/png",
    "jpg": "image/jpeg",
    "jpeg": "image/jpeg",
    "webp": "image/webp",
}


def _safe_unlink(path_str: str | None) -> None:
    if not path_str:
        return
    try:
        Path(path_str).unlink(missing_ok=True)
    except OSError:
        logger.warning("Failed to remove temporary triage image: %s", path_str)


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


def _read_image_as_data_url(path_str: str | None) -> str:
    if not path_str:
        raise ValueError("Queued screenshot file path is missing")
    path = Path(path_str)
    if not path.is_file():
        raise ValueError("Queued screenshot file is missing on disk")
    ext = path.suffix.lstrip(".").lower()
    mime = _EXT_TO_MIME.get(ext, "image/png")
    encoded = base64.b64encode(path.read_bytes()).decode("ascii")
    return f"data:{mime};base64,{encoded}"


class TriageQueueService:
    """Persistent SQLite-backed background queue for batched screenshot date extraction."""

    def __init__(
        self,
        store: VinylStore,
        llm_client: LLMClient,
        *,
        queue_dir: Path,
        batch_size: int = 3,
        max_concurrency: int = 2,
    ) -> None:
        self.store = store
        self.llm_client = llm_client
        self.queue_dir = Path(queue_dir)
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

    def enqueue(self, images: list[tuple[str, str]]) -> dict[str, Any]:
        if not self.llm_client.is_configured:
            raise LLMNotConfiguredError(
                "LLM provider is not configured. "
                "Set LLM_ENV_FILE or LLM_API_KEY / OPENROUTER_API_KEY."
            )
        if not images:
            raise ValueError("At least one screenshot image is required")

        # Validate every image before writing anything to disk or DB
        validated: list[tuple[str, bytes, str]] = []
        for idx, (filename, data_url) in enumerate(images, 1):
            raw_bytes, ext, _mime = decode_image_data_url_bytes(data_url)
            safe_name = (filename or f"screenshot-{idx}").strip()[:180] or f"screenshot-{idx}"
            validated.append((safe_name, raw_bytes, ext))

        self.queue_dir.mkdir(parents=True, exist_ok=True)
        to_insert: list[dict[str, str]] = []
        written_paths: list[str] = []
        try:
            for safe_name, raw_bytes, ext in validated:
                dest = self.queue_dir / f"{uuid4().hex}.{ext}"
                dest.write_bytes(raw_bytes)
                written_paths.append(str(dest))
                to_insert.append({"filename": safe_name, "file_path": str(dest)})
            self.store.enqueue_triage_items(to_insert)
        except Exception:
            for p in written_paths:
                _safe_unlink(p)
            raise

        self._ensure_worker()
        return self.get_state()

    async def clear(self) -> dict[str, Any]:
        await self._cancel_tasks()
        paths = self.store.clear_triage_queue()
        for path_str in paths:
            _safe_unlink(path_str)
        if self.queue_dir.is_dir():
            for leftover in self.queue_dir.iterdir():
                if leftover.is_file():
                    _safe_unlink(str(leftover))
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
        candidates = build_missing_date_candidates(self.store)
        loaded_images: list[tuple[dict[str, Any], str]] = []

        for item in batch:
            try:
                data_url = _read_image_as_data_url(item.get("file_path"))
                loaded_images.append((item, data_url))
            except ValueError as exc:
                self.store.fail_triage_item(int(item["id"]), str(exc))
                _safe_unlink(item.get("file_path"))

        if not loaded_images:
            return

        payload_images = [(str(item["filename"]), data_url) for item, data_url in loaded_images]
        try:
            result = await extract_purchase_dates_from_screenshots(
                self.llm_client,
                payload_images,
                candidates,
            )
            self._persist_success(loaded_images, result)
        except asyncio.CancelledError:
            raise
        except (LLMError, LLMNotConfiguredError, ValueError) as exc:
            if len(loaded_images) > 1:
                logger.warning(
                    "Multi-image triage micro-batch (%d items) failed (%s); falling back 1-by-1",
                    len(loaded_images),
                    exc,
                )
                for item, data_url in loaded_images:
                    await self._process_single_fallback(item, data_url, candidates)
            else:
                item, _url = loaded_images[0]
                self.store.fail_triage_item(int(item["id"]), str(exc))
                _safe_unlink(item.get("file_path"))
        except Exception as exc:
            logger.exception("Unexpected error processing triage batch")
            for item, _url in loaded_images:
                self.store.fail_triage_item(int(item["id"]), f"Unexpected error: {exc}"[:240])
                _safe_unlink(item.get("file_path"))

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
            _safe_unlink(item.get("file_path"))

    def _persist_success(
        self,
        loaded_images: list[tuple[dict[str, Any], str]],
        result: dict[str, Any],
    ) -> None:
        matches = result.get("matches") or []
        unmatched = result.get("unmatched") or []
        usage = result.get("usage") or {}
        source_id = int(loaded_images[0][0]["id"])

        self.store.upsert_triage_matches(matches, source_item_id=source_id)
        self.store.upsert_triage_unmatched(unmatched, source_item_id=source_id)

        count = len(loaded_images)
        prompt_shares = _split_int(usage.get("prompt_tokens"), count)
        completion_shares = _split_int(usage.get("completion_tokens"), count)
        total_shares = _split_int(usage.get("total_tokens"), count)
        cost_shares = _split_float(usage.get("cost_usd"), count)
        model = usage.get("model") or self.llm_client.default_model

        for idx, (item, _url) in enumerate(loaded_images):
            self.store.complete_triage_item(
                int(item["id"]),
                match_count=len(matches) if idx == 0 else 0,
                unmatched_count=len(unmatched) if idx == 0 else 0,
                prompt_tokens=prompt_shares[idx],
                completion_tokens=completion_shares[idx],
                total_tokens=total_shares[idx],
                cost_usd=cost_shares[idx],
                model=model,
            )
            _safe_unlink(item.get("file_path"))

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
            items_out.append(
                {
                    "id": int(row["id"]),
                    "filename": str(row["filename"]),
                    "status": status,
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
