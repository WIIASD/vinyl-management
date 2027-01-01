from __future__ import annotations

import base64
import binascii
import json
import logging
import re
from datetime import datetime
from typing import Any

from app.db import VinylStore, build_order_notes
from app.services.cover_service import inspect_image_bytes
from app.services.llm_client import LLMClient

logger = logging.getLogger(__name__)

MAX_CANDIDATES = 250
MAX_UNMATCHED = 30
MAX_PDF_BYTES = 15 * 1024 * 1024
_CONFIDENCE_RANK = {"low": 1, "medium": 2, "high": 3}

_DATA_URL_RE = re.compile(
    r"^data:(?P<mime>(?:image/[a-zA-Z0-9.+-]+|application/(?:x-)?pdf|"
    r"application/octet-stream|binary/octet-stream))?"
    r"(?:;\s*[^;,=]+=[^;,]+)*;\s*base64,(?P<b64>.*)$",
    re.DOTALL | re.IGNORECASE,
)
_ISO_DATE_RE = re.compile(r"^\s*(\d{4})[-/](\d{1,2})[-/](\d{1,2})\s*$")
_US_DATE_RE = re.compile(r"^\s*(\d{1,2})/(\d{1,2})/(\d{4})\s*$")
_CJK_DATE_RE = re.compile(r"^\s*(\d{4})年(\d{1,2})月(\d{1,2})日?\s*$")

_SYSTEM_PROMPT = (
    "You extract original ORDER / PURCHASE dates and structured order details from one or more "
    "order-history screenshots or PDF receipts/invoices (Shopify, Gmail print-to-PDF, Amazon, "
    "Discogs, PlayAsia, Xianyu, etc., in English, Japanese, or Chinese) and match them to a "
    "candidate list of vinyl records (missing purchase dates and/or missing archived receipts).\n"
    "Rules:\n"
    "- Always use the ORDER / PURCHASE / PAYMENT date (e.g. `下单时间`, `付款时间`, `注文日` on "
    "Xianyu, Taobao, Mercari, or Amazon JP), NOT the transaction completion date (`成交时间`), "
    "ship date (`发货时间`), delivery date, arrival date, or release date.\n"
    "- Some candidates may already include `existing_date` (receipt backfill mode); still match "
    "them so the receipt and order details can be linked.\n"
    "- Some candidates may have `unpriced: true` (`price_usd: null`, newly synced releases "
    "without a purchase entry yet); still match them so the receipt and order details can "
    "create a purchase entry.\n"
    "- Match titles and artist names across English, Chinese, and Japanese translations/scripts "
    "(e.g., localized storefront titles or artist names against Discogs entries).\n"
    "- Only emit a match if it corresponds to a release_id in the provided candidates list.\n"
    "- Match primarily by album/soundtrack TITLE and ARTIST (plus retailer/order number when "
    "shown). Do NOT reject or mis-match a release just because the candidate's `price_usd` "
    "differs from a multi-item receipt's `order_total` (e.g. a split ledger price on a "
    "multi-item order).\n"
    "- Set `source_file_index` to the 1-based attachment index where the order appears (1..N). "
    "Never set `source_file_index` to 0 — only report orders actually printed inside an attached "
    "file, never echo candidates that do not appear in the attachment.\n"
    "- Extract nullable order fields when clearly visible: `order_number`, `retailer_detected`, "
    "`currency` (3-letter code like USD/JPY/CNY/EUR/GBP), `item_price`, `shipping_cost`, "
    "`tax_amount`, and `order_total`. Return null for any field not clearly shown.\n"
    "- On multi-item orders, `item_price` MUST be THIS specific matched release's individual "
    "line-item price (NOT the combined order subtotal across multiple items); set `item_price` "
    "to null if only a combined total is visible. `shipping_cost`, `tax_amount`, and `order_total` "
    "are the order-level shipping, tax, and grand total shown on the receipt.\n"
    "- Never invent a release_id. List each distinct unmatched music/vinyl order only once in "
    "`unmatched`, capped at 10 items (skip unrelated non-music orders when many appear). "
    "For each unmatched music/vinyl order, also extract nullable `retailer_detected`, "
    "`order_number`, `expected_ship_date` (e.g. `2027-Q2`, `2027-05`, `2027-05-15`), "
    "`currency`, `item_price`, `shipping_cost`, `tax_amount`, and `order_total`.\n"
    "- If no orders or dates are readable in an attachment or blank page, return empty arrays; "
    "never fabricate placeholder orders.\n"
    "- Keep each `evidence` string short (<= 80 characters).\n"
    "- Also emit one entry in `receipt_summaries` per attached file (`source_file_index` 1..N) "
    "capturing receipt-level `purchase_date` (or null), `retailer_detected`, `order_number`, "
    "`currency`, `item_price`, `shipping_cost`, `tax_amount`, `order_total`, and short "
    "`evidence` (<= 80 chars) — even if the attachment has no album title (e.g. PayPal, "
    "Google Pay, bank/card statement clips) or matches no candidate.\n"
    "- Output strictly a JSON object matching the schema.\n"
)

_RECEIPT_SUMMARY_PROPERTIES: dict[str, Any] = {
    "source_file_index": {"type": "integer"},
    "purchase_date": {"type": ["string", "null"]},
    "retailer_detected": {"type": ["string", "null"]},
    "order_number": {"type": ["string", "null"]},
    "currency": {"type": ["string", "null"]},
    "item_price": {"type": ["number", "null"]},
    "shipping_cost": {"type": ["number", "null"]},
    "tax_amount": {"type": ["number", "null"]},
    "order_total": {"type": ["number", "null"]},
    "evidence": {"type": "string"},
}

_RECEIPT_SUMMARY_REQUIRED: list[str] = list(_RECEIPT_SUMMARY_PROPERTIES.keys())

_RECEIPT_METADATA_SYSTEM_PROMPT = (
    "You extract receipt-level metadata from one or more receipt images or PDFs "
    "(storefront invoices, Gmail print-to-PDF, PayPal, Google Pay, bank/credit-card "
    "statement clips, Amazon, Discogs, PlayAsia, Xianyu, etc., in English, Japanese, "
    "or Chinese) — even when NO album or product title is shown.\n"
    "Rules:\n"
    "- Emit one entry in `receipts` for each attached file with its 1-based "
    "`source_file_index` (1..N).\n"
    "- Always put the ORDER / PURCHASE / PAYMENT date (e.g. `下单时间`, `付款时间`, `注文日` on "
    "Xianyu, Taobao, Mercari, or Amazon JP) in `purchase_date` (`YYYY-MM-DD`, or null if "
    "missing). NEVER use transaction completion (`成交时间`), ship (`发货时间`), delivery, "
    "arrival, or release dates.\n"
    "- Extract nullable fields when clearly visible: `retailer_detected` (merchant or "
    "payment counterparty), `order_number` (order/transaction/invoice ID), `currency` "
    "(3-letter ISO code like USD/JPY/CNY/EUR/GBP), `item_price`, `shipping_cost`, "
    "`tax_amount`, and `order_total`.\n"
    "- On generic payment clips (PayPal / Google Pay / card statement) with only a "
    "charge amount, put that amount in `order_total` and leave `item_price` null unless "
    "explicitly broken out.\n"
    "- Keep each `evidence` string short (<= 80 characters).\n"
    "- If nothing readable appears in an attachment, emit null fields and empty `evidence`.\n"
    "- Output strictly a JSON object matching the schema.\n"
)

_RECEIPT_METADATA_JSON_SCHEMA: dict[str, Any] = {
    "name": "receipt_metadata_extraction",
    "strict": True,
    "schema": {
        "type": "object",
        "properties": {
            "receipts": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": _RECEIPT_SUMMARY_PROPERTIES,
                    "required": _RECEIPT_SUMMARY_REQUIRED,
                    "additionalProperties": False,
                },
            },
        },
        "required": ["receipts"],
        "additionalProperties": False,
    },
}

_TRIAGE_JSON_SCHEMA: dict[str, Any] = {
    "name": "purchase_date_triage",
    "strict": True,
    "schema": {
        "type": "object",
        "properties": {
            "matches": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {
                        "release_id": {"type": "integer"},
                        "purchase_date": {"type": "string"},
                        "confidence": {"type": "string", "enum": ["high", "medium", "low"]},
                        "evidence": {"type": "string"},
                        "source_file_index": {"type": "integer"},
                        "order_number": {"type": ["string", "null"]},
                        "retailer_detected": {"type": ["string", "null"]},
                        "currency": {"type": ["string", "null"]},
                        "item_price": {"type": ["number", "null"]},
                        "shipping_cost": {"type": ["number", "null"]},
                        "tax_amount": {"type": ["number", "null"]},
                        "order_total": {"type": ["number", "null"]},
                    },
                    "required": [
                        "release_id",
                        "purchase_date",
                        "confidence",
                        "evidence",
                        "source_file_index",
                        "order_number",
                        "retailer_detected",
                        "currency",
                        "item_price",
                        "shipping_cost",
                        "tax_amount",
                        "order_total",
                    ],
                    "additionalProperties": False,
                },
            },
            "unmatched": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {
                        "label": {"type": "string"},
                        "purchase_date": {"type": ["string", "null"]},
                        "evidence": {"type": "string"},
                        "source_file_index": {"type": "integer"},
                        "retailer_detected": {"type": ["string", "null"]},
                        "order_number": {"type": ["string", "null"]},
                        "expected_ship_date": {"type": ["string", "null"]},
                        "currency": {"type": ["string", "null"]},
                        "item_price": {"type": ["number", "null"]},
                        "shipping_cost": {"type": ["number", "null"]},
                        "tax_amount": {"type": ["number", "null"]},
                        "order_total": {"type": ["number", "null"]},
                    },
                    "required": [
                        "label",
                        "purchase_date",
                        "evidence",
                        "source_file_index",
                        "retailer_detected",
                        "order_number",
                        "expected_ship_date",
                        "currency",
                        "item_price",
                        "shipping_cost",
                        "tax_amount",
                        "order_total",
                    ],
                    "additionalProperties": False,
                },
            },
            "receipt_summaries": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": _RECEIPT_SUMMARY_PROPERTIES,
                    "required": _RECEIPT_SUMMARY_REQUIRED,
                    "additionalProperties": False,
                },
            },
        },
        "required": ["matches", "unmatched", "receipt_summaries"],
        "additionalProperties": False,
    },
}

_PREORDER_SYSTEM_PROMPT = (
    "You extract vinyl/music ORDER or PRE-ORDER confirmation details from one or more "
    "order-confirmation screenshots or PDF receipts/invoices (Shopify, Bandcamp, PlayAsia, Amazon, "
    "Laced, Mondo, CDJapan, Tower Records, Xianyu, Gmail print-to-PDF, etc., in English, Japanese, "
    "or Chinese).\n"
    "Rules:\n"
    "- Emit one entry in `items` for each distinct vinyl/music item shown in the attachments. "
    "Skip non-music items, ads, shipping insurance, and unrelated email footers. If a single "
    "bundle listing does not name individual album titles (e.g. \"2 vinyl bundle\"), emit one "
    "entry for the bundle rather than inventing or hallucinating titles.\n"
    "- `title`: concise album/soundtrack/vinyl title (include edition only if clearly part of the "
    "item name).\n"
    "- `retailer`: storefront or seller name (empty string if unreadable).\n"
    "- `order_date`: ALWAYS the ORDER / PURCHASE / PAYMENT date (e.g. `下单时间`, `付款时间`, "
    "`注文日` on Xianyu, Taobao, Mercari, or Amazon JP) in `YYYY-MM-DD`, or `null` if missing. "
    "NEVER use transaction completion (`成交时间`), ship (`发货时间`), delivery, arrival, "
    "estimated ship, release date, or dispatch window for `order_date`.\n"
    "- `expected_ship_date`: optional estimated ship/delivery/release window string if shown "
    "(e.g. `2027-Q2`, `2027-05`, `2027-05-15`), else `null`.\n"
    "- `order_number`, `currency` (3-letter ISO code like USD/JPY/CNY/EUR/GBP), `item_price`, "
    "`shipping_cost`, `tax_amount`, `order_total`: nullable; return `null` for any field not "
    "clearly visible.\n"
    "- On multi-item orders, `item_price` MUST be THAT specific item's individual line-item price "
    "(set `item_price` to `null` if only a combined total is visible), while `shipping_cost`, "
    "`tax_amount`, and `order_total` are the order-level shipping, tax, and grand total.\n"
    "- Set `source_file_index` to the 1-based attachment index where the item appears (1..N). "
    "Never echo items from `existing_preorders` unless they actually appear in an attached file.\n"
    "- If no vinyl/music order or pre-order items are readable in an attachment or blank page, "
    'return `{"items": []}`.\n'
    "- Keep each `evidence` string short (<= 80 characters).\n"
    "- Output strictly a JSON object matching the schema.\n"
)

_PREORDER_JSON_SCHEMA: dict[str, Any] = {
    "name": "preorder_receipt_extraction",
    "strict": True,
    "schema": {
        "type": "object",
        "properties": {
            "items": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {
                        "title": {"type": "string"},
                        "retailer": {"type": "string"},
                        "order_date": {"type": ["string", "null"]},
                        "expected_ship_date": {"type": ["string", "null"]},
                        "order_number": {"type": ["string", "null"]},
                        "currency": {"type": ["string", "null"]},
                        "item_price": {"type": ["number", "null"]},
                        "shipping_cost": {"type": ["number", "null"]},
                        "tax_amount": {"type": ["number", "null"]},
                        "order_total": {"type": ["number", "null"]},
                        "confidence": {"type": "string", "enum": ["high", "medium", "low"]},
                        "evidence": {"type": "string"},
                        "source_file_index": {"type": "integer"},
                    },
                    "required": [
                        "title",
                        "retailer",
                        "order_date",
                        "expected_ship_date",
                        "order_number",
                        "currency",
                        "item_price",
                        "shipping_cost",
                        "tax_amount",
                        "order_total",
                        "confidence",
                        "evidence",
                        "source_file_index",
                    ],
                    "additionalProperties": False,
                },
            },
        },
        "required": ["items"],
        "additionalProperties": False,
    },
}


def decode_receipt_data_url_bytes(data_url: str) -> tuple[bytes, str, str]:
    """Validate a base64 image or PDF data URL and return (raw_bytes, ext, content_type)."""
    cleaned = (data_url or "").strip()
    match = _DATA_URL_RE.match(cleaned)
    if not match:
        logger.warning(
            "Rejected receipt data URL header: %r (len=%d)",
            cleaned.split(",", 1)[0][:80],
            len(cleaned),
        )
        raise ValueError("Expected a base64-encoded image (JPEG, PNG, WebP) or PDF data URL")

    raw_b64 = re.sub(r"\s+", "", match.group("b64"))
    if not raw_b64:
        raise ValueError("Receipt file is empty (0 bytes)")
    try:
        raw_bytes = base64.b64decode(raw_b64, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise ValueError("Receipt data URL contains invalid base64 payload") from exc

    if not raw_bytes:
        raise ValueError("Receipt file is empty (0 bytes)")

    pdf_idx = raw_bytes[:1024].find(b"%PDF-")
    if pdf_idx != -1:
        pdf_bytes = raw_bytes[pdf_idx:]
        if len(pdf_bytes) > MAX_PDF_BYTES:
            raise ValueError("PDF receipt exceeds maximum allowed size (15 MB)")
        return pdf_bytes, "pdf", "application/pdf"

    ext, content_type, _w, _h = inspect_image_bytes(raw_bytes)
    return raw_bytes, ext, content_type


def decode_image_data_url_bytes(image_data_url: str) -> tuple[bytes, str, str]:
    """Backward-compatible alias for receipt (image or PDF) decoding."""
    return decode_receipt_data_url_bytes(image_data_url)


def decode_and_validate_image_data_url(image_data_url: str) -> str:
    """Validate a base64 image or PDF data URL and return a normalized data URL."""
    raw_bytes, _ext, content_type = decode_receipt_data_url_bytes(image_data_url)
    normalized_b64 = base64.b64encode(raw_bytes).decode("ascii")
    return f"data:{content_type};base64,{normalized_b64}"


def build_triage_candidates(
    store: VinylStore,
    *,
    scope: str = "missing_dates",
) -> list[dict[str, Any]]:
    """Build candidate dicts for missing-date triage or full receipt backfill."""
    releases = store.list_releases()
    purchases = store.list_purchases()
    linked_ids: set[int] = set()
    if scope == "missing_receipts":
        with store.connect() as conn:
            linked_ids = {
                int(r["release_id"])
                for r in conn.execute("SELECT DISTINCT release_id FROM release_receipts").fetchall()
            }

    candidates: list[dict[str, Any]] = []
    for rel in releases:
        rid = int(rel["release_id"])
        purchase = purchases.get(rid)
        if not purchase:
            if scope != "missing_receipts" or rid in linked_ids:
                continue
            cleaned_rel_note = (rel.get("notes_text") or "").strip()
            candidates.append(
                {
                    "release_id": rid,
                    "title": rel["title"],
                    "artists": rel.get("artists") or [],
                    "retailer": "",
                    "price_usd": None,
                    "notes": cleaned_rel_note,
                    "existing_date": None,
                    "date_added": rel.get("date_added") or "",
                    "unpriced": True,
                }
            )
            continue
        existing_date = (purchase.get("purchase_date") or "").strip() or None
        if scope == "missing_receipts":
            if rid in linked_ids or purchase.get("no_receipt"):
                continue
        else:
            if existing_date:
                continue
        note_parts: list[str] = []
        for raw_note in (purchase.get("notes") or "", rel.get("notes_text") or ""):
            cleaned = raw_note.strip()
            if cleaned and cleaned not in note_parts:
                note_parts.append(cleaned)
        combined_notes = " | ".join(note_parts)
        candidates.append(
            {
                "release_id": rid,
                "title": rel["title"],
                "artists": rel.get("artists") or [],
                "retailer": purchase.get("retailer") or "",
                "price_usd": float(purchase.get("price_usd") or 0.0),
                "notes": combined_notes,
                "existing_date": existing_date,
                "date_added": rel.get("date_added") or "",
            }
        )
    if scope == "missing_receipts":
        # Prioritize unpriced & missing-date items first, then newest date_added desc
        missing_group = sorted(
            [c for c in candidates if c.get("unpriced") or not c["existing_date"]],
            key=lambda c: c["date_added"],
            reverse=True,
        )
        dated_group = sorted(
            [c for c in candidates if not c.get("unpriced") and c["existing_date"]],
            key=lambda c: c["date_added"],
            reverse=True,
        )
        return missing_group + dated_group
    candidates.sort(key=lambda c: c["date_added"], reverse=True)
    return candidates


def build_missing_date_candidates(store: VinylStore) -> list[dict[str, Any]]:
    """Build deduped missing-date candidate dicts sorted by newest date_added first."""
    return build_triage_candidates(store, scope="missing_dates")


def normalize_iso_date(raw: Any) -> str | None:
    """Normalize common date formats (ISO, YYYY/MM/DD, M/D/YYYY, CJK) to YYYY-MM-DD."""
    if raw is None or not isinstance(raw, str):
        return None
    text = raw.strip()
    if not text:
        return None

    year = month = day = 0
    m = _ISO_DATE_RE.match(text)
    if m:
        year, month, day = int(m.group(1)), int(m.group(2)), int(m.group(3))
    else:
        m = _US_DATE_RE.match(text)
        if m:
            month, day, year = int(m.group(1)), int(m.group(2)), int(m.group(3))
        else:
            m = _CJK_DATE_RE.match(text)
            if m:
                year, month, day = int(m.group(1)), int(m.group(2)), int(m.group(3))
            else:
                return None

    if year < 1990 or year > 2100:
        return None
    try:
        validated = datetime.strptime(f"{year:04d}-{month:02d}-{day:02d}", "%Y-%m-%d")
    except ValueError:
        return None
    return validated.strftime("%Y-%m-%d")


def _normalize_confidence(raw: Any) -> str:
    val = str(raw or "").strip().lower()
    if val in _CONFIDENCE_RANK:
        return val
    return "medium"


def _parse_release_id(raw: Any) -> int | None:
    if isinstance(raw, bool) or raw is None:
        return None
    if isinstance(raw, int):
        return raw
    if isinstance(raw, str) and raw.strip().isdigit():
        return int(raw.strip())
    return None


def _normalize_optional_text(raw: Any, max_len: int = 120) -> str | None:
    if raw is None:
        return None
    cleaned = str(raw).strip()
    return cleaned[:max_len] if cleaned else None


def _normalize_currency(raw: Any) -> str | None:
    if raw is None:
        return None
    cleaned = str(raw).strip().upper()
    if len(cleaned) == 3 and cleaned.isalpha():
        return cleaned
    return None


def _normalize_non_negative_float(raw: Any) -> float | None:
    if raw is None or isinstance(raw, bool):
        return None
    try:
        val = float(raw)
    except (TypeError, ValueError):
        return None
    if val < 0:
        return None
    return round(val, 2)


def _normalize_source_index(raw: Any, total: int) -> int:
    if total <= 1:
        return 1
    if isinstance(raw, bool) or raw is None:
        return 1
    try:
        idx = int(raw)
    except (TypeError, ValueError):
        return 1
    if 1 <= idx <= total:
        return idx
    return 1


def _compact_candidates(candidates: list[dict[str, Any]]) -> list[dict[str, Any]]:
    capped = candidates[:MAX_CANDIDATES]
    note_limit = 90 if len(capped) > 50 else 120
    compact: list[dict[str, Any]] = []
    for item in capped:
        notes = str(item.get("notes") or "").strip()
        if len(notes) > note_limit:
            notes = notes[: note_limit - 3] + "..."
        raw_price = item.get("price_usd")
        row: dict[str, Any] = {
            "release_id": int(item["release_id"]),
            "title": str(item.get("title") or ""),
            "artists": [str(a) for a in (item.get("artists") or [])[:4]],
            "retailer": str(item.get("retailer") or ""),
            "price_usd": round(float(raw_price), 2) if raw_price is not None else None,
            "notes": notes,
        }
        if item.get("unpriced"):
            row["unpriced"] = True
        if item.get("existing_date"):
            row["existing_date"] = str(item["existing_date"])
        compact.append(row)
    return compact


def _normalize_receipt_summary(entry: dict[str, Any]) -> dict[str, Any]:
    return {
        "purchase_date": normalize_iso_date(entry.get("purchase_date")),
        "order_number": _normalize_optional_text(entry.get("order_number"), 120),
        "retailer_detected": _normalize_optional_text(entry.get("retailer_detected"), 120),
        "currency": _normalize_currency(entry.get("currency")),
        "item_price": _normalize_non_negative_float(entry.get("item_price")),
        "shipping_cost": _normalize_non_negative_float(entry.get("shipping_cost")),
        "tax_amount": _normalize_non_negative_float(entry.get("tax_amount")),
        "order_total": _normalize_non_negative_float(entry.get("order_total")),
        "evidence": str(entry.get("evidence") or "").strip()[:80],
    }


def _normalize_attachment_inputs(
    images: list[tuple[str, str]],
) -> tuple[list[tuple[str, str, str]], bool]:
    normalized_items: list[tuple[str, str, str]] = []
    has_pdf = False
    for idx, (label, data_url) in enumerate(images, 1):
        raw_bytes, _ext, content_type = decode_receipt_data_url_bytes(data_url)
        if content_type == "application/pdf":
            has_pdf = True
        norm_url = f"data:{content_type};base64,{base64.b64encode(raw_bytes).decode('ascii')}"
        safe_label = str(label or f"attachment-{idx}")
        normalized_items.append((safe_label, content_type, norm_url))
    return normalized_items, has_pdf


def _append_attachment_parts(
    user_content: list[dict[str, Any]],
    normalized_items: list[tuple[str, str, str]],
) -> None:
    for idx, (label, content_type, normalized_url) in enumerate(normalized_items, 1):
        user_content.append({"type": "text", "text": f"Attachment {idx} ({label}):"})
        if content_type == "application/pdf":
            user_content.append(
                {
                    "type": "file",
                    "file": {
                        "filename": label,
                        "file_data": normalized_url,
                    },
                }
            )
        else:
            user_content.append({"type": "image_url", "image_url": {"url": normalized_url}})


async def extract_receipt_metadata_from_attachments(
    llm_client: LLMClient,
    images: list[tuple[str, str]],
    *,
    model: str | None = None,
) -> dict[str, Any]:
    """Extract receipt-level metadata (works for title-less PayPal/card clips & PDFs)."""
    if not images:
        raise ValueError("At least one screenshot or PDF receipt is required")

    normalized_items, has_pdf = _normalize_attachment_inputs(images)
    count_label = (
        "this attachment"
        if len(normalized_items) == 1
        else f"all {len(normalized_items)} attachments below"
    )
    user_content: list[dict[str, Any]] = [
        {
            "type": "text",
            "text": (
                "Extract receipt metadata (merchant, order date, order #, currency, totals) "
                f"from {count_label}."
            ),
        }
    ]
    _append_attachment_parts(user_content, normalized_items)

    messages: list[dict[str, Any]] = [
        {"role": "system", "content": _RECEIPT_METADATA_SYSTEM_PROMPT},
        {"role": "user", "content": user_content},
    ]

    max_tokens = 2048 if len(normalized_items) == 1 else 4096
    plugins = [{"id": "file-parser", "pdf": {"engine": "native"}}] if has_pdf else None
    parsed, usage = await llm_client.chat_json(
        messages,
        max_tokens=max_tokens,
        temperature=0.0,
        model=model,
        json_schema=_RECEIPT_METADATA_JSON_SCHEMA,
        plugins=plugins,
    )

    total_attachments = len(normalized_items)
    receipts_out: list[dict[str, Any]] = []
    raw_receipts = parsed.get("receipts")
    if isinstance(raw_receipts, list):
        seen_indices: set[int] = set()
        for entry in raw_receipts:
            if not isinstance(entry, dict):
                continue
            src_raw = entry.get("source_file_index")
            if isinstance(src_raw, int) and not isinstance(src_raw, bool):
                if src_raw < 1 or src_raw > total_attachments:
                    continue
            src_idx = _normalize_source_index(src_raw, total_attachments)
            if src_idx in seen_indices:
                continue
            seen_indices.add(src_idx)
            receipts_out.append(
                {
                    "source_file_index": src_idx,
                    **_normalize_receipt_summary(entry),
                }
            )
        receipts_out.sort(key=lambda r: r["source_file_index"])

    return {
        "receipts": receipts_out,
        "usage": usage,
        "raw_extracted": parsed,
    }


async def extract_purchase_dates_from_screenshots(
    llm_client: LLMClient,
    images: list[tuple[str, str]],
    candidates: list[dict[str, Any]],
    *,
    model: str | None = None,
) -> dict[str, Any]:
    """Send one or more buying-history screenshots or PDF receipts to the vision LLM."""
    if not images:
        raise ValueError("At least one screenshot or PDF receipt is required")

    normalized_items, has_pdf = _normalize_attachment_inputs(images)

    compact = _compact_candidates(candidates)
    valid_by_id = {int(c["release_id"]): c for c in compact}

    if not valid_by_id:
        return {
            "matches": [],
            "unmatched": [],
            "receipt_summaries": {},
            "usage": {
                "model": (model or llm_client.default_model).strip(),
                "prompt_tokens": 0,
                "completion_tokens": 0,
                "total_tokens": 0,
                "cost_usd": 0.0,
            },
            "candidates_considered": 0,
            "raw_extracted": {"matches": [], "unmatched": [], "receipt_summaries": []},
        }

    candidates_json = json.dumps(compact, ensure_ascii=False)
    count_label = (
        "this attachment"
        if len(normalized_items) == 1
        else f"all {len(normalized_items)} attachments below"
    )
    user_content: list[dict[str, Any]] = [
        {
            "type": "text",
            "text": (
                "Candidate releases needing purchase/receipt matching (JSON):\n"
                f"{candidates_json}\n\n"
                f"Match any visible order dates and extract order details from {count_label}."
            ),
        }
    ]
    _append_attachment_parts(user_content, normalized_items)

    messages: list[dict[str, Any]] = [
        {"role": "system", "content": _SYSTEM_PROMPT},
        {"role": "user", "content": user_content},
    ]

    max_tokens = 4096 if len(normalized_items) == 1 else 6144
    plugins = [{"id": "file-parser", "pdf": {"engine": "native"}}] if has_pdf else None
    parsed, usage = await llm_client.chat_json(
        messages,
        max_tokens=max_tokens,
        temperature=0.0,
        model=model,
        json_schema=_TRIAGE_JSON_SCHEMA,
        plugins=plugins,
    )

    total_attachments = len(normalized_items)
    matches_by_id: dict[int, dict[str, Any]] = {}
    unmatched: list[dict[str, Any]] = []

    raw_matches = parsed.get("matches")
    if isinstance(raw_matches, list):
        for entry in raw_matches:
            if not isinstance(entry, dict):
                continue
            rid = _parse_release_id(entry.get("release_id"))
            norm_date = normalize_iso_date(entry.get("purchase_date"))
            evidence = str(entry.get("evidence") or "").strip()[:240]
            if rid is None or rid not in valid_by_id:
                label = (
                    str(entry.get("title") or entry.get("label") or f"release_id {rid}").strip()[
                        :160
                    ]
                    if rid is not None
                    else str(entry.get("title") or entry.get("label") or "Unknown order").strip()[
                        :160
                    ]
                )
                unmatched.append(
                    {
                        "label": label or "Unknown order",
                        "purchase_date": norm_date,
                        "evidence": evidence,
                        "source_file_index": _normalize_source_index(
                            entry.get("source_file_index"), total_attachments
                        ),
                        "retailer_detected": _normalize_optional_text(
                            entry.get("retailer_detected"), 120
                        ),
                        "order_number": _normalize_optional_text(entry.get("order_number"), 120),
                        "expected_ship_date": _normalize_optional_text(
                            entry.get("expected_ship_date"), 40
                        ),
                        "currency": _normalize_currency(entry.get("currency")),
                        "item_price": _normalize_non_negative_float(entry.get("item_price")),
                        "shipping_cost": _normalize_non_negative_float(entry.get("shipping_cost")),
                        "tax_amount": _normalize_non_negative_float(entry.get("tax_amount")),
                        "order_total": _normalize_non_negative_float(entry.get("order_total")),
                    }
                )
                continue
            if not norm_date:
                continue

            confidence = _normalize_confidence(entry.get("confidence"))
            cand = valid_by_id[rid]
            source_index = _normalize_source_index(
                entry.get("source_file_index"), total_attachments
            )
            order_number = _normalize_optional_text(entry.get("order_number"), 120)
            retailer_detected = _normalize_optional_text(entry.get("retailer_detected"), 120)
            currency = _normalize_currency(entry.get("currency"))
            item_price = _normalize_non_negative_float(entry.get("item_price"))
            shipping_cost = _normalize_non_negative_float(entry.get("shipping_cost"))
            tax_amount = _normalize_non_negative_float(entry.get("tax_amount"))
            order_total = _normalize_non_negative_float(entry.get("order_total"))

            candidate_match = {
                "release_id": rid,
                "title": cand["title"],
                "artists": cand["artists"],
                "retailer": cand["retailer"],
                "purchase_date": norm_date,
                "confidence": confidence,
                "evidence": evidence,
                "source_file_index": source_index,
                "order_number": order_number,
                "retailer_detected": retailer_detected,
                "currency": currency,
                "item_price": item_price,
                "shipping_cost": shipping_cost,
                "tax_amount": tax_amount,
                "order_total": order_total,
                "raw_details": entry,
            }
            existing = matches_by_id.get(rid)
            if (
                existing is None
                or _CONFIDENCE_RANK[confidence] > _CONFIDENCE_RANK[existing["confidence"]]
            ):
                matches_by_id[rid] = candidate_match

    matched_titles = {str(m["title"]).strip().lower() for m in matches_by_id.values()}
    raw_unmatched = parsed.get("unmatched")
    if isinstance(raw_unmatched, list):
        for entry in raw_unmatched:
            if not isinstance(entry, dict):
                continue
            src_raw = entry.get("source_file_index")
            if isinstance(src_raw, int) and not isinstance(src_raw, bool):
                if src_raw < 1 or src_raw > total_attachments:
                    continue
            label = str(entry.get("label") or entry.get("title") or "").strip()[:160]
            if not label:
                continue
            if label.lower() in matched_titles:
                continue
            unmatched.append(
                {
                    "label": label,
                    "purchase_date": normalize_iso_date(entry.get("purchase_date")),
                    "evidence": str(entry.get("evidence") or "").strip()[:240],
                    "source_file_index": _normalize_source_index(
                        entry.get("source_file_index"), total_attachments
                    ),
                    "retailer_detected": _normalize_optional_text(
                        entry.get("retailer_detected"), 120
                    ),
                    "order_number": _normalize_optional_text(entry.get("order_number"), 120),
                    "expected_ship_date": _normalize_optional_text(
                        entry.get("expected_ship_date"), 40
                    ),
                    "currency": _normalize_currency(entry.get("currency")),
                    "item_price": _normalize_non_negative_float(entry.get("item_price")),
                    "shipping_cost": _normalize_non_negative_float(entry.get("shipping_cost")),
                    "tax_amount": _normalize_non_negative_float(entry.get("tax_amount")),
                    "order_total": _normalize_non_negative_float(entry.get("order_total")),
                }
            )

    receipt_summaries: dict[int, dict[str, Any]] = {}
    raw_summaries = parsed.get("receipt_summaries")
    if isinstance(raw_summaries, list):
        for entry in raw_summaries:
            if not isinstance(entry, dict):
                continue
            src_raw = entry.get("source_file_index")
            if isinstance(src_raw, int) and not isinstance(src_raw, bool):
                if src_raw < 1 or src_raw > total_attachments:
                    continue
            src_idx = _normalize_source_index(src_raw, total_attachments)
            if src_idx not in receipt_summaries:
                receipt_summaries[src_idx] = _normalize_receipt_summary(entry)

    sorted_matches = sorted(
        matches_by_id.values(),
        key=lambda m: (-_CONFIDENCE_RANK[m["confidence"]], m["title"].lower()),
    )

    return {
        "matches": sorted_matches,
        "unmatched": unmatched[:MAX_UNMATCHED],
        "receipt_summaries": receipt_summaries,
        "usage": usage,
        "candidates_considered": len(valid_by_id),
        "raw_extracted": parsed,
    }


async def extract_purchase_dates_from_screenshot(
    llm_client: LLMClient,
    image_data_url: str,
    candidates: list[dict[str, Any]],
    *,
    model: str | None = None,
) -> dict[str, Any]:
    """Single-attachment wrapper kept for backward compatibility."""
    return await extract_purchase_dates_from_screenshots(
        llm_client,
        [("screenshot", image_data_url)],
        candidates,
        model=model,
    )


def _split_cents(total_amount: float, count: int) -> list[float]:
    if count <= 0:
        return []
    total_cents = int(round(float(total_amount) * 100))
    base, rem = divmod(total_cents, count)
    return [round((base + (1 if i < rem else 0)) / 100.0, 2) for i in range(count)]


def compute_preorder_landed_usd(
    items: list[dict[str, Any]],
    fx_rates: dict[str, Any] | None = None,
) -> list[dict[str, Any]]:
    """Allocate order-level shipping/tax across multi-item orders and convert to USD."""
    rates = fx_rates or {}
    out = [dict(item) for item in items]
    groups: dict[tuple[Any, str], list[int]] = {}
    for idx, item in enumerate(out):
        src_key = (
            ("rc", int(item["receipt_id"]))
            if item.get("receipt_id") is not None
            else ("fi", int(item.get("source_file_index") or 1))
        )
        ord_key = str(item.get("order_number") or "").strip().lower()
        groups.setdefault((src_key, ord_key), []).append(idx)

    for indices in groups.values():
        count = len(indices)
        group_cur = (
            next(
                (
                    str(out[i].get("currency") or "").strip().upper()
                    for i in indices
                    if out[i].get("currency")
                ),
                "USD",
            )
            or "USD"
        )
        order_total = next(
            (
                float(out[i]["order_total"])
                for i in indices
                if out[i].get("order_total") is not None
            ),
            None,
        )
        shipping_cost = next(
            (
                float(out[i]["shipping_cost"])
                for i in indices
                if out[i].get("shipping_cost") is not None
            ),
            None,
        )
        tax_amount = next(
            (float(out[i]["tax_amount"]) for i in indices if out[i].get("tax_amount") is not None),
            None,
        )

        landed_amounts: list[float | None]
        if count == 1:
            it = out[indices[0]]
            if order_total is not None:
                landed_amounts = [round(order_total, 2)]
            elif any(
                it.get(k) is not None for k in ("item_price", "shipping_cost", "tax_amount")
            ):
                landed_amounts = [
                    round(
                        float(it.get("item_price") or 0.0)
                        + float(it.get("shipping_cost") or 0.0)
                        + float(it.get("tax_amount") or 0.0),
                        2,
                    )
                ]
            else:
                landed_amounts = [None]
        else:
            item_prices = [
                float(out[i]["item_price"])
                if out[i].get("item_price") is not None and float(out[i]["item_price"]) > 0
                else None
                for i in indices
            ]
            has_all_prices = all(p is not None for p in item_prices)
            has_any_price = any(p is not None for p in item_prices)
            if has_all_prices:
                known_prices = [float(p) for p in item_prices if p is not None]
                sum_items = sum(known_prices)
                if order_total is not None and order_total >= sum_items - 0.005:
                    extras = max(0.0, order_total - sum_items)
                    extra_shares = _split_cents(extras, count)
                    landed_amounts = [
                        round(known_prices[pos] + extra_shares[pos], 2) for pos in range(count)
                    ]
                else:
                    ship_tax = float(shipping_cost or 0.0) + float(tax_amount or 0.0)
                    extra_shares = _split_cents(max(0.0, ship_tax), count)
                    landed_amounts = [
                        round(known_prices[pos] + extra_shares[pos], 2) for pos in range(count)
                    ]
            elif has_any_price:
                known_sum = sum(p for p in item_prices if p is not None)
                missing_positions = [pos for pos, p in enumerate(item_prices) if p is None]
                ship_tax = float(shipping_cost or 0.0) + float(tax_amount or 0.0)
                if order_total is not None and order_total >= known_sum:
                    rem_shares = _split_cents(order_total - known_sum, len(missing_positions))
                    landed_amounts = [p for p in item_prices]
                    for m_idx, pos in enumerate(missing_positions):
                        landed_amounts[pos] = rem_shares[m_idx]
                else:
                    extra_shares = _split_cents(max(0.0, ship_tax), count)
                    landed_amounts = [
                        round(item_prices[pos] + extra_shares[pos], 2)
                        if item_prices[pos] is not None
                        else None
                        for pos in range(count)
                    ]
            elif order_total is not None:
                landed_amounts = [float(v) for v in _split_cents(order_total, count)]
            else:
                landed_amounts = [None] * count

        for pos, idx in enumerate(indices):
            it = out[idx]
            cur = str(it.get("currency") or group_cur or "USD").strip().upper() or "USD"
            rate = float(rates.get(cur, 1.0 if cur == "USD" else 0.0))
            landed = landed_amounts[pos]
            if landed is not None and rate > 0:
                it["price_usd"] = round(landed * rate, 2)
            elif it.get("price_usd") is not None:
                it["price_usd"] = round(float(it["price_usd"]), 2)
            else:
                it["price_usd"] = None
            if not it.get("currency") and (
                order_total is not None or it.get("item_price") is not None
            ):
                it["currency"] = group_cur
            if not it.get("notes"):
                it["notes"] = build_order_notes(
                    order_number=it.get("order_number"),
                    amount=landed,
                    currency=cur,
                )
    return out


async def extract_preorders_from_screenshots(
    llm_client: LLMClient,
    images: list[tuple[str, str]],
    existing_preorders: list[dict[str, Any]] | None = None,
    *,
    model: str | None = None,
) -> dict[str, Any]:
    """Extract vinyl/music pre-order confirmation drafts from screenshots or PDF receipts."""
    if not images:
        raise ValueError("At least one screenshot or PDF receipt is required")

    normalized_items: list[tuple[str, str, str]] = []
    has_pdf = False
    for idx, (label, data_url) in enumerate(images, 1):
        raw_bytes, _ext, content_type = decode_receipt_data_url_bytes(data_url)
        if content_type == "application/pdf":
            has_pdf = True
        norm_url = f"data:{content_type};base64,{base64.b64encode(raw_bytes).decode('ascii')}"
        safe_label = str(label or f"attachment-{idx}")
        normalized_items.append((safe_label, content_type, norm_url))

    compact_existing: list[dict[str, Any]] = []
    for po in (existing_preorders or [])[:100]:
        compact_existing.append(
            {
                "id": int(po["id"]),
                "title": str(po.get("title") or ""),
                "retailer": str(po.get("retailer") or ""),
                "order_number": po.get("order_number"),
                "order_date": po.get("order_date"),
                "expected_ship_date": po.get("expected_ship_date"),
            }
        )

    count_label = (
        "this attachment"
        if len(normalized_items) == 1
        else f"all {len(normalized_items)} attachments below"
    )
    intro_parts = [
        f"Extract every distinct vinyl/music order or pre-order item from {count_label}."
    ]
    if compact_existing:
        intro_parts.append(
            "Reference list of currently active orders & pre-orders (JSON, for context only — "
            "do not echo entries that are not visible in the attached files):\n"
            f"{json.dumps(compact_existing, ensure_ascii=False)}"
        )

    user_content: list[dict[str, Any]] = [{"type": "text", "text": "\n\n".join(intro_parts)}]
    for idx, (label, content_type, normalized_url) in enumerate(normalized_items, 1):
        user_content.append({"type": "text", "text": f"Attachment {idx} ({label}):"})
        if content_type == "application/pdf":
            user_content.append(
                {
                    "type": "file",
                    "file": {
                        "filename": label,
                        "file_data": normalized_url,
                    },
                }
            )
        else:
            user_content.append({"type": "image_url", "image_url": {"url": normalized_url}})

    messages: list[dict[str, Any]] = [
        {"role": "system", "content": _PREORDER_SYSTEM_PROMPT},
        {"role": "user", "content": user_content},
    ]

    max_tokens = 4096 if len(normalized_items) == 1 else 6144
    plugins = [{"id": "file-parser", "pdf": {"engine": "native"}}] if has_pdf else None
    parsed, usage = await llm_client.chat_json(
        messages,
        max_tokens=max_tokens,
        temperature=0.0,
        model=model,
        json_schema=_PREORDER_JSON_SCHEMA,
        plugins=plugins,
    )

    total_attachments = len(normalized_items)
    extracted: list[dict[str, Any]] = []
    raw_items = parsed.get("items")
    if isinstance(raw_items, list):
        for entry in raw_items:
            if not isinstance(entry, dict):
                continue
            src_raw = entry.get("source_file_index")
            if isinstance(src_raw, int) and not isinstance(src_raw, bool):
                if src_raw < 1 or src_raw > total_attachments:
                    continue
            title = str(entry.get("title") or "").strip()[:300]
            if not title:
                continue
            source_index = _normalize_source_index(src_raw, total_attachments)
            extracted.append(
                {
                    "title": title,
                    "retailer": str(entry.get("retailer") or "").strip()[:200],
                    "order_date": normalize_iso_date(entry.get("order_date")),
                    "expected_ship_date": _normalize_optional_text(
                        entry.get("expected_ship_date"), 40
                    ),
                    "order_number": _normalize_optional_text(entry.get("order_number"), 120),
                    "currency": _normalize_currency(entry.get("currency")),
                    "item_price": _normalize_non_negative_float(entry.get("item_price")),
                    "shipping_cost": _normalize_non_negative_float(entry.get("shipping_cost")),
                    "tax_amount": _normalize_non_negative_float(entry.get("tax_amount")),
                    "order_total": _normalize_non_negative_float(entry.get("order_total")),
                    "confidence": _normalize_confidence(entry.get("confidence")),
                    "evidence": str(entry.get("evidence") or "").strip()[:240],
                    "source_file_index": source_index,
                    "raw_details": entry,
                }
            )

    return {
        "items": extracted,
        "usage": usage,
        "raw_extracted": parsed,
    }
