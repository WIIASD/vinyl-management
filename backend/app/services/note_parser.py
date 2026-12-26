from __future__ import annotations

import re
from typing import Any

_PRICE_PATTERNS: list[tuple[str, re.Pattern[str]]] = [
    # Explicit currency codes before or after number
    (
        "CNY",
        re.compile(
            r"(?:CNY|RMB)\s*[:=]?\s*(\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)", re.I
        ),
    ),
    (
        "CNY",
        re.compile(
            r"(\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)\s*(?:CNY|RMB|元|块)", re.I
        ),
    ),
    (
        "JPY",
        re.compile(r"(?:JPY)\s*[:=]?\s*(\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)", re.I),
    ),
    ("JPY", re.compile(r"(\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)\s*(?:JPY|円)", re.I)),
    ("EUR", re.compile(r"€\s*(\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)")),
    (
        "EUR",
        re.compile(r"(?:EUR)\s*[:=]?\s*(\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)", re.I),
    ),
    ("EUR", re.compile(r"(\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)\s*(?:€|EUR)", re.I)),
    ("GBP", re.compile(r"£\s*(\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)")),
    (
        "GBP",
        re.compile(r"(?:GBP)\s*[:=]?\s*(\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)", re.I),
    ),
    ("GBP", re.compile(r"(\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)\s*(?:£|GBP)", re.I)),
    (
        "USD",
        re.compile(
            r"(?:USD)\s*[:=]?\s*\$?\s*(\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)", re.I
        ),
    ),
    ("USD", re.compile(r"\$\s*(\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)")),
    ("USD", re.compile(r"(\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)\s*(?:\$|USD)", re.I)),
    # Yen sign ¥ — check Japanese context to distinguish JPY vs CNY (default CNY for Xianyu)
    ("YEN_SIGN", re.compile(r"[¥￥]\s*(\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)")),
    # Bare "total 136.27" fallback
    (
        "USD",
        re.compile(
            r"(?:grand\s+total|total)\s*[:=]?\s*(\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)",
            re.I,
        ),
    ),
]

_KNOWN_RETAILER_ALIASES: list[tuple[str, str]] = [
    ("xianyu", "Xianyu"),
    ("idlefish", "Xianyu"),
    ("闲鱼", "Xianyu"),
    ("laced", "Laced Records"),
    ("black screen", "Black Screen Records"),
    ("materia", "Materia Collective"),
    ("hmv japan", "HMV Japan"),
    ("hmv", "HMV Japan"),
    ("mutant", "Mutant"),
    ("fangamer", "Fangamer"),
    ("crunchyroll", "Crunchyroll"),
    ("mana wave", "Mana Wave"),
    ("very ok vinyl", "Very Ok Vinyl"),
    ("mondo", "Mondo"),
    ("amazon", "Amazon"),
    ("ebay", "eBay"),
    ("discogs", "Discogs"),
    ("cdjapan", "CDJapan"),
    ("tower records", "Tower Records"),
]


def _detect_currency_and_amount(text: str) -> tuple[str | None, float | None, bool]:
    """Return (currency, amount, has_total_keyword)."""
    has_total = bool(re.search(r"\b(grand\s+)?total\b", text, re.I))
    # Prioritize matches near "total" if text contains multiple amounts
    total_segment_match = re.search(r"(?:grand\s+)?total\b[^|\n;]{0,30}", text, re.I)
    search_targets = [total_segment_match.group(0), text] if total_segment_match else [text]

    for target in search_targets:
        for currency, pattern in _PRICE_PATTERNS:
            m = pattern.search(target)
            if not m:
                continue
            raw_num = m.group(1).replace(",", "")
            try:
                amount = float(raw_num)
            except ValueError:
                continue
            if currency == "YEN_SIGN":
                low = text.lower()
                if any(k in low for k in ("japan", "jp", "jpy", "hmv", "cdjapan", "tower", "円")):
                    currency = "JPY"
                else:
                    currency = "CNY"
            return currency, amount, has_total
    return None, None, has_total


def _detect_retailer(text: str, known_retailers: list[str]) -> str | None:
    low = text.lower()
    # Check user's existing retailer names first (longest first to prefer specific matches)
    for ret in sorted(known_retailers, key=len, reverse=True):
        if ret and len(ret) >= 3 and ret.lower() in low:
            return ret
    # Check common aliases
    for needle, canonical in _KNOWN_RETAILER_ALIASES:
        if needle in low:
            # Prefer matching casing from known_retailers if present
            for ret in known_retailers:
                if ret.lower() == canonical.lower():
                    return ret
            return canonical
    # Check "ordered from <X>" / "bought from <X>"
    m = re.search(
        r"(?:ordered|bought|purchased)\s+(?:from|at|on)\s+"
        r"([A-Za-z0-9 &.'-]+?)(?:[,.;|]|$|\s+grand|\s+total)",
        text,
        re.I,
    )
    if m:
        candidate = m.group(1).strip()
        if 2 <= len(candidate) <= 40:
            return candidate
    # Check leading short phrase before period, e.g. "Laced. Total 136.27$"
    m2 = re.match(r"^\s*([A-Za-z][A-Za-z0-9 &'-]{1,28})\.\s*(?:grand\s+)?total\b", text, re.I)
    if m2:
        return m2.group(1).strip()
    return None


def parse_purchase_note(
    notes_text: str | None,
    fx_rates: dict[str, float],
    known_retailers: list[str] | None = None,
) -> dict[str, Any]:
    """Deterministically parse Discogs free-text notes into purchase suggestions."""
    if not notes_text or not notes_text.strip():
        return {
            "suggested_price_usd": None,
            "detected_currency": None,
            "detected_amount": None,
            "suggested_retailer": None,
            "confidence": "low",
        }

    text = notes_text.strip()
    currency, amount, has_total = _detect_currency_and_amount(text)
    retailer = _detect_retailer(text, known_retailers or [])

    suggested_usd: float | None = None
    if currency and amount is not None:
        rate = float(fx_rates.get(currency, 1.0 if currency == "USD" else 0.0))
        if rate > 0:
            suggested_usd = round(amount * rate, 2)

    if suggested_usd is not None and retailer and (has_total or currency == "USD"):
        confidence = "high"
    elif suggested_usd is not None or retailer is not None:
        confidence = "medium"
    else:
        confidence = "low"

    return {
        "suggested_price_usd": suggested_usd,
        "detected_currency": currency,
        "detected_amount": amount,
        "suggested_retailer": retailer,
        "confidence": confidence,
    }


_EDITION_DISQUALIFIERS = frozenset(
    {
        "order",
        "ord",
        "invoice",
        "inv",
        "receipt",
        "tracking",
        "track",
        "shipment",
        "ship",
        "cat",
        "catno",
        "catalog",
        "catalogue",
        "item",
        "sku",
        "vol",
        "volume",
        "disc",
        "disk",
        "lp",
        "side",
        "part",
        "pt",
        "season",
        "ep",
        "episode",
        "box",
        "act",
        "ch",
        "chapter",
        "tel",
        "phone",
        "zip",
        "apt",
        "suite",
        "id",
        "ref",
        "case",
        "lot",
        "po",
        "batch",
        "pkg",
        "package",
        "parcel",
        "confirmation",
        "conf",
    }
)

_EDITION_CLAUSE_SPLIT_RE = re.compile(r"[.;|\n(\[]")
_EDITION_WORD_RE = re.compile(r"[A-Za-z]+")
_EDITION_CURRENCY_BEFORE_RE = re.compile(
    r"(?:[$¥￥€£]\s*$|\b(?:usd|rmb|cny|jpy|eur|gbp)\s*$)",
    re.IGNORECASE,
)
_EDITION_CURRENCY_AFTER_RE = re.compile(
    r"(?:^\s*[$¥￥€£]|^\s*(?:usd|rmb|cny|jpy|eur|gbp)\b)",
    re.IGNORECASE,
)

# Tier 1: Explicit marker + copy number + total run (e.g. No. 1311 / 2000, #0042 / 1000)
_EDITION_EXPLICIT_PAIR_RE = re.compile(
    r"(?<![A-Za-z0-9])"
    r"(?:(?:no\.?|num\.?|copy|edition|ed\.?)\s*#?\s*|#)"
    r"(?P<num>\d{1,5})\s*(?:/|\bof\b)\s*(?P<total>\d{2,6})"
    r"(?![A-Za-z0-9])",
    re.IGNORECASE,
)

# Tier 2: Explicit marker + copy number without total (e.g. No.1311, Numbered #42, Copy #7)
_EDITION_EXPLICIT_SINGLE_RE = re.compile(
    r"(?<![A-Za-z0-9])"
    r"(?:no\.?\s*#?|numbered\s*#?|copy\s*#)\s*"
    r"(?P<num>\d{1,5})"
    r"(?![A-Za-z0-9])"
    r"(?!\s*(?:/|\bof\b)\s*\d)",
    re.IGNORECASE,
)

# Tier 3: Bare N/M (only when Discogs format descriptions include "Numbered")
_EDITION_BARE_PAIR_RE = re.compile(
    r"(?<![A-Za-z0-9./-])(?P<num>\d{1,5})\s*/\s*(?P<total>\d{2,6})(?![A-Za-z0-9./-])"
)


def _has_numbered_format(formats: list[dict[str, Any]] | None) -> bool:
    for fmt in formats or []:
        for desc in fmt.get("descriptions") or []:
            if str(desc).strip().casefold() == "numbered":
                return True
    return False


def _is_disqualified_edition_match(text: str, match: re.Match[str]) -> bool:
    start, end = match.start(), match.end()
    prefix = text[:start]
    suffix = text[end:]

    # Reject adjacent decimals (e.g. 38.9/2) or hyphenated IDs (e.g. 547347-196989)
    if re.search(r"\d\.$", prefix) or re.match(r"^\.\d", suffix):
        return True
    if re.search(r"[A-Za-z0-9]-$", prefix) or re.match(r"^-[A-Za-z0-9]", suffix):
        return True

    # Reject adjacent currency symbols or codes
    if _EDITION_CURRENCY_BEFORE_RE.search(prefix) or _EDITION_CURRENCY_AFTER_RE.match(suffix):
        return True

    # Check the immediately preceding 1-2 words within the current clause
    clause_parts = _EDITION_CLAUSE_SPLIT_RE.split(prefix)
    clause_before = clause_parts[-1] if clause_parts else ""
    prev_words = [w.lower() for w in _EDITION_WORD_RE.findall(clause_before)[-2:]]
    if any(word in _EDITION_DISQUALIFIERS for word in prev_words):
        return True

    return False


def _extract_edition_from_text(
    text: str,
    *,
    source: str,
    is_numbered_format: bool,
) -> dict[str, Any] | None:
    # Tier 1: Explicit marker + copy & total
    for m in _EDITION_EXPLICIT_PAIR_RE.finditer(text):
        if _is_disqualified_edition_match(text, m):
            continue
        num_str = m.group("num")
        total_str = m.group("total")
        num_val = int(num_str)
        total_val = int(total_str)
        if 1 <= num_val <= 99_999 and 10 <= total_val <= 100_000 and num_val <= total_val:
            return {
                "edition_number": num_str,
                "edition_total": total_val,
                "source": source,
                "matched_text": m.group(0).strip(),
            }

    # Tier 2: Explicit marker without total
    for m in _EDITION_EXPLICIT_SINGLE_RE.finditer(text):
        if _is_disqualified_edition_match(text, m):
            continue
        num_str = m.group("num")
        num_val = int(num_str)
        if 1 <= num_val <= 99_999:
            return {
                "edition_number": num_str,
                "edition_total": None,
                "source": source,
                "matched_text": m.group(0).strip(),
            }

    # Tier 3: Bare N/M strictly when Discogs formats tag includes "Numbered"
    if is_numbered_format:
        for m in _EDITION_BARE_PAIR_RE.finditer(text):
            if _is_disqualified_edition_match(text, m):
                continue
            num_str = m.group("num")
            total_str = m.group("total")
            num_val = int(num_str)
            total_val = int(total_str)
            if not (
                1 <= num_val <= 99_999 and 50 <= total_val <= 100_000 and num_val <= total_val
            ):
                continue
            # Reject calendar dates like 04/2026
            if num_val <= 31 and 1900 <= total_val <= 2099:
                continue
            return {
                "edition_number": num_str,
                "edition_total": total_val,
                "source": source,
                "matched_text": m.group(0).strip(),
            }

    return None


def extract_edition_hint(
    notes_text: str | None,
    purchase_notes: str | None,
    formats: list[dict[str, Any]] | None = None,
) -> dict[str, Any] | None:
    """Detect a numbered edition hint from Discogs notes or purchase notes."""
    is_numbered_format = _has_numbered_format(formats)
    for raw_text, source in (
        (notes_text, "discogs_notes"),
        (purchase_notes, "purchase_notes"),
    ):
        if not raw_text or not raw_text.strip():
            continue
        hint = _extract_edition_from_text(
            raw_text.strip(),
            source=source,
            is_numbered_format=is_numbered_format,
        )
        if hint is not None:
            return hint
    return None
