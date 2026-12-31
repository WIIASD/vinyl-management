from __future__ import annotations

import colorsys
import hashlib
import json
import re
import statistics
from collections import defaultdict
from datetime import date
from typing import Any

from app.services.cover_service import effective_cover_url
from app.services.llm_client import LLMClient
from app.services.media import is_non_vinyl_release, other_medium, release_other_medium
from app.services.valuation import (
    _DISC_CONFIG_ORDER,
    _FINISH_ORDER,
    _classify_release_pressing,
    _format_edition_stamp,
    clean_artist_name,
    compute_release_valuation,
    extract_clean_artists,
)

# Inner width of one IKEA Kallax cube (matches frontend/src/lib/shelfFacts.ts)
KALLAX_CUBE_CM = 33.0
_DISC_BY_SIZE: dict[str, tuple[float, float]] = {
    "12": (140.0, 1.6),
    "10": (100.0, 1.5),
    "7": (40.0, 1.3),
}
_HEAVY_DISC: dict[int, tuple[float, float]] = {
    180: (180.0, 2.0),
    200: (200.0, 2.2),
}
_INNER_SLEEVE = (10.0, 0.2)
_OUTER_SLEEVE = (8.0, 0.15)
_JACKET: dict[str, tuple[float, float]] = {
    "single": (110.0, 2.0),
    "gatefold": (220.0, 3.5),
    "trifold": (330.0, 5.0),
}
_BOX = (500.0, 15.0)

_HEAVY_200_RE = re.compile(r"\b200\s*g(?:ram)?\b", re.IGNORECASE)
_HEAVY_180_RE = re.compile(r"\b(?:180\s*g(?:ram)?|heavyweight)\b", re.IGNORECASE)
_TRIFOLD_RE = re.compile(r"\btrifold\b", re.IGNORECASE)
_GATEFOLD_RE = re.compile(r"\bgatefold\b", re.IGNORECASE)

_MONTH_LABELS: tuple[str, ...] = (
    "Jan",
    "Feb",
    "Mar",
    "Apr",
    "May",
    "Jun",
    "Jul",
    "Aug",
    "Sep",
    "Oct",
    "Nov",
    "Dec",
)

_MEDIA_SPLIT_ORDER: tuple[str, ...] = ("Anime", "Game", "Movie", "TV", "Other")
_MEDIA_SPLIT_LABELS: dict[str, str] = {
    "anime": "Anime",
    "game": "Game",
    "movie": "Movie",
    "tv": "TV",
    "other": "Other",
}

_HEX_RE = re.compile(r"^#?([0-9a-fA-F]{6})$")
_ISO_FULL_DATE_RE = re.compile(r"^(\d{4})-(\d{2})-(\d{2})(?:[T\s].*)?$")
_ISO_MONTH_RE = re.compile(r"^(\d{4})-(\d{2})$")
_ISO_YEAR_RE = re.compile(r"^(\d{4})$")
_DURATION_MM_SS_RE = re.compile(r"^(\d{1,3}):([0-5]\d)$")
_DURATION_HH_MM_SS_RE = re.compile(r"^(\d{1,2}):([0-5]\d):([0-5]\d)$")
_SIDE_PREFIX_RE = re.compile(r"^([A-Z]+)\d")
_NUMERIC_EDITION_RE = re.compile(r"^(?:(?:no|num)\.?\s*#?\s*|#\s*)?(\d+)$", re.IGNORECASE)

_HUE_BUCKET_META: dict[str, tuple[str, str]] = {
    "crimson": ("Crimson & Rose", "#c9535c"),
    "amber": ("Amber & Gold", "#d6a054"),
    "ochre": ("Sunlit Ochre", "#c9b458"),
    "emerald": ("Forest & Sage", "#6fae7a"),
    "teal": ("Teal & Sea Glass", "#5ca8a8"),
    "cobalt": ("Cobalt & Slate", "#5b89c4"),
    "indigo": ("Violet & Indigo", "#9072c4"),
    "plum": ("Plum & Magenta", "#b8649e"),
    "mono": ("Charcoal & Silver", "#8c8781"),
}

_NARRATIVE_JSON_SCHEMA: dict[str, Any] = {
    "name": "year_in_vinyl_narrative",
    "strict": True,
    "schema": {
        "type": "object",
        "additionalProperties": False,
        "properties": {
            "headline": {"type": "string"},
            "summary": {"type": "string"},
            "highlights": {
                "type": "array",
                "items": {"type": "string"},
                "minItems": 1,
                "maxItems": 3,
            },
        },
        "required": ["headline", "summary", "highlights"],
    },
}


def parse_date_parts(raw: Any) -> tuple[int, int | None, int | None, str | None]:
    """Safely parse YYYY-MM-DD (or ISO timestamp), YYYY-MM, or YYYY strings.

    Returns (year, month, day, normalized_display_date), or (0, None, None, None) if invalid.
    """
    if raw is None:
        return 0, None, None, None
    text = str(raw).strip()
    if not text:
        return 0, None, None, None

    match_full = _ISO_FULL_DATE_RE.match(text)
    if match_full:
        y, m, d = int(match_full.group(1)), int(match_full.group(2)), int(match_full.group(3))
        if 1900 <= y <= 2100:
            try:
                dt = date(y, m, d)
                return y, m, d, dt.isoformat()
            except ValueError:
                return 0, None, None, None
        return 0, None, None, None

    match_month = _ISO_MONTH_RE.match(text)
    if match_month:
        y, m = int(match_month.group(1)), int(match_month.group(2))
        if 1900 <= y <= 2100 and 1 <= m <= 12:
            return y, m, None, f"{y:04d}-{m:02d}"
        return 0, None, None, None

    match_year = _ISO_YEAR_RE.match(text)
    if match_year:
        y = int(match_year.group(1))
        if 1900 <= y <= 2100:
            return y, None, None, f"{y:04d}"
        return 0, None, None, None

    return 0, None, None, None


def _parse_full_date(raw: Any) -> date | None:
    y, m, d, _norm = parse_date_parts(raw)
    if y and m and d:
        try:
            return date(y, m, d)
        except ValueError:
            return None
    return None


def _parse_duration_seconds(raw: Any) -> int | None:
    if raw is None:
        return None
    text = str(raw).strip()
    if not text:
        return None
    m2 = _DURATION_MM_SS_RE.match(text)
    if m2:
        return int(m2.group(1)) * 60 + int(m2.group(2))
    m3 = _DURATION_HH_MM_SS_RE.match(text)
    if m3:
        return int(m3.group(1)) * 3600 + int(m3.group(2)) * 60 + int(m3.group(3))
    return None


def _parse_numeric_edition(raw: Any) -> int | None:
    if raw is None:
        return None
    text = str(raw).strip()
    if not text:
        return None
    match = _NUMERIC_EDITION_RE.match(text)
    if not match:
        return None
    val = int(match.group(1))
    return val if val >= 1 else None


def _estimate_vinyl_footprint(
    rel: dict[str, Any],
    disc_count: int,
    is_box_set: bool,
) -> tuple[float, float]:
    """Return (grams, millimetres) matching frontend/src/lib/shelfFacts.ts exactly."""
    formats = rel.get("formats") or []
    parts: list[str] = []
    descs: set[str] = set()
    for fmt in formats:
        if not isinstance(fmt, dict):
            continue
        parts.append(str(fmt.get("text") or ""))
        for d in fmt.get("descriptions") or []:
            ds = str(d)
            parts.append(ds)
            descs.add(ds.strip().lower())
    text = " ".join(parts)

    if '12"' in descs or "lp" in descs:
        size = "12"
    elif '10"' in descs:
        size = "10"
    elif '7"' in descs:
        size = "7"
    else:
        size = "12"

    heavy = 200 if _HEAVY_200_RE.search(text) else (180 if _HEAVY_180_RE.search(text) else None)
    disc_g, disc_mm = (
        _HEAVY_DISC[heavy] if (heavy is not None and size == "12") else _DISC_BY_SIZE[size]
    )

    if _TRIFOLD_RE.search(text):
        jacket_g, jacket_mm = _JACKET["trifold"]
    elif _GATEFOLD_RE.search(text):
        jacket_g, jacket_mm = _JACKET["gatefold"]
    else:
        jacket_g, jacket_mm = _JACKET["single"]

    grams = disc_count * (disc_g + _INNER_SLEEVE[0]) + jacket_g + _OUTER_SLEEVE[0]
    mm = disc_count * (disc_mm + _INNER_SLEEVE[1]) + jacket_mm + _OUTER_SLEEVE[1]
    if is_box_set:
        grams += _BOX[0]
        mm += _BOX[1]
    return grams, mm


def _pluralize_unit(label: str, qty: int) -> str:
    if qty == 1:
        return f"1 {label}"
    if label.endswith(("s", "S")):
        return f"{qty} {label}"
    return f"{qty} {label}s"


def _hex_to_rgb(hex_str: str) -> tuple[int, int, int] | None:
    match = _HEX_RE.match(str(hex_str or "").strip())
    if not match:
        return None
    val = match.group(1)
    return int(val[0:2], 16), int(val[2:4], 16), int(val[4:6], 16)


def _classify_hue_bucket(hex_str: str, is_monochrome: bool = False) -> tuple[str, str]:
    rgb = _hex_to_rgb(hex_str)
    if rgb is None:
        return "mono", _HUE_BUCKET_META["mono"][1]
    r, g, b = rgb
    h, s, _v = colorsys.rgb_to_hsv(r / 255.0, g / 255.0, b / 255.0)
    normalized_hex = f"#{r:02x}{g:02x}{b:02x}"
    if is_monochrome or s < 0.14:
        return "mono", normalized_hex
    deg = h * 360.0
    if deg >= 345.0 or deg < 20.0:
        return "crimson", normalized_hex
    if deg < 48.0:
        return "amber", normalized_hex
    if deg < 82.0:
        return "ochre", normalized_hex
    if deg < 158.0:
        return "emerald", normalized_hex
    if deg < 205.0:
        return "teal", normalized_hex
    if deg < 255.0:
        return "cobalt", normalized_hex
    if deg < 305.0:
        return "indigo", normalized_hex
    return "plum", normalized_hex


def _resolve_dominant_color(
    rid: int,
    cover_url: str | None,
    cover_palettes: dict[int, dict[str, Any]],
    true_palettes: dict[str, dict[str, Any]],
) -> tuple[str | None, str | None]:
    tp = true_palettes.get(str(rid))
    if isinstance(tp, dict):
        expected_key = str(tp.get("source_key") or "")
        if not expected_key or not cover_url or expected_key == cover_url:
            raw_primary = str(tp.get("raw_primary") or "").strip()
            if _HEX_RE.match(raw_primary):
                bucket, norm_hex = _classify_hue_bucket(
                    raw_primary, is_monochrome=bool(tp.get("is_monochrome", False))
                )
                return norm_hex, bucket

    pal = cover_palettes.get(rid)
    if isinstance(pal, dict):
        primary = str(pal.get("primary") or "").strip()
        if _HEX_RE.match(primary):
            bucket, norm_hex = _classify_hue_bucket(
                primary, is_monochrome=bool(pal.get("is_monochrome", False))
            )
            return norm_hex, bucket

    return None, None


def _compute_longest_streak(active_flags: list[bool]) -> int:
    best = 0
    cur = 0
    for active in active_flags:
        if active:
            cur += 1
            if cur > best:
                best = cur
        else:
            cur = 0
    return best


def _compute_fingerprint(payload: dict[str, Any]) -> str:
    canonical = json.dumps(payload, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def _empty_response(
    *,
    available_years: list[int],
    selected_year: int | None,
    date_mode: str,
    undated_count: int,
    fallback_dated_count: int,
) -> dict[str, Any]:
    months = [
        {
            "month": f"{idx:02d}",
            "label": _MONTH_LABELS[idx - 1],
            "count": 0,
            "discs": 0,
            "spend_usd": 0.0,
            "priced_count": 0,
        }
        for idx in range(1, 13)
    ]
    body: dict[str, Any] = {
        "available_years": available_years,
        "selected_year": selected_year,
        "date_mode": date_mode,
        "undated_count": undated_count,
        "fallback_dated_count": fallback_dated_count,
        "footprint": {
            "total_records": 0,
            "total_discs": 0,
            "vinyl_count": 0,
            "non_vinyl_count": 0,
            "unit_counts": [],
            "shelf_width_cm": 0.0,
            "kallax_cubes": 0.0,
            "weight_kg": 0.0,
        },
        "first_pickup": None,
        "last_pickup": None,
        "records": [],
        "months": months,
        "peak_month": None,
        "peak_spend_month": None,
        "active_months": 0,
        "longest_month_streak": 0,
        "longest_dry_spell_days": None,
        "palette_swatches": [],
        "pressing": {
            "colored_count": 0,
            "classic_black_count": 0,
            "colored_pct": 0.0,
            "top_finish": None,
            "by_finish": [],
            "by_disc_config": [],
        },
        "listening": {
            "total_tracks": 0,
            "timed_tracks": 0,
            "total_duration_seconds": 0,
            "total_sides": 0,
        },
        "taste": {
            "oldest_release": None,
            "newest_release": None,
            "median_release_year": None,
            "by_decade": [],
            "top_styles": [],
            "top_genres": [],
            "top_artists": [],
            "top_labels": [],
            "new_artists_count": 0,
            "returning_artists_count": 0,
            "new_artists_sample": [],
        },
        "rarity": None,
        "ledger": None,
        "retailers": None,
        "franchises": None,
        "editions": None,
        "preorders": None,
        "ratings": None,
    }
    body["fingerprint"] = _compute_fingerprint(body)
    return body


def compute_year_in_vinyl(
    releases: list[dict[str, Any]],
    purchases_by_rid: dict[int, dict[str, Any]],
    last_known_prices: dict[int, float],
    preorders: list[dict[str, Any]],
    *,
    release_series: dict[int, dict[str, Any]] | None = None,
    release_editions: dict[int, dict[str, Any]] | None = None,
    pressing_overrides: dict[int, dict[str, Any]] | None = None,
    cover_overrides: dict[int, dict[str, Any]] | None = None,
    cover_palettes: dict[int, dict[str, Any]] | None = None,
    true_palettes: dict[str, dict[str, Any]] | None = None,
    year: int | None = None,
    confirmed_only: bool = False,
    floor: float = 2.0,
) -> dict[str, Any]:
    """Compute a self-contained Year in Vinyl recap payload for a single year."""
    date_mode = "confirmed" if confirmed_only else "all"
    series_map = release_series or {}
    editions_map = release_editions or {}
    p_overrides = pressing_overrides or {}
    c_overrides = cover_overrides or {}
    palettes_map = cover_palettes or {}
    true_pal_map = true_palettes or {}

    dated_entries: list[dict[str, Any]] = []
    undated_count = 0
    years_seen: set[int] = set()
    first_seen_artist: dict[str, int] = {}
    first_seen_retailer: dict[str, int] = {}

    for rel in releases:
        rid = int(rel["release_id"])
        purchase = purchases_by_rid.get(rid)

        raw_purchase_date = purchase.get("purchase_date") if purchase else None
        p_y, p_m, p_d, p_norm = parse_date_parts(raw_purchase_date)
        used_fallback = False

        if p_y:
            acq_y, acq_m, acq_d, acq_norm = p_y, p_m, p_d, p_norm
        elif not confirmed_only:
            a_y, a_m, a_d, a_norm = parse_date_parts(rel.get("date_added"))
            if a_y:
                acq_y, acq_m, acq_d, acq_norm = a_y, a_m, a_d, a_norm
                used_fallback = True
            else:
                undated_count += 1
                continue
        else:
            undated_count += 1
            continue

        years_seen.add(acq_y)

        for artist in extract_clean_artists(rel.get("artists")):
            key = artist.casefold()
            if key not in first_seen_artist or acq_y < first_seen_artist[key]:
                first_seen_artist[key] = acq_y

        retailer_raw = str(purchase.get("retailer") or "").strip() if purchase else ""
        if retailer_raw:
            rkey = retailer_raw.casefold()
            if rkey not in first_seen_retailer or acq_y < first_seen_retailer[rkey]:
                first_seen_retailer[rkey] = acq_y

        dated_entries.append(
            {
                "rel": rel,
                "rid": rid,
                "purchase": purchase,
                "year": acq_y,
                "month": acq_m,
                "day": acq_d,
                "date_str": acq_norm,
                "used_fallback": used_fallback,
            }
        )

    available_years = sorted(years_seen, reverse=True)
    selected_year = year if year is not None else (available_years[0] if available_years else None)

    year_entries = (
        [e for e in dated_entries if e["year"] == selected_year]
        if selected_year is not None
        else []
    )
    fallback_dated_count = sum(1 for e in year_entries if e["used_fallback"])

    if not year_entries or selected_year is None:
        return _empty_response(
            available_years=available_years,
            selected_year=selected_year,
            date_mode=date_mode,
            undated_count=undated_count,
            fallback_dated_count=0,
        )

    # Sort chronologically within the selected year
    year_entries.sort(
        key=lambda e: (
            e["month"] if e["month"] is not None else 13,
            e["day"] if e["day"] is not None else 32,
            e["rid"],
        )
    )

    months_data = [
        {
            "month": f"{idx:02d}",
            "label": _MONTH_LABELS[idx - 1],
            "count": 0,
            "discs": 0,
            "spend_usd": 0.0,
            "priced_count": 0,
        }
        for idx in range(1, 13)
    ]

    total_discs = 0
    vinyl_count = 0
    non_vinyl_count = 0
    vinyl_discs = 0
    other_unit_totals: dict[str, int] = defaultdict(int)
    grams_total = 0.0
    mm_total = 0.0

    finish_buckets: dict[str, dict[str, Any]] = defaultdict(
        lambda: {"count": 0, "spend": 0.0, "value": 0.0}
    )
    config_buckets: dict[str, dict[str, Any]] = defaultdict(
        lambda: {"count": 0, "spend": 0.0, "value": 0.0}
    )
    colored_count = 0
    classic_black_count = 0

    total_tracks = 0
    timed_tracks = 0
    total_duration_seconds = 0
    total_sides = 0

    style_counts: dict[str, int] = defaultdict(int)
    genre_counts: dict[str, int] = defaultdict(int)
    artist_counts: dict[str, dict[str, Any]] = {}
    label_counts: dict[str, int] = defaultdict(int)
    decade_counts: dict[str, int] = defaultdict(int)
    release_years: list[int] = []

    hue_buckets: dict[str, dict[str, Any]] = {}
    paletted_total = 0

    priced_count = 0
    total_spend_usd = 0.0
    cohort_traded_count = 0
    cohort_traded_cost = 0.0
    cohort_traded_value = 0.0
    currency_buckets: dict[str, dict[str, Any]] = defaultdict(lambda: {"count": 0, "spend": 0.0})

    retailer_buckets: dict[str, dict[str, Any]] = {}
    media_split_counts: dict[str, int] = defaultdict(int)
    franchise_buckets: dict[str, dict[str, Any]] = {}

    numbered_count = 0
    tracked_number_count = 0
    lowest_num_candidate: tuple[tuple[int, int, int], dict[str, Any]] | None = None

    rated_refs: list[dict[str, Any]] = []
    rating_sum = 0
    five_star_count = 0

    rarity_refs: list[dict[str, Any]] = []
    have_values: list[int] = []
    off_market_refs: list[dict[str, Any]] = []

    priced_refs: list[dict[str, Any]] = []
    gainer_refs: list[dict[str, Any]] = []
    era_refs: list[dict[str, Any]] = []
    full_dates_in_year: list[date] = []
    record_refs: list[dict[str, Any]] = []

    for entry in year_entries:
        rel = entry["rel"]
        rid = entry["rid"]
        purchase = entry["purchase"]
        formats = rel.get("formats") or []
        cover_url, _src = effective_cover_url(
            rid, rel.get("cover_image") or rel.get("thumb") or None, c_overrides.get(rid)
        )
        dominant_color, hue_bucket = _resolve_dominant_color(
            rid, cover_url, palettes_map, true_pal_map
        )
        if hue_bucket and dominant_color:
            paletted_total += 1
            if hue_bucket not in hue_buckets:
                label, fallback_hex = _HUE_BUCKET_META.get(
                    hue_bucket, ("Charcoal & Silver", dominant_color)
                )
                hue_buckets[hue_bucket] = {
                    "key": hue_bucket,
                    "label": label,
                    "hex": dominant_color or fallback_hex,
                    "count": 0,
                    "release_ids": [],
                }
            hue_buckets[hue_bucket]["count"] += 1
            hue_buckets[hue_bucket]["release_ids"].append(rid)

        non_vinyl = is_non_vinyl_release(formats)
        edition = editions_map.get(rid)
        edition_stamp = _format_edition_stamp(edition)
        finish, disc_config, disc_count, traits = _classify_release_pressing(
            rel, override=p_overrides.get(rid), edition=edition
        )
        total_discs += disc_count

        purchase_price: float | None = None
        if purchase and purchase.get("price_usd") is not None:
            purchase_price = float(purchase["price_usd"])

        val = compute_release_valuation(
            rel.get("lowest_price"),
            last_known_prices.get(rid),
            purchase_price,
            floor=floor,
        )

        paid_for_bucket = purchase_price if purchase_price is not None else 0.0
        if non_vinyl:
            non_vinyl_count += 1
            nv_meta = release_other_medium(formats)
            if nv_meta is not None:
                singular = nv_meta[1]
                nv_qty = 0
                for fmt in formats:
                    if isinstance(fmt, dict) and other_medium(fmt) == nv_meta:
                        try:
                            nv_qty += max(1, int(str(fmt.get("qty") or "1").strip() or "1"))
                        except (TypeError, ValueError):
                            nv_qty += 1
                other_unit_totals[singular] += max(1, nv_qty or disc_count)
            pressing_label = disc_config
        else:
            vinyl_count += 1
            vinyl_discs += disc_count
            if finish == "Classic Black":
                classic_black_count += 1
            else:
                colored_count += 1
            finish_buckets[finish]["count"] += 1
            finish_buckets[finish]["spend"] += paid_for_bucket
            finish_buckets[finish]["value"] += val.fallback_value
            config_buckets[disc_config]["count"] += 1
            config_buckets[disc_config]["spend"] += paid_for_bucket
            config_buckets[disc_config]["value"] += val.fallback_value

            g, mm = _estimate_vinyl_footprint(rel, disc_count, "Box Set" in traits)
            grams_total += g
            mm_total += mm
            pressing_label = f"{disc_config} · {finish}" if finish else disc_config

        # Tracks & listening scale
        tracklist = rel.get("tracklist") or []
        sides_found: set[str] = set()
        for tr in tracklist:
            if not isinstance(tr, dict):
                continue
            ttype = str(tr.get("type") or "track").strip().lower()
            if ttype == "heading":
                continue
            total_tracks += 1
            dur = _parse_duration_seconds(tr.get("duration"))
            if dur is not None:
                timed_tracks += 1
                total_duration_seconds += dur
            if not non_vinyl:
                pos = str(tr.get("position") or "").strip().upper()
                side_match = _SIDE_PREFIX_RE.match(pos)
                if side_match:
                    sides_found.add(side_match.group(1))
        if not non_vinyl:
            total_sides += len(sides_found) if sides_found else disc_count * 2

        # Monthly buckets & date streak tracking
        if entry["month"] is not None:
            m_idx = entry["month"] - 1
            months_data[m_idx]["count"] += 1
            months_data[m_idx]["discs"] += disc_count
            if purchase_price is not None:
                months_data[m_idx]["spend_usd"] = round(
                    months_data[m_idx]["spend_usd"] + purchase_price, 2
                )
                months_data[m_idx]["priced_count"] += 1
            if entry["day"] is not None:
                try:
                    full_dates_in_year.append(date(entry["year"], entry["month"], entry["day"]))
                except ValueError:
                    pass

        # Taste metadata
        clean_artists = extract_clean_artists(rel.get("artists"))
        for artist in clean_artists:
            akey = artist.casefold()
            if akey not in artist_counts:
                artist_counts[akey] = {
                    "label": artist,
                    "count": 0,
                    "is_new": first_seen_artist.get(akey) == selected_year,
                }
            artist_counts[akey]["count"] += 1

        for style in rel.get("styles") or []:
            s = str(style).strip()
            if s:
                style_counts[s] += 1
        for genre in rel.get("genres") or []:
            gname = str(genre).strip()
            if gname:
                genre_counts[gname] += 1

        labels = rel.get("labels") or []
        if labels and isinstance(labels[0], dict):
            lname = clean_artist_name(str(labels[0].get("name") or "")).strip()
            if lname:
                label_counts[lname] += 1

        raw_rel_year = rel.get("year")
        rel_year: int | None = None
        if (
            isinstance(raw_rel_year, int)
            and not isinstance(raw_rel_year, bool)
            and 1900 <= raw_rel_year <= 2100
        ):
            rel_year = raw_rel_year
            release_years.append(rel_year)
            decade_counts[f"{(rel_year // 10) * 10}s"] += 1

        # Community rarity
        community = rel.get("community") if isinstance(rel.get("community"), dict) else {}
        have_val = community.get("have")
        want_val = community.get("want")
        have = (
            int(have_val)
            if isinstance(have_val, (int, float))
            and not isinstance(have_val, bool)
            and have_val > 0
            else None
        )
        want = (
            int(want_val)
            if isinstance(want_val, (int, float))
            and not isinstance(want_val, bool)
            and want_val >= 0
            else None
        )
        want_have_ratio = round(want / have, 2) if (have and want is not None) else None

        # Base release ref
        ref: dict[str, Any] = {
            "release_id": rid,
            "title": str(rel.get("title") or ""),
            "artists": clean_artists,
            "year": rel_year,
            "cover_image": cover_url,
            "acquired_date": entry["date_str"],
            "used_fallback_date": bool(entry["used_fallback"]),
            "dominant_color": dominant_color,
            "hue_bucket": hue_bucket,
            "price_usd": round(purchase_price, 2) if purchase_price is not None else None,
            "market_value_usd": (
                round(val.traded_market_value, 2) if val.traded_market_value is not None else None
            ),
            "gain_usd": round(val.gain_usd, 2) if val.gain_usd is not None else None,
            "gain_pct": round(val.gain_pct, 1) if val.gain_pct is not None else None,
            "have": have,
            "want": want,
            "want_have_ratio": want_have_ratio,
            "edition_stamp": edition_stamp,
            "wait_days": None,
            "rating": int(rel["rating"])
            if isinstance(rel.get("rating"), int) and rel["rating"] > 0
            else None,
            "pressing_label": pressing_label,
            "is_non_vinyl": non_vinyl,
        }
        record_refs.append(ref)

        if rel_year is not None:
            era_refs.append(ref)

        if have is not None:
            have_values.append(have)
            rarity_refs.append(ref)
        num_for_sale = rel.get("num_for_sale")
        if (
            isinstance(num_for_sale, int)
            and not isinstance(num_for_sale, bool)
            and num_for_sale == 0
        ):
            off_market_refs.append(ref)

        # Ledger
        if purchase_price is not None:
            priced_count += 1
            total_spend_usd += purchase_price
            priced_refs.append(ref)
            if val.traded_market_value is not None:
                cohort_traded_count += 1
                cohort_traded_cost += purchase_price
                cohort_traded_value += val.traded_market_value
                if val.gain_usd is not None and val.gain_usd > 0:
                    gainer_refs.append(ref)
            cur_code = str(purchase.get("currency") or "USD").strip().upper() or "USD"
            currency_buckets[cur_code]["count"] += 1
            currency_buckets[cur_code]["spend"] += purchase_price

        # Retailers
        retailer_name = str(purchase.get("retailer") or "").strip() if purchase else ""
        if retailer_name:
            rkey = retailer_name.casefold()
            if rkey not in retailer_buckets:
                retailer_buckets[rkey] = {
                    "label": retailer_name,
                    "count": 0,
                    "spend_usd": 0.0,
                    "is_new": first_seen_retailer.get(rkey) == selected_year,
                }
            retailer_buckets[rkey]["count"] += 1
            if purchase_price is not None:
                retailer_buckets[rkey]["spend_usd"] += purchase_price

        # Franchises
        series_row = series_map.get(rid)
        series_name = (
            str(series_row.get("series_name") or "").strip() if isinstance(series_row, dict) else ""
        )
        if series_name:
            raw_mtype = str(series_row.get("media_type") or "other").strip().lower()
            media_label = _MEDIA_SPLIT_LABELS.get(raw_mtype, "Other")
            media_split_counts[media_label] += 1
            fkey = series_name.casefold()
            if fkey not in franchise_buckets:
                franchise_buckets[fkey] = {
                    "name": series_name,
                    "media_type": raw_mtype if raw_mtype in _MEDIA_SPLIT_LABELS else "other",
                    "count": 0,
                    "sample_release_ids": [],
                }
            franchise_buckets[fkey]["count"] += 1
            if len(franchise_buckets[fkey]["sample_release_ids"]) < 4:
                franchise_buckets[fkey]["sample_release_ids"].append(rid)

        # Numbered editions
        is_numbered = ("Numbered" in traits) or bool(edition_stamp)
        if is_numbered:
            numbered_count += 1
            raw_ed_num = edition.get("edition_number") if isinstance(edition, dict) else None
            if raw_ed_num is not None and str(raw_ed_num).strip():
                tracked_number_count += 1
            parsed_num = _parse_numeric_edition(raw_ed_num)
            if parsed_num is not None:
                ed_total = (
                    int(edition["edition_total"])
                    if isinstance(edition, dict)
                    and isinstance(edition.get("edition_total"), int)
                    and edition["edition_total"] > 0
                    else 10**9
                )
                sort_key = (parsed_num, ed_total, rid)
                if lowest_num_candidate is None or sort_key < lowest_num_candidate[0]:
                    lowest_num_candidate = (sort_key, ref)

        # Ratings
        raw_rating = rel.get("rating")
        if isinstance(raw_rating, int) and not isinstance(raw_rating, bool) and raw_rating > 0:
            rating_sum += raw_rating
            if raw_rating == 5:
                five_star_count += 1
            rated_refs.append(ref)

    # Footprint summary
    unit_counts: list[str] = []
    if vinyl_discs > 0:
        unit_counts.append(_pluralize_unit("LP", vinyl_discs))
    for singular, qty in sorted(other_unit_totals.items(), key=lambda kv: (-kv[1], kv[0])):
        unit_counts.append(_pluralize_unit(singular, qty))

    shelf_width_cm = round(mm_total / 10.0, 1)
    footprint = {
        "total_records": len(record_refs),
        "total_discs": total_discs,
        "vinyl_count": vinyl_count,
        "non_vinyl_count": non_vinyl_count,
        "unit_counts": unit_counts,
        "shelf_width_cm": shelf_width_cm,
        "kallax_cubes": round(shelf_width_cm / KALLAX_CUBE_CM, 2),
        "weight_kg": round(grams_total / 1000.0, 2),
    }

    # Monthly stats, streaks, and dry spell
    active_months = sum(1 for m in months_data if m["count"] > 0)
    longest_month_streak = _compute_longest_streak([m["count"] > 0 for m in months_data])
    peak_month = (
        max(months_data, key=lambda m: (m["count"], m["spend_usd"], -int(m["month"])))
        if any(m["count"] > 0 for m in months_data)
        else None
    )
    peak_spend_month = (
        max(months_data, key=lambda m: (m["spend_usd"], m["count"], -int(m["month"])))
        if any(m["spend_usd"] > 0 for m in months_data)
        else None
    )

    unique_full_dates = sorted(set(full_dates_in_year))
    longest_dry_spell_days: int | None = None
    if len(unique_full_dates) >= 2:
        gaps = [
            (unique_full_dates[i] - unique_full_dates[i - 1]).days
            for i in range(1, len(unique_full_dates))
        ]
        longest_dry_spell_days = max(gaps)

    # Palette swatches (top 6 hue buckets)
    palette_swatches = [
        {
            "key": entry["key"],
            "hex": entry["hex"],
            "label": entry["label"],
            "count": entry["count"],
            "pct": round((entry["count"] / paletted_total) * 100.0, 1)
            if paletted_total > 0
            else 0.0,
            "release_ids": entry["release_ids"],
        }
        for entry in sorted(hue_buckets.values(), key=lambda x: (-x["count"], x["label"]))[:6]
    ]

    # Pressing summary (vinyl only)
    def _vinyl_pct(cnt: int) -> float:
        return round((cnt / vinyl_count) * 100.0, 1) if vinyl_count > 0 else 0.0

    by_finish = [
        {
            "label": label,
            "count": finish_buckets[label]["count"],
            "pct": _vinyl_pct(finish_buckets[label]["count"]),
            "spend_usd": round(finish_buckets[label]["spend"], 2),
            "value_usd": round(finish_buckets[label]["value"], 2),
        }
        for label in _FINISH_ORDER
        if finish_buckets[label]["count"] > 0
    ]
    by_disc_config = [
        {
            "label": label,
            "count": config_buckets[label]["count"],
            "pct": _vinyl_pct(config_buckets[label]["count"]),
            "spend_usd": round(config_buckets[label]["spend"], 2),
            "value_usd": round(config_buckets[label]["value"], 2),
        }
        for label in _DISC_CONFIG_ORDER
        if config_buckets[label]["count"] > 0
    ]
    top_finish = (
        max(by_finish, key=lambda b: (b["count"], b["label"]))["label"] if by_finish else None
    )
    pressing = {
        "colored_count": colored_count,
        "classic_black_count": classic_black_count,
        "colored_pct": _vinyl_pct(colored_count),
        "top_finish": top_finish,
        "by_finish": by_finish,
        "by_disc_config": by_disc_config,
    }

    # Taste summary
    oldest_release = min(era_refs, key=lambda r: (r["year"], r["release_id"])) if era_refs else None
    newest_release = (
        max(era_refs, key=lambda r: (r["year"], -r["release_id"])) if era_refs else None
    )
    median_release_year = int(round(statistics.median(release_years))) if release_years else None

    sorted_artists = sorted(
        artist_counts.values(), key=lambda x: (-x["count"], x["label"].casefold())
    )
    new_artists = [a["label"] for a in sorted_artists if a["is_new"]]
    returning_artists_count = sum(1 for a in sorted_artists if not a["is_new"])

    taste = {
        "oldest_release": oldest_release,
        "newest_release": newest_release,
        "median_release_year": median_release_year,
        "by_decade": [
            {"label": lbl, "count": cnt, "is_new": False}
            for lbl, cnt in sorted(decade_counts.items(), key=lambda kv: kv[0])
        ],
        "top_styles": [
            {"label": lbl, "count": cnt, "is_new": False}
            for lbl, cnt in sorted(style_counts.items(), key=lambda kv: (-kv[1], kv[0].casefold()))[
                :6
            ]
        ],
        "top_genres": [
            {"label": lbl, "count": cnt, "is_new": False}
            for lbl, cnt in sorted(genre_counts.items(), key=lambda kv: (-kv[1], kv[0].casefold()))[
                :6
            ]
        ],
        "top_artists": [
            {"label": a["label"], "count": a["count"], "is_new": bool(a["is_new"])}
            for a in sorted_artists[:6]
        ],
        "top_labels": [
            {"label": lbl, "count": cnt, "is_new": False}
            for lbl, cnt in sorted(label_counts.items(), key=lambda kv: (-kv[1], kv[0].casefold()))[
                :6
            ]
        ],
        "new_artists_count": len(new_artists),
        "returning_artists_count": returning_artists_count,
        "new_artists_sample": sorted(new_artists, key=str.casefold)[:6],
    }

    # Rarity (Tier A, optional if community data missing)
    rarity: dict[str, Any] | None = None
    if have_values:
        rarest_pickup = min(rarity_refs, key=lambda r: (r["have"], r["release_id"]))
        with_ratio = [r for r in rarity_refs if r["want_have_ratio"] is not None]
        most_wanted_pickup = (
            max(with_ratio, key=lambda r: (r["want_have_ratio"], r["want"] or 0, -r["release_id"]))
            if with_ratio
            else None
        )
        rarity = {
            "tracked_count": len(have_values),
            "median_have": int(round(statistics.median(have_values))),
            "rarest_pickup": rarest_pickup,
            "most_wanted_pickup": most_wanted_pickup,
            "off_market_count": len(off_market_refs),
            "off_market_sample": off_market_refs[:4],
        }

    # Tier B: Ledger
    ledger: dict[str, Any] | None = None
    if priced_count >= 1:
        cohort_gain_usd = cohort_traded_value - cohort_traded_cost
        cohort_gain_pct = (
            (cohort_gain_usd / cohort_traded_cost) * 100.0 if cohort_traded_cost > 0 else 0.0
        )
        priciest_pickup = max(priced_refs, key=lambda r: (r["price_usd"] or 0.0, -r["release_id"]))
        best_bargain = (
            min(priced_refs, key=lambda r: (r["price_usd"] or 0.0, r["release_id"]))
            if priced_count >= 2
            else None
        )
        biggest_gainer = (
            max(gainer_refs, key=lambda r: (r["gain_usd"] or 0.0, -r["release_id"]))
            if gainer_refs
            else None
        )
        currencies = [
            {"code": code, "count": data["count"], "spend_usd": round(data["spend"], 2)}
            for code, data in sorted(
                currency_buckets.items(), key=lambda kv: (-kv[1]["count"], -kv[1]["spend"], kv[0])
            )
        ]
        ledger = {
            "priced_count": priced_count,
            "total_spend_usd": round(total_spend_usd, 2),
            "avg_cost_per_record_usd": round(total_spend_usd / priced_count, 2),
            "avg_cost_per_disc_usd": round(total_spend_usd / total_discs, 2)
            if total_discs > 0
            else 0.0,
            "cohort_traded_count": cohort_traded_count,
            "cohort_traded_cost_usd": round(cohort_traded_cost, 2),
            "cohort_traded_value_usd": round(cohort_traded_value, 2),
            "cohort_gain_usd": round(cohort_gain_usd, 2),
            "cohort_gain_pct": round(cohort_gain_pct, 1),
            "priciest_pickup": priciest_pickup,
            "best_bargain": best_bargain,
            "biggest_gainer": biggest_gainer,
            "currencies": currencies,
        }

    # Tier B: Retailers
    retailers: dict[str, Any] | None = None
    if retailer_buckets:
        sorted_retailers = sorted(
            retailer_buckets.values(),
            key=lambda x: (-x["count"], -x["spend_usd"], x["label"].casefold()),
        )
        new_retailers = [r["label"] for r in sorted_retailers if r["is_new"]]
        retailers = {
            "total_retailers": len(sorted_retailers),
            "top_retailers": [
                {
                    "label": r["label"],
                    "count": r["count"],
                    "spend_usd": round(r["spend_usd"], 2),
                    "is_new": bool(r["is_new"]),
                }
                for r in sorted_retailers[:6]
            ],
            "new_retailers_count": len(new_retailers),
            "new_retailers_sample": sorted(new_retailers, key=str.casefold)[:6],
        }

    # Tier B: Franchises
    franchises: dict[str, Any] | None = None
    tagged_count = sum(media_split_counts.values())
    if tagged_count > 0:
        sorted_franchises = sorted(
            franchise_buckets.values(), key=lambda x: (-x["count"], x["name"].casefold())
        )
        franchises = {
            "tagged_count": tagged_count,
            "tagged_pct": round((tagged_count / len(record_refs)) * 100.0, 1),
            "media_split": [
                {"label": lbl, "count": media_split_counts[lbl], "is_new": False}
                for lbl in _MEDIA_SPLIT_ORDER
                if media_split_counts[lbl] > 0
            ],
            "top_franchises": sorted_franchises[:5],
        }

    # Tier B: Editions
    editions: dict[str, Any] | None = None
    if numbered_count > 0:
        editions = {
            "numbered_count": numbered_count,
            "tracked_number_count": tracked_number_count,
            "lowest_numbered": lowest_num_candidate[1] if lowest_num_candidate else None,
        }

    # Tier B: Arrived Preorders
    ref_by_rid = {r["release_id"]: r for r in record_refs}
    all_releases_by_rid = {int(rel["release_id"]): rel for rel in releases}
    preorder_waits: list[tuple[int, dict[str, Any]]] = []
    for po in preorders:
        if str(po.get("status") or "").strip().lower() != "arrived":
            continue
        order_dt = _parse_full_date(po.get("order_date"))
        if order_dt is None:
            continue
        linked_rid_raw = po.get("linked_release_id")
        linked_rid = int(linked_rid_raw) if isinstance(linked_rid_raw, int) else None
        linked_purchase = purchases_by_rid.get(linked_rid) if linked_rid is not None else None
        arrival_dt = _parse_full_date(
            linked_purchase.get("purchase_date") if linked_purchase else None
        )
        if arrival_dt is None:
            arrival_dt = _parse_full_date(po.get("updated_at"))
        if arrival_dt is None or arrival_dt.year != selected_year:
            continue
        wait_days = (arrival_dt - order_dt).days
        if not (1 <= wait_days <= 1800):
            continue
        if linked_rid is not None and linked_rid in ref_by_rid:
            po_ref = {**ref_by_rid[linked_rid], "wait_days": wait_days}
        elif linked_rid is not None and linked_rid in all_releases_by_rid:
            lrel = all_releases_by_rid[linked_rid]
            lcov, _ = effective_cover_url(
                linked_rid,
                lrel.get("cover_image") or lrel.get("thumb") or None,
                c_overrides.get(linked_rid),
            )
            po_ref = {
                "release_id": linked_rid,
                "title": str(po.get("title") or lrel.get("title") or ""),
                "artists": extract_clean_artists(lrel.get("artists")),
                "year": lrel.get("year") if isinstance(lrel.get("year"), int) else None,
                "cover_image": lcov,
                "acquired_date": arrival_dt.isoformat(),
                "used_fallback_date": False,
                "dominant_color": None,
                "hue_bucket": None,
                "price_usd": round(float(po["price_usd"]), 2)
                if po.get("price_usd") is not None
                else None,
                "market_value_usd": None,
                "gain_usd": None,
                "gain_pct": None,
                "have": None,
                "want": None,
                "want_have_ratio": None,
                "edition_stamp": None,
                "wait_days": wait_days,
                "rating": None,
                "pressing_label": None,
                "is_non_vinyl": False,
            }
        else:
            po_ref = {
                "release_id": 0,
                "title": str(po.get("title") or "Preorder"),
                "artists": [],
                "year": None,
                "cover_image": None,
                "acquired_date": arrival_dt.isoformat(),
                "used_fallback_date": False,
                "dominant_color": None,
                "hue_bucket": None,
                "price_usd": round(float(po["price_usd"]), 2)
                if po.get("price_usd") is not None
                else None,
                "market_value_usd": None,
                "gain_usd": None,
                "gain_pct": None,
                "have": None,
                "want": None,
                "want_have_ratio": None,
                "edition_stamp": None,
                "wait_days": wait_days,
                "rating": None,
                "pressing_label": None,
                "is_non_vinyl": False,
            }
        preorder_waits.append((wait_days, po_ref))

    preorders_summary: dict[str, Any] | None = None
    if preorder_waits:
        longest_wait_ref = max(preorder_waits, key=lambda pair: (pair[0], pair[1]["release_id"]))[1]
        preorders_summary = {
            "arrived_count": len(preorder_waits),
            "avg_wait_days": round(sum(w for w, _ in preorder_waits) / len(preorder_waits), 1),
            "longest_wait": longest_wait_ref,
        }

    # Tier B: Ratings
    ratings: dict[str, Any] | None = None
    if rated_refs:
        sorted_rated = sorted(
            rated_refs, key=lambda r: (-(r["rating"] or 0), r["title"].casefold())
        )
        ratings = {
            "rated_count": len(rated_refs),
            "avg_rating": round(rating_sum / len(rated_refs), 2),
            "five_star_count": five_star_count,
            "top_rated": sorted_rated[:4],
        }

    result: dict[str, Any] = {
        "available_years": available_years,
        "selected_year": selected_year,
        "date_mode": date_mode,
        "undated_count": undated_count,
        "fallback_dated_count": fallback_dated_count,
        "footprint": footprint,
        "first_pickup": record_refs[0] if record_refs else None,
        "last_pickup": record_refs[-1] if record_refs else None,
        "records": record_refs,
        "months": months_data,
        "peak_month": peak_month,
        "peak_spend_month": peak_spend_month,
        "active_months": active_months,
        "longest_month_streak": longest_month_streak,
        "longest_dry_spell_days": longest_dry_spell_days,
        "palette_swatches": palette_swatches,
        "pressing": pressing,
        "listening": {
            "total_tracks": total_tracks,
            "timed_tracks": timed_tracks,
            "total_duration_seconds": total_duration_seconds,
            "total_sides": total_sides,
        },
        "taste": taste,
        "rarity": rarity,
        "ledger": ledger,
        "retailers": retailers,
        "franchises": franchises,
        "editions": editions,
        "preorders": preorders_summary,
        "ratings": ratings,
    }
    result["fingerprint"] = _compute_fingerprint(result)
    return result


_UNSAFE_NARRATIVE_SYMBOL_RE = re.compile(r"[$€£¥]")
_UNSAFE_NARRATIVE_TERM_RE = re.compile(
    r"\b(?:usd|eur|jpy|cny|gbp|spend|spent|spending|price|priced|priciest|cost|costs|"
    r"bargain|gain|gains|profit|roi|retailer|retailers|preorder|preorders|pre-order|"
    r"receipt|receipts)\b",
    re.IGNORECASE,
)


def is_narrative_public_safe(narrative: dict[str, Any] | None) -> bool:
    """Return True only when cached liner notes contain no private financial/retailer terms."""
    if not isinstance(narrative, dict) or not narrative:
        return False
    headline = str(narrative.get("headline") or "").strip()
    summary = str(narrative.get("summary") or "").strip()
    raw_highlights = narrative.get("highlights")
    highlights = (
        [str(item or "").strip() for item in raw_highlights if str(item or "").strip()]
        if isinstance(raw_highlights, list)
        else []
    )
    if not headline and not summary and not highlights:
        return False

    for text in (headline, summary, *highlights):
        if _UNSAFE_NARRATIVE_SYMBOL_RE.search(text) or _UNSAFE_NARRATIVE_TERM_RE.search(text):
            return False
    return True


def _build_narrative_prompt_payload(summary: dict[str, Any]) -> dict[str, Any]:
    """Build a compact, public-safe summary for LLM liner-notes generation.

    Excludes prices, spending, gains, retailers, preorders, raw notes, receipts,
    emails, identifiers, and secrets so cached notes stay safe for the public showcase.
    """
    fp = summary.get("footprint") or {}
    pr = summary.get("pressing") or {}
    taste = summary.get("taste") or {}
    rarity = summary.get("rarity") or None
    franchises = summary.get("franchises") or None
    editions = summary.get("editions") or None

    first_p = summary.get("first_pickup")
    last_p = summary.get("last_pickup")

    payload: dict[str, Any] = {
        "year": summary.get("selected_year"),
        "date_mode": summary.get("date_mode"),
        "total_records": fp.get("total_records", 0),
        "total_discs": fp.get("total_discs", 0),
        "unit_counts": fp.get("unit_counts", []),
        "colored_wax_pct": pr.get("colored_pct", 0.0),
        "top_finish": pr.get("top_finish"),
        "active_months": summary.get("active_months", 0),
        "peak_month": (summary.get("peak_month") or {}).get("label"),
        "peak_month_count": (summary.get("peak_month") or {}).get("count"),
        "longest_month_streak": summary.get("longest_month_streak", 0),
        "longest_dry_spell_days": summary.get("longest_dry_spell_days"),
        "first_pickup": first_p["title"] if first_p else None,
        "last_pickup": last_p["title"] if last_p else None,
        "palette_mood": [
            {"label": s["label"], "count": s["count"]}
            for s in (summary.get("palette_swatches") or [])[:4]
        ],
        "top_styles": [s["label"] for s in (taste.get("top_styles") or [])[:4]],
        "top_artists": [
            {"name": a["label"], "count": a["count"], "is_new": a["is_new"]}
            for a in (taste.get("top_artists") or [])[:4]
        ],
        "new_artists_count": taste.get("new_artists_count", 0),
        "oldest_release_year": (taste.get("oldest_release") or {}).get("year"),
        "newest_release_year": (taste.get("newest_release") or {}).get("year"),
        "median_release_year": taste.get("median_release_year"),
    }
    if rarity and rarity.get("rarest_pickup"):
        rp = rarity["rarest_pickup"]
        payload["rarest_pickup"] = {
            "title": rp["title"],
            "have": rp.get("have"),
            "want": rp.get("want"),
        }
        payload["off_market_count"] = rarity.get("off_market_count", 0)
    if franchises:
        payload["top_franchises"] = [
            f["name"] for f in (franchises.get("top_franchises") or [])[:3]
        ]
    if editions and editions.get("lowest_numbered"):
        payload["lowest_numbered"] = {
            "title": editions["lowest_numbered"]["title"],
            "stamp": editions["lowest_numbered"].get("edition_stamp"),
        }
    return payload


async def generate_year_narrative(
    summary: dict[str, Any],
    llm_client: LLMClient,
    *,
    model: str | None = None,
) -> dict[str, Any]:
    """Generate concise editorial liner notes for a Year in Vinyl summary."""
    target_model = (model or "").strip() or llm_client.default_model
    prompt_data = _build_narrative_prompt_payload(summary)
    messages = [
        {
            "role": "system",
            "content": (
                "You write warm, sharp, editorial liner-note recaps for a vinyl record collector's "
                "annual shelf summary. Focus strictly on the records, music, wax finishes, "
                "sleeve palette, artists, eras, editions, and rarity — never mention prices, "
                "spending, store names, preorders, receipts, or financial gains. "
                "Return JSON only with: "
                "headline (4 to 8 words, evocative, no quotes or emojis), "
                "summary (2 to 3 crisp sentences weaving the collector's year together, "
                "no fabricated facts), "
                "highlights (array of 2 to 3 concise one-line observations, max 16 words each). "
                "Only cite numbers, titles, and facts explicitly present in the provided JSON."
            ),
        },
        {
            "role": "user",
            "content": json.dumps(prompt_data, ensure_ascii=False),
        },
    ]

    parsed, usage = await llm_client.chat_json(
        messages,
        max_tokens=500,
        temperature=0.6,
        model=target_model,
        json_schema=_NARRATIVE_JSON_SCHEMA,
    )

    year_val = summary.get("selected_year") or "This Year"
    headline = str(parsed.get("headline") or f"Your {year_val} Shelf in Review").strip()[:160]
    body = str(parsed.get("summary") or "").strip()[:1200]
    if not body:
        body = f"A memorable year on the shelf across {prompt_data['total_records']} pickups."

    raw_highlights = parsed.get("highlights")
    highlights: list[str] = []
    if isinstance(raw_highlights, list):
        for item in raw_highlights:
            text = str(item or "").strip()[:240]
            if text:
                highlights.append(text)
            if len(highlights) >= 3:
                break

    return {
        "headline": headline,
        "summary": body,
        "highlights": highlights,
        "model": str(usage.get("model") or target_model),
    }
