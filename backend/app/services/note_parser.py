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
