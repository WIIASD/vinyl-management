from __future__ import annotations

import base64
import binascii
import json
import re
from datetime import datetime
from typing import Any

from app.db import VinylStore
from app.services.cover_service import inspect_image_bytes
from app.services.llm_client import LLMClient

MAX_CANDIDATES = 120
MAX_UNMATCHED = 30
_CONFIDENCE_RANK = {"low": 1, "medium": 2, "high": 3}

_DATA_URL_RE = re.compile(
    r"^data:(?P<mime>image/[a-zA-Z0-9.+-]+);base64,(?P<b64>.+)$",
    re.DOTALL,
)
_ISO_DATE_RE = re.compile(r"^\s*(\d{4})[-/](\d{1,2})[-/](\d{1,2})\s*$")
_US_DATE_RE = re.compile(r"^\s*(\d{1,2})/(\d{1,2})/(\d{4})\s*$")
_CJK_DATE_RE = re.compile(r"^\s*(\d{4})年(\d{1,2})月(\d{1,2})日?\s*$")

_SYSTEM_PROMPT = (
    "You extract original ORDER / PURCHASE dates from one or more order-history screenshots "
    "(English, Japanese, or Chinese) and match them to a candidate list of vinyl records "
    "that are missing purchase dates.\n"
    "Rules:\n"
    "- Always use the ORDER / PURCHASE date, NOT the ship date, delivery date, arrival date, "
    "or release date.\n"
    "- Only emit a match if it corresponds to a release_id in the provided candidates list.\n"
    "- Use title, artist, retailer, total price, and order numbers/notes to match accurately.\n"
    "- Never invent a release_id. Put unmatched visible music/vinyl orders in `unmatched`, "
    "capped at 10 items (skip unrelated non-music orders when many appear).\n"
    "- If no orders or dates are readable in a screenshot, return empty arrays; never fabricate "
    "placeholder orders.\n"
    "- Keep each `evidence` string short (<= 80 characters).\n"
    "- Output strictly a JSON object matching:\n"
    '{"matches": [{"release_id": 123, "purchase_date": "YYYY-MM-DD", '
    '"confidence": "high|medium|low", "evidence": "short quote from screenshot"}], '
    '"unmatched": [{"label": "item or order summary", "purchase_date": "YYYY-MM-DD or null", '
    '"evidence": "short quote"}]}\n'
)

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
                    },
                    "required": ["release_id", "purchase_date", "confidence", "evidence"],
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
                    },
                    "required": ["label", "purchase_date", "evidence"],
                    "additionalProperties": False,
                },
            },
        },
        "required": ["matches", "unmatched"],
        "additionalProperties": False,
    },
}


def decode_image_data_url_bytes(image_data_url: str) -> tuple[bytes, str, str]:
    """Validate a base64 image data URL and return (raw_bytes, ext, content_type)."""
    cleaned = (image_data_url or "").strip()
    match = _DATA_URL_RE.match(cleaned)
    if not match:
        raise ValueError("Expected a base64-encoded image data URL (JPEG, PNG, or WebP)")

    raw_b64 = re.sub(r"\s+", "", match.group("b64"))
    try:
        raw_bytes = base64.b64decode(raw_b64, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise ValueError("Image data URL contains invalid base64 payload") from exc

    ext, content_type, _w, _h = inspect_image_bytes(raw_bytes)
    return raw_bytes, ext, content_type


def decode_and_validate_image_data_url(image_data_url: str) -> str:
    """Validate a base64 image data URL and return a normalized data URL."""
    raw_bytes, _ext, content_type = decode_image_data_url_bytes(image_data_url)
    normalized_b64 = base64.b64encode(raw_bytes).decode("ascii")
    return f"data:{content_type};base64,{normalized_b64}"


def build_missing_date_candidates(store: VinylStore) -> list[dict[str, Any]]:
    """Build deduped missing-date candidate dicts sorted by newest date_added first."""
    releases = store.list_releases()
    purchases = store.list_purchases()
    candidates: list[dict[str, Any]] = []
    for rel in releases:
        rid = int(rel["release_id"])
        purchase = purchases.get(rid)
        if not purchase or (purchase.get("purchase_date") or "").strip():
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
                "date_added": rel.get("date_added") or "",
            }
        )
    candidates.sort(key=lambda c: c["date_added"], reverse=True)
    return candidates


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


def _compact_candidates(candidates: list[dict[str, Any]]) -> list[dict[str, Any]]:
    compact: list[dict[str, Any]] = []
    for item in candidates[:MAX_CANDIDATES]:
        notes = str(item.get("notes") or "").strip()
        if len(notes) > 120:
            notes = notes[:117] + "..."
        compact.append(
            {
                "release_id": int(item["release_id"]),
                "title": str(item.get("title") or ""),
                "artists": [str(a) for a in (item.get("artists") or [])[:4]],
                "retailer": str(item.get("retailer") or ""),
                "price_usd": round(float(item.get("price_usd") or 0.0), 2),
                "notes": notes,
            }
        )
    return compact


async def extract_purchase_dates_from_screenshots(
    llm_client: LLMClient,
    images: list[tuple[str, str]],
    candidates: list[dict[str, Any]],
) -> dict[str, Any]:
    """Send one or more buying-history screenshots and candidates to the vision LLM."""
    if not images:
        raise ValueError("At least one screenshot image is required")

    normalized_images: list[tuple[str, str]] = [
        (str(label or f"screenshot-{idx}"), decode_and_validate_image_data_url(data_url))
        for idx, (label, data_url) in enumerate(images, 1)
    ]

    compact = _compact_candidates(candidates)
    valid_by_id = {int(c["release_id"]): c for c in compact}

    if not valid_by_id:
        return {
            "matches": [],
            "unmatched": [],
            "usage": {
                "model": llm_client.default_model,
                "prompt_tokens": 0,
                "completion_tokens": 0,
                "total_tokens": 0,
                "cost_usd": 0.0,
            },
            "candidates_considered": 0,
        }

    candidates_json = json.dumps(compact, ensure_ascii=False)
    count_label = (
        "this screenshot"
        if len(normalized_images) == 1
        else f"all {len(normalized_images)} screenshots below"
    )
    user_content: list[dict[str, Any]] = [
        {
            "type": "text",
            "text": (
                "Candidate releases missing purchase_date (JSON):\n"
                f"{candidates_json}\n\n"
                f"Match any visible order dates in {count_label} to these candidates."
            ),
        }
    ]
    for idx, (label, normalized_url) in enumerate(normalized_images, 1):
        if len(normalized_images) > 1:
            user_content.append({"type": "text", "text": f"Screenshot {idx} ({label}):"})
        user_content.append({"type": "image_url", "image_url": {"url": normalized_url}})

    messages: list[dict[str, Any]] = [
        {"role": "system", "content": _SYSTEM_PROMPT},
        {"role": "user", "content": user_content},
    ]

    max_tokens = 4096 if len(normalized_images) == 1 else 6144
    parsed, usage = await llm_client.chat_json(
        messages,
        max_tokens=max_tokens,
        temperature=0.0,
        json_schema=_TRIAGE_JSON_SCHEMA,
    )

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
                    }
                )
                continue
            if not norm_date:
                continue

            confidence = _normalize_confidence(entry.get("confidence"))
            cand = valid_by_id[rid]
            candidate_match = {
                "release_id": rid,
                "title": cand["title"],
                "artists": cand["artists"],
                "retailer": cand["retailer"],
                "purchase_date": norm_date,
                "confidence": confidence,
                "evidence": evidence,
            }
            existing = matches_by_id.get(rid)
            if (
                existing is None
                or _CONFIDENCE_RANK[confidence] > _CONFIDENCE_RANK[existing["confidence"]]
            ):
                matches_by_id[rid] = candidate_match

    raw_unmatched = parsed.get("unmatched")
    if isinstance(raw_unmatched, list):
        for entry in raw_unmatched:
            if not isinstance(entry, dict):
                continue
            label = str(entry.get("label") or entry.get("title") or "").strip()[:160]
            if not label:
                continue
            unmatched.append(
                {
                    "label": label,
                    "purchase_date": normalize_iso_date(entry.get("purchase_date")),
                    "evidence": str(entry.get("evidence") or "").strip()[:240],
                }
            )

    sorted_matches = sorted(
        matches_by_id.values(),
        key=lambda m: (-_CONFIDENCE_RANK[m["confidence"]], m["title"].lower()),
    )

    return {
        "matches": sorted_matches,
        "unmatched": unmatched[:MAX_UNMATCHED],
        "usage": usage,
        "candidates_considered": len(valid_by_id),
    }


async def extract_purchase_dates_from_screenshot(
    llm_client: LLMClient,
    image_data_url: str,
    candidates: list[dict[str, Any]],
) -> dict[str, Any]:
    """Single-image wrapper kept for backward compatibility."""
    return await extract_purchase_dates_from_screenshots(
        llm_client,
        [("screenshot", image_data_url)],
        candidates,
    )
