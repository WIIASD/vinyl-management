from __future__ import annotations

import re
import statistics
from collections import defaultdict
from dataclasses import dataclass
from typing import Any

from app.models import ValueSource
from app.services.media import (
    is_non_vinyl_release,
    is_vinyl_format,
    other_medium,
    release_other_medium,
)

_DISCOGS_ARTIST_NUM_RE = re.compile(r"\s*\(\d+\)\s*$")

_FINISH_ORDER: tuple[str, ...] = (
    "Liquid-Filled",
    "Picture Disc",
    "Glow in the Dark",
    "Splatter",
    "Marble / Swirl / Galaxy",
    "Translucent / Clear",
    "Solid Colored",
    "Classic Black",
)
_FINISH_PRIORITY = {label: idx for idx, label in enumerate(_FINISH_ORDER)}
_DISC_CONFIG_ORDER: tuple[str, ...] = (
    "Box Set",
    "4×LP+",
    "3×LP",
    "2×LP",
    "1×LP",
    '7" / 10"',
)

_OVERRIDE_FINISH_MAP = {
    "liquid": "Liquid-Filled",
    "picture": "Picture Disc",
    "glow": "Glow in the Dark",
    "splatter": "Splatter",
    "swirl": "Marble / Swirl / Galaxy",
    "galaxy": "Marble / Swirl / Galaxy",
    "translucent": "Translucent / Clear",
    "smoke": "Translucent / Clear",
    "solid": "Solid Colored",
    "striped": "Solid Colored",
    "split": "Solid Colored",
    "metallic": "Solid Colored",
    "black": "Classic Black",
}

_NON_COLOR_NOISE_RE = re.compile(
    r"\b(?:180\s*g(?:ram)?|140\s*g(?:ram)?|150\s*g(?:ram)?|200\s*g(?:ram)?|"
    r"gatefold|trifold|first\s+pressing|unofficial\s+release|lenticular\s+cover|"
    r"parallel\s+grooves|special\s+cut|45\s*rpm|33\s*[⅓1/3]*\s*rpm|"
    r"anniversary|gift\s+box\s+edition|limited\s+edition|deluxe\s+edition|"
    r"special\s+edition|numbered|reissue|repress|remaster(?:ed)?|etched|"
    r"heavyweight|edition)\b",
    re.IGNORECASE,
)
_LIQUID_RE = re.compile(
    r"\b(?:liquid[\s-]*fill(?:ed)?|liquid|oil\s+effect|water[\s-]*fill(?:ed)?|sand[\s-]*fill(?:ed)?)\b",
    re.IGNORECASE,
)
_PICTURE_RE = re.compile(r"\bpicture(?:\s*disc)?\b", re.IGNORECASE)
_GLOW_RE = re.compile(r"\b(?:glows?[\s-]+in[\s-]+the[\s-]+dark|gitd)\b", re.IGNORECASE)
_SPLATTER_RE = re.compile(r"\bsplatter\b", re.IGNORECASE)
_SWIRL_RE = re.compile(r"\b(?:swirl|marbled?|galaxy|cornetto|nebula)\b", re.IGNORECASE)
_TRANSLUCENT_RE = re.compile(
    r"\b(?:translucent|transparent|transparant|clear|crystal|smok(?:e|y)|haze|fog|frosted|coke\s*bottle)\b",
    re.IGNORECASE,
)
_SOLID_COLOR_RE = re.compile(
    r"\b(?:colou?red|striped|split|metallic|brushed|nugget|opaque|"
    r"crimson|ruby|blood|oxblood|burgundy|wine|scarlet|cherry|apple|red|"
    r"coral|salmon|pink|blush|rose|magenta|"
    r"orange|tangerine|peach|apricot|amber|honey|ochre|gold(?:en)?|"
    r"lime|yellow|lemon|sunlight|sand|"
    r"emerald|jade|sage|moss|olive|green|forest|pine|mint|"
    r"turquoise|aqua|teal|cyan|marine|cerulean|cobalt|navy|indigo|blue|"
    r"lavender|lilac|purple|violet|plum|velvet|"
    r"copper|bronze|brown|umber|chocolate|walnut|"
    r"silver|chrome|gr[ae]y|ash|slate|cream|ivory|bone|chalk|white)\b",
    re.IGNORECASE,
)

_LIMITED_RE = re.compile(r"\blimited\b", re.IGNORECASE)
_NUMBERED_RE = re.compile(r"\bnumbered\b", re.IGNORECASE)
_BOX_SET_RE = re.compile(r"\bbox\s*set\b", re.IGNORECASE)
_DELUXE_RE = re.compile(
    r"\b(?:deluxe|special\s+edition|collector'?s?\s+edition|anniversary|expanded)\b",
    re.IGNORECASE,
)
_HEAVYWEIGHT_RE = re.compile(r"\b(?:180\s*g(?:ram)?|200\s*g(?:ram)?|heavyweight)\b", re.IGNORECASE)
_GATEFOLD_RE = re.compile(r"\b(?:gatefold|trifold)\b", re.IGNORECASE)
_RPM_45_RE = re.compile(r"\b45\s*rpm\b", re.IGNORECASE)
_REMASTER_ETCHED_RE = re.compile(
    r"\b(?:remaster(?:ed)?|etched|half[\s-]*speed|single\s+sided)\b",
    re.IGNORECASE,
)
_REISSUE_RE = re.compile(r"\b(?:reissue|repress)\b", re.IGNORECASE)


def clean_artist_name(raw: str) -> str:
    """Strip trailing Discogs disambiguation suffix (e.g. ' (2)') and trim."""
    return _DISCOGS_ARTIST_NUM_RE.sub("", str(raw or "")).strip()


def extract_clean_artists(artists: list[str] | None) -> list[str]:
    """Return cleaned, case-insensitively deduplicated artist names."""
    seen: set[str] = set()
    cleaned: list[str] = []
    for raw in artists or []:
        name = clean_artist_name(raw)
        if not name:
            continue
        key = name.casefold()
        if key in seen:
            continue
        seen.add(key)
        cleaned.append(name)
    return cleaned


@dataclass
class ReleaseValuation:
    fallback_value: float
    value_source: ValueSource
    traded_market_value: float | None
    last_known_price: float | None
    gain_usd: float | None
    gain_pct: float | None

    def to_dict(self) -> dict[str, Any]:
        return {
            "fallback_value": round(self.fallback_value, 2),
            "value_source": self.value_source,
            "traded_market_value": (
                round(self.traded_market_value, 2) if self.traded_market_value is not None else None
            ),
            "last_known_price": (
                round(self.last_known_price, 2) if self.last_known_price is not None else None
            ),
            "gain_usd": round(self.gain_usd, 2) if self.gain_usd is not None else None,
            "gain_pct": round(self.gain_pct, 1) if self.gain_pct is not None else None,
        }


def compute_release_valuation(
    lowest_price: float | None,
    last_known_price: float | None,
    purchase_price: float | None,
    floor: float = 2.0,
) -> ReleaseValuation:
    """Apply the 4-tier valuation fallback ignoring junk prices <= floor."""
    active_price = float(lowest_price) if lowest_price is not None else 0.0

    if lowest_price is not None and lowest_price > floor:
        fallback = float(lowest_price)
        source: ValueSource = "marketplace"
        traded: float | None = float(lowest_price)
    elif last_known_price is not None and last_known_price > floor:
        fallback = float(last_known_price)
        source = "history"
        traded = float(last_known_price)
    elif purchase_price is not None and purchase_price > floor:
        fallback = float(purchase_price)
        source = "purchase"
        traded = None
    else:
        fallback = active_price
        source = "raw"
        traded = None

    gain_usd: float | None = None
    gain_pct: float | None = None
    if purchase_price is not None and traded is not None:
        gain_usd = traded - float(purchase_price)
        if purchase_price > 0:
            gain_pct = (gain_usd / float(purchase_price)) * 100.0
        else:
            gain_pct = 0.0

    return ReleaseValuation(
        fallback_value=fallback,
        value_source=source,
        traded_market_value=traded,
        last_known_price=last_known_price,
        gain_usd=gain_usd,
        gain_pct=gain_pct,
    )


def extract_format_tags(formats: list[dict[str, Any]]) -> list[str]:
    """Return normalized format/edition tags for a release."""
    tags: set[str] = set()
    for fmt in formats or []:
        qty_raw = fmt.get("qty")
        name = (fmt.get("name") or "").strip()
        text = (fmt.get("text") or "").strip()
        descs = [str(d).strip() for d in (fmt.get("descriptions") or []) if str(d).strip()]
        if name == "Box Set" or "Box Set" in descs:
            tags.add("Box Set")
        if name == "Vinyl":
            try:
                qty = int(qty_raw) if qty_raw else 1
            except (TypeError, ValueError):
                qty = 1
            if qty >= 2:
                tags.add(f"{qty}×LP")
        for desc in descs:
            if desc in {
                "LP",
                "Limited Edition",
                "Reissue",
                "Compilation",
                "Numbered",
                "Deluxe Edition",
                "Single",
                "45 RPM",
                "Picture Disc",
                "EP",
                '12"',
                '7"',
                '10"',
            }:
                if desc == "Picture Disc" and not is_vinyl_format(fmt):
                    continue
                tags.add(desc)
        low_text = text.lower()
        if is_vinyl_format(fmt):
            if any(
                word in low_text
                for word in (
                    "color",
                    "colour",
                    "splatter",
                    "marble",
                    "clear",
                    "translucent",
                    "transparent",
                    "blue",
                    "red",
                    "green",
                    "pink",
                    "gold",
                    "silver",
                    "white",
                    "orange",
                    "purple",
                    "yellow",
                    "smoke",
                )
            ):
                tags.add("Colored Vinyl")
            if "picture" in low_text:
                tags.add("Picture Disc")
        if "unofficial" in low_text:
            tags.add("Unofficial")
    if not tags:
        tags.add("Other")
    return sorted(tags)


def _format_edition_stamp(edition: dict[str, Any] | None) -> str | None:
    if not isinstance(edition, dict):
        return None
    raw_num = edition.get("edition_number")
    num = str(raw_num).strip() if raw_num is not None else ""
    raw_total = edition.get("edition_total")
    total = (
        raw_total
        if isinstance(raw_total, int) and not isinstance(raw_total, bool) and raw_total > 0
        else None
    )
    if num and total is not None:
        return f"#{num} / {total}"
    if num:
        return f"#{num}"
    if total is not None:
        return f"Ltd. {total}"
    return None


def _has_edition_stamp(edition: dict[str, Any] | None) -> bool:
    return _format_edition_stamp(edition) is not None


def _classify_finish_from_text(
    text: str, is_picture_desc: bool = False, is_glow_desc: bool = False
) -> str:
    if _LIQUID_RE.search(text):
        return "Liquid-Filled"
    if is_picture_desc or _PICTURE_RE.search(text):
        return "Picture Disc"
    if is_glow_desc or _GLOW_RE.search(text):
        return "Glow in the Dark"
    if _SPLATTER_RE.search(text):
        return "Splatter"
    if _SWIRL_RE.search(text):
        return "Marble / Swirl / Galaxy"
    if _TRANSLUCENT_RE.search(text):
        return "Translucent / Clear"
    cleaned = _NON_COLOR_NOISE_RE.sub(" ", text)
    if _SOLID_COLOR_RE.search(cleaned):
        return "Solid Colored"
    return "Classic Black"


def _safe_qty(raw_qty: Any) -> int:
    try:
        qty = int(raw_qty) if raw_qty is not None and str(raw_qty).strip() else 1
    except (TypeError, ValueError):
        return 1
    return max(1, qty)


def _format_non_vinyl_label(formats: list[dict[str, Any]]) -> tuple[str, int] | None:
    non_vinyl = release_other_medium(formats)
    if non_vinyl is None:
        return None
    qty = max(
        1,
        sum(
            _safe_qty(f.get("qty"))
            for f in formats
            if isinstance(f, dict) and other_medium(f) == non_vinyl
        ),
    )
    medium_type = non_vinyl[0]
    label = f"{qty}×{medium_type}" if qty > 1 else medium_type
    return label, qty


def _classify_release_pressing(
    rel: dict[str, Any],
    override: dict[str, Any] | None = None,
    edition: dict[str, Any] | None = None,
) -> tuple[str, str, int, list[str]]:
    """Return (finish, disc_config, disc_count, traits) for a single release."""
    formats = rel.get("formats") or []
    non_vinyl_info = _format_non_vinyl_label(formats)
    if non_vinyl_info is not None:
        nv_label, nv_count = non_vinyl_info
        return "", nv_label, nv_count, []
    vinyl_formats: list[dict[str, Any]] = []
    all_names: list[str] = []
    all_descs: list[str] = []
    all_texts: list[str] = []

    for fmt in formats:
        if not isinstance(fmt, dict):
            continue
        name = str(fmt.get("name") or "").strip()
        text = str(fmt.get("text") or "").strip()
        descs = [str(d).strip() for d in (fmt.get("descriptions") or []) if str(d).strip()]
        if name:
            all_names.append(name)
        if text:
            all_texts.append(text)
        all_descs.extend(descs)
        if not name or re.search(r"vinyl|\blp\b|12\"|10\"|7\"", name, re.IGNORECASE):
            vinyl_formats.append(fmt)

    names_lower = {n.lower() for n in all_names}
    descs_lower = {d.lower() for d in all_descs}
    joined_text = " ".join(all_texts)
    joined_desc_text = " ".join(all_descs)
    combined_meta = f"{joined_desc_text} {joined_text}"

    # Disc count
    override_discs = (
        override.get("discs")
        if isinstance(override, dict) and isinstance(override.get("discs"), list)
        else None
    )
    if override_discs:
        disc_count = len(override_discs)
    elif vinyl_formats:
        disc_count = sum(_safe_qty(f.get("qty")) for f in vinyl_formats)
    else:
        disc_count = sum(_safe_qty(f.get("qty")) for f in formats if isinstance(f, dict)) or 1

    # Finish (mutually exclusive per release; pick highest priority when multi-disc)
    candidate_finishes: list[str] = []
    if override_discs:
        for disc in override_discs:
            raw_finish = (
                str(disc.get("finish") or "").strip().lower() if isinstance(disc, dict) else ""
            )
            candidate_finishes.append(_OVERRIDE_FINISH_MAP.get(raw_finish, "Classic Black"))
    else:
        is_picture_desc = "picture disc" in descs_lower
        for fmt in vinyl_formats or formats:
            if not isinstance(fmt, dict):
                continue
            fmt_descs = {
                str(d).strip().lower() for d in (fmt.get("descriptions") or []) if str(d).strip()
            }
            fmt_text = str(fmt.get("text") or "").strip()
            candidate_finishes.append(
                _classify_finish_from_text(
                    fmt_text,
                    is_picture_desc=is_picture_desc or ("picture disc" in fmt_descs),
                    is_glow_desc=any(_GLOW_RE.search(d) for d in fmt_descs),
                )
            )
    if candidate_finishes:
        finish = min(
            candidate_finishes,
            key=lambda lbl: _FINISH_PRIORITY.get(lbl, len(_FINISH_ORDER)),
        )
    else:
        finish = "Classic Black"

    # Disc configuration (mutually exclusive per release)
    override_packaging = (
        str(override.get("packaging") or "").strip().lower() if isinstance(override, dict) else ""
    )
    is_box_set = (
        override_packaging == "boxset"
        or "box set" in names_lower
        or "box set" in descs_lower
        or bool(_BOX_SET_RE.search(joined_text))
    )
    vinyl_descs_lower = {
        str(d).strip().lower()
        for fmt in vinyl_formats
        for d in (fmt.get("descriptions") or [])
        if str(d).strip()
    }
    has_small_format = bool({'7"', '10"'} & vinyl_descs_lower) and not bool(
        {'12"', "lp"} & vinyl_descs_lower
    )

    if is_box_set:
        disc_config = "Box Set"
    elif disc_count >= 4:
        disc_config = "4×LP+"
    elif override_packaging == "3lp" or disc_count == 3:
        disc_config = "3×LP"
    elif override_packaging == "2lp" or disc_count == 2:
        disc_config = "2×LP"
    elif has_small_format:
        disc_config = '7" / 10"'
    else:
        disc_config = "1×LP"

    # Collector edition traits (overlapping per release)
    traits: list[str] = []
    if "limited edition" in descs_lower or _LIMITED_RE.search(joined_text):
        traits.append("Limited Edition")
    if "numbered" in descs_lower or _NUMBERED_RE.search(joined_text) or _has_edition_stamp(edition):
        traits.append("Numbered")
    if is_box_set:
        traits.append("Box Set")
    if (
        bool(
            {"deluxe edition", "special edition", "collector's edition", "anniversary edition"}
            & descs_lower
        )
        or _DELUXE_RE.search(combined_meta)
    ):
        traits.append("Deluxe / Special")
    if _HEAVYWEIGHT_RE.search(combined_meta):
        traits.append("180g Heavyweight")
    if _GATEFOLD_RE.search(combined_meta):
        traits.append("Gatefold")
    if "45 rpm" in descs_lower or _RPM_45_RE.search(joined_text):
        traits.append("45 RPM")
    if (
        bool({"remastered", "etched", "half-speed", "single sided"} & descs_lower)
        or _REMASTER_ETCHED_RE.search(combined_meta)
    ):
        traits.append("Remastered / Etched")
    if bool({"reissue", "repress"} & descs_lower) or _REISSUE_RE.search(combined_meta):
        traits.append("Reissue / Repress")

    return finish, disc_config, disc_count, traits


def compute_pressing_breakdown(
    releases: list[dict[str, Any]],
    pressing_overrides: dict[int, dict[str, Any]] | None = None,
    release_editions: dict[int, dict[str, Any]] | None = None,
    *,
    spend_by_rid: dict[int, float] | None = None,
    value_by_rid: dict[int, float] | None = None,
) -> dict[str, Any]:
    """Compute mutually exclusive finish & disc-config counts plus overlapping edition traits.

    Only vinyl pressings count; CDs, cassettes and other media are left out.
    """
    releases = [rel for rel in releases if not is_non_vinyl_release(rel.get("formats"))]
    p_overrides = pressing_overrides or {}
    editions = release_editions or {}
    spends = spend_by_rid or {}
    values = value_by_rid or {}

    finish_buckets: dict[str, dict[str, Any]] = defaultdict(
        lambda: {"count": 0, "spend": 0.0, "value": 0.0}
    )
    config_buckets: dict[str, dict[str, Any]] = defaultdict(
        lambda: {"count": 0, "spend": 0.0, "value": 0.0}
    )
    trait_buckets: dict[str, dict[str, Any]] = defaultdict(
        lambda: {"count": 0, "spend": 0.0, "value": 0.0}
    )

    total_discs = 0
    colored_count = 0
    standard_black_count = 0

    for rel in releases:
        rid = int(rel["release_id"])
        finish, disc_config, disc_count, traits = _classify_release_pressing(
            rel,
            override=p_overrides.get(rid),
            edition=editions.get(rid),
        )
        paid = float(spends.get(rid, 0.0))
        val = float(values.get(rid, 0.0))

        total_discs += disc_count
        if finish == "Classic Black":
            standard_black_count += 1
        else:
            colored_count += 1

        finish_buckets[finish]["count"] += 1
        finish_buckets[finish]["spend"] += paid
        finish_buckets[finish]["value"] += val

        config_buckets[disc_config]["count"] += 1
        config_buckets[disc_config]["spend"] += paid
        config_buckets[disc_config]["value"] += val

        for trait in traits:
            trait_buckets[trait]["count"] += 1
            trait_buckets[trait]["spend"] += paid
            trait_buckets[trait]["value"] += val

    total_releases = len(releases)

    def _pct(count: int) -> float:
        return round((count / total_releases) * 100.0, 1) if total_releases > 0 else 0.0

    by_finish = [
        {
            "label": label,
            "count": finish_buckets[label]["count"],
            "pct": _pct(finish_buckets[label]["count"]),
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
            "pct": _pct(config_buckets[label]["count"]),
            "spend_usd": round(config_buckets[label]["spend"], 2),
            "value_usd": round(config_buckets[label]["value"], 2),
        }
        for label in _DISC_CONFIG_ORDER
        if config_buckets[label]["count"] > 0
    ]
    by_edition_trait = sorted(
        [
            {
                "label": label,
                "count": data["count"],
                "pct": _pct(data["count"]),
                "spend_usd": round(data["spend"], 2),
                "value_usd": round(data["value"], 2),
            }
            for label, data in trait_buckets.items()
        ],
        key=lambda item: (-item["count"], item["label"]),
    )

    return {
        "total_discs": total_discs,
        "colored_count": colored_count,
        "standard_black_count": standard_black_count,
        "by_finish": by_finish,
        "by_disc_config": by_disc_config,
        "by_edition_trait": by_edition_trait,
    }


def _detect_flatline(
    series: list[dict[str, Any]], min_days: int = 7
) -> tuple[str | None, str | None]:
    if len(series) < min_days:
        return None, None
    best_start = best_end = None
    best_len = 0
    cur_start = 0
    for i in range(1, len(series)):
        prev = series[i - 1]
        curr = series[i]
        same = (
            prev["realtime_value"] == curr["realtime_value"]
            and prev["priced_count"] == curr["priced_count"]
        )
        if not same:
            run_len = i - cur_start
            if run_len >= min_days and run_len >= best_len:
                best_len = run_len
                best_start = series[cur_start]["date"]
                best_end = series[i - 1]["date"]
            cur_start = i
    run_len = len(series) - cur_start
    if run_len >= min_days and run_len >= best_len:
        best_start = series[cur_start]["date"]
        best_end = series[-1]["date"]
    return best_start, best_end


def compute_portfolio_stats(
    releases: list[dict[str, Any]],
    purchases_by_rid: dict[int, dict[str, Any]],
    last_known_prices: dict[int, float],
    price_snapshots: list[dict[str, Any]],
    portfolio_snapshots: list[dict[str, Any]],
    preorders: list[dict[str, Any]],
    unassigned: list[dict[str, Any]],
    *,
    floor: float = 2.0,
    limit: int = 10,
    cover_overrides: dict[int, dict[str, Any]] | None = None,
    pressing_overrides: dict[int, dict[str, Any]] | None = None,
    release_editions: dict[int, dict[str, Any]] | None = None,
) -> dict[str, Any]:
    total_records = len(releases)
    with_purchase: list[tuple[dict[str, Any], dict[str, Any], ReleaseValuation]] = []
    missing_count = 0

    total_cost = 0.0
    fallback_total = 0.0
    realtime_total = 0.0
    traded_cost = 0.0
    traded_market = 0.0

    style_buckets: dict[str, dict[str, Any]] = defaultdict(
        lambda: {"count": 0, "spend": 0.0, "value": 0.0}
    )
    genre_buckets: dict[str, dict[str, Any]] = defaultdict(
        lambda: {"count": 0, "spend": 0.0, "value": 0.0}
    )
    year_buckets: dict[str, dict[str, Any]] = defaultdict(
        lambda: {"count": 0, "spend": 0.0, "value": 0.0}
    )
    decade_buckets: dict[str, dict[str, Any]] = defaultdict(
        lambda: {"count": 0, "spend": 0.0, "value": 0.0}
    )
    retailer_buckets: dict[str, dict[str, Any]] = defaultdict(
        lambda: {"count": 0, "spend": 0.0, "value": 0.0}
    )
    format_buckets: dict[str, dict[str, Any]] = defaultdict(
        lambda: {"count": 0, "spend": 0.0, "value": 0.0}
    )
    acq_buckets: dict[str, dict[str, Any]] = defaultdict(lambda: {"count": 0, "spend": 0.0})
    confirmed_acq_buckets: dict[str, dict[str, Any]] = defaultdict(
        lambda: {"count": 0, "spend": 0.0}
    )
    missing_purchase_date_count = 0
    spend_by_rid: dict[int, float] = {}
    value_by_rid: dict[int, float] = {}
    val_by_rid: dict[int, ReleaseValuation] = {}

    for rel in releases:
        rid = int(rel["release_id"])
        purchase = purchases_by_rid.get(rid)
        purchase_price = (
            float(purchase["price_usd"])
            if purchase and purchase.get("price_usd") is not None
            else None
        )
        val = compute_release_valuation(
            rel.get("lowest_price"),
            last_known_prices.get(rid),
            purchase_price,
            floor=floor,
        )

        realtime_total += float(rel["lowest_price"]) if rel.get("lowest_price") is not None else 0.0
        fallback_total += val.fallback_value

        paid = purchase_price or 0.0
        spend_by_rid[rid] = paid
        value_by_rid[rid] = val.fallback_value
        val_by_rid[rid] = val
        if purchase:
            if purchase.get("price_usd"):
                total_cost += float(purchase["price_usd"])
            with_purchase.append((rel, purchase, val))
            if val.traded_market_value is not None:
                traded_cost += paid
                traded_market += val.traded_market_value
            ret = purchase.get("retailer") or "Unknown"
            retailer_buckets[ret]["count"] += 1
            retailer_buckets[ret]["spend"] += paid
            retailer_buckets[ret]["value"] += val.fallback_value
            p_date = (purchase.get("purchase_date") or "").strip()
            if p_date and len(p_date) >= 7:
                cmk = p_date[:7]
                confirmed_acq_buckets[cmk]["count"] += 1
                confirmed_acq_buckets[cmk]["spend"] += paid
            else:
                missing_purchase_date_count += 1
        else:
            missing_count += 1

        for s in rel.get("styles") or ["Untagged"]:
            style_buckets[s]["count"] += 1
            style_buckets[s]["spend"] += paid
            style_buckets[s]["value"] += val.fallback_value
        for g in rel.get("genres") or ["Untagged"]:
            genre_buckets[g]["count"] += 1
            genre_buckets[g]["spend"] += paid
            genre_buckets[g]["value"] += val.fallback_value
        year = rel.get("year")
        if year:
            yk = str(year)
            dk = f"{(int(year) // 10) * 10}s"
            year_buckets[yk]["count"] += 1
            year_buckets[yk]["spend"] += paid
            year_buckets[yk]["value"] += val.fallback_value
            decade_buckets[dk]["count"] += 1
            decade_buckets[dk]["spend"] += paid
            decade_buckets[dk]["value"] += val.fallback_value
        for tag in extract_format_tags(rel.get("formats") or []):
            format_buckets[tag]["count"] += 1
            format_buckets[tag]["spend"] += paid
            format_buckets[tag]["value"] += val.fallback_value

        raw_date = (purchase.get("purchase_date") if purchase else None) or rel.get("date_added")
        if raw_date and len(raw_date) >= 7:
            month_key = raw_date[:7]
            acq_buckets[month_key]["count"] += 1
            acq_buckets[month_key]["spend"] += paid

    traded_gain = traded_market - traded_cost
    traded_gain_pct = (traded_gain / traded_cost * 100.0) if traded_cost > 0 else 0.0

    from app.services.cover_service import effective_cover_url

    overrides = cover_overrides or {}
    movers: list[dict[str, Any]] = []
    for rel, purchase, val in with_purchase:
        if val.traded_market_value is None or val.gain_usd is None or val.gain_pct is None:
            continue
        rid = int(rel["release_id"])
        cover_url, _ = effective_cover_url(rid, rel.get("cover_image") or None, overrides.get(rid))
        movers.append(
            {
                "release_id": rid,
                "title": rel["title"],
                "artists": rel.get("artists") or [],
                "cover_image": cover_url,
                "paid": round(float(purchase["price_usd"]), 2),
                "current": round(val.traded_market_value, 2),
                "gain_usd": round(val.gain_usd, 2),
                "gain_pct": round(val.gain_pct, 1),
                "value_source": val.value_source,
            }
        )
    movers.sort(key=lambda x: x["gain_usd"], reverse=True)
    winners = movers[:limit]
    losers = list(reversed(movers[-limit:])) if movers else []

    # Build daily portfolio series with per-release forward-fill
    by_date: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for snap in price_snapshots:
        by_date[str(snap["snapshot_date"])].append(snap)

    portfolio_map = {str(p["snapshot_date"]): p for p in portfolio_snapshots}
    ps_total_dates = {
        d
        for d, ps in portfolio_map.items()
        if (ps.get("total_items") or 0) > 0 and ps.get("fallback_value_usd") is not None
    }
    all_dates = sorted(set(by_date.keys()) | ps_total_dates)
    running_last_known: dict[int, float] = {}
    prev_full_count = 0
    prev_priced_count = 0
    series: list[dict[str, Any]] = []

    for d in all_dates:
        rows = by_date.get(d, [])
        rt_sum = 0.0
        fb_sum = 0.0
        priced = 0
        cost_basis = 0.0
        for row in rows:
            rid = int(row["release_id"])
            lp = row.get("lowest_price")
            if lp is not None:
                rt_sum += float(lp)
                priced += 1
                if float(lp) > floor:
                    running_last_known[rid] = float(lp)
            p_obj = purchases_by_rid.get(rid)
            p_price = (
                float(p_obj["price_usd"]) if p_obj and p_obj.get("price_usd") is not None else None
            )
            if p_price is not None:
                cost_basis += p_price
            if lp is not None and float(lp) > floor:
                fb_sum += float(lp)
            elif rid in running_last_known:
                fb_sum += running_last_known[rid]
            elif p_price is not None and p_price > floor:
                fb_sum += p_price
            elif lp is not None:
                fb_sum += float(lp)
        ps = portfolio_map.get(d, {})
        ps_items = int(ps.get("total_items") or 0)
        has_ps_totals = ps_items > 0 and ps.get("fallback_value_usd") is not None
        if has_ps_totals and (not rows or len(rows) < ps_items):
            series.append(
                {
                    "date": d,
                    "fallback_value": round(float(ps["fallback_value_usd"]), 2),
                    "realtime_value": round(float(ps.get("realtime_listings_usd") or 0.0), 2),
                    "cost_basis": round(float(ps.get("total_cost_usd") or 0.0), 2),
                    "priced_count": (
                        min(prev_priced_count, ps_items) if prev_priced_count > 0 else priced
                    ),
                    "item_count": ps_items,
                    "discogs_min": ps.get("discogs_min_usd"),
                    "discogs_median": ps.get("discogs_median_usd"),
                    "discogs_max": ps.get("discogs_max_usd"),
                }
            )
            prev_full_count = ps_items
            if prev_priced_count == 0 and priced > 0:
                prev_priced_count = priced
            continue
        if not rows:
            continue
        if not has_ps_totals and prev_full_count > 0 and len(rows) < prev_full_count * 0.5:
            continue
        series.append(
            {
                "date": d,
                "fallback_value": round(fb_sum, 2),
                "realtime_value": round(rt_sum, 2),
                "cost_basis": round(cost_basis, 2),
                "priced_count": priced,
                "item_count": len(rows),
                "discogs_min": ps.get("discogs_min_usd"),
                "discogs_median": ps.get("discogs_median_usd"),
                "discogs_max": ps.get("discogs_max_usd"),
            }
        )
        prev_full_count = len(rows)
        prev_priced_count = priced

    flatline_start, flatline_end = _detect_flatline(series, min_days=7)

    # Latest official Discogs valuation snapshot (if any)
    discogs_min = discogs_median = discogs_max = discogs_date = None
    for p in reversed(portfolio_snapshots):
        if p.get("discogs_median_usd") is not None or p.get("discogs_min_usd") is not None:
            discogs_min = p.get("discogs_min_usd")
            discogs_median = p.get("discogs_median_usd")
            discogs_max = p.get("discogs_max_usd")
            discogs_date = p.get("snapshot_date")
            break

    active_preorders = [p for p in preorders if p.get("status") != "arrived"]
    preorders_spend = sum(float(p.get("price_usd") or 0.0) for p in active_preorders)
    unassigned_spend = sum(float(u.get("price_usd") or 0.0) for u in unassigned)

    def _to_breakdown(
        buckets: dict[str, dict[str, Any]], sort_by: str = "count", max_items: int | None = None
    ) -> list[dict[str, Any]]:
        items = [
            {
                "label": k,
                "count": v["count"],
                "spend_usd": round(v["spend"], 2),
                "value_usd": round(v["value"], 2),
            }
            for k, v in buckets.items()
        ]
        if sort_by == "label":
            items.sort(key=lambda x: x["label"])
        elif sort_by == "spend":
            items.sort(key=lambda x: (-x["spend_usd"], -x["count"], x["label"]))
        else:
            items.sort(key=lambda x: (-x["count"], -x["spend_usd"], x["label"]))
        return items[:max_items] if max_items else items

    avg_cost = (total_cost / len(with_purchase)) if with_purchase else 0.0
    avg_value = (fallback_total / total_records) if total_records else 0.0

    p_overrides = pressing_overrides or {}
    editions = release_editions or {}
    pressing_breakdown = compute_pressing_breakdown(
        releases,
        pressing_overrides=p_overrides,
        release_editions=editions,
        spend_by_rid=spend_by_rid,
        value_by_rid=value_by_rid,
    )

    rarity_candidates: list[dict[str, Any]] = []
    haves: list[int] = []
    high_demand_count = 0
    off_market_count = 0
    numbered_count = 0
    for item in pressing_breakdown["by_edition_trait"]:
        if item["label"] == "Numbered":
            numbered_count = item["count"]
            break

    for rel in releases:
        rid = int(rel["release_id"])
        num_for_sale_raw = rel.get("num_for_sale")
        num_for_sale = (
            int(num_for_sale_raw)
            if num_for_sale_raw is not None and not isinstance(num_for_sale_raw, bool)
            else None
        )
        if num_for_sale == 0:
            off_market_count += 1

        community = rel.get("community") or {}
        if not isinstance(community, dict):
            continue
        have_raw = community.get("have")
        want_raw = community.get("want")
        have = (
            int(have_raw)
            if isinstance(have_raw, (int, float)) and not isinstance(have_raw, bool)
            else 0
        )
        want = (
            int(want_raw)
            if isinstance(want_raw, (int, float)) and not isinstance(want_raw, bool)
            else 0
        )
        if have <= 0:
            continue

        haves.append(have)
        if want > have:
            high_demand_count += 1

        cover_url, _ = effective_cover_url(rid, rel.get("cover_image") or None, overrides.get(rid))
        val = val_by_rid[rid]
        display_price = (
            round(val.traded_market_value, 2)
            if val.traded_market_value is not None
            else (round(val.fallback_value, 2) if val.fallback_value > 0 else None)
        )
        lp_raw = rel.get("lowest_price")
        lowest_price = round(float(lp_raw), 2) if lp_raw is not None else None
        non_vinyl_info = _format_non_vinyl_label(rel.get("formats") or [])
        if non_vinyl_info is not None:
            pressing_label = non_vinyl_info[0]
        else:
            finish, disc_config, _, _ = _classify_release_pressing(
                rel,
                override=p_overrides.get(rid),
                edition=editions.get(rid),
            )
            pressing_label = f"{disc_config} · {finish}"
        rarity_candidates.append(
            {
                "release_id": rid,
                "title": rel["title"],
                "artists": rel.get("artists") or [],
                "year": rel.get("year"),
                "cover_image": cover_url,
                "have": have,
                "want": want,
                "want_have_ratio": round(want / have, 2),
                "num_for_sale": num_for_sale,
                "lowest_price": lowest_price,
                "display_price": display_price,
                "pressing_label": pressing_label,
                "edition_stamp": _format_edition_stamp(editions.get(rid)),
            }
        )

    rarest_pressings = sorted(
        rarity_candidates,
        key=lambda x: (x["have"], -x["want"], x["title"].lower()),
    )[:limit]

    demand_pool = [c for c in rarity_candidates if c["have"] >= 5 and c["want"] > 0]
    if not demand_pool:
        demand_pool = [c for c in rarity_candidates if c["have"] >= 1 and c["want"] > 0]
    highest_demand = sorted(
        demand_pool,
        key=lambda x: (-(x["want"] / x["have"]), -x["want"], x["title"].lower()),
    )[:limit]

    rarity_summary = {
        "tracked_count": len(haves),
        "median_have": int(round(statistics.median(haves))) if haves else 0,
        "high_demand_count": high_demand_count,
        "off_market_count": off_market_count,
        "numbered_count": numbered_count,
    }

    return {
        "total_records": total_records,
        "records_with_purchase": len(with_purchase),
        "records_missing_purchase": missing_count,
        "records_missing_purchase_date": missing_purchase_date_count,
        "total_cost_usd": round(total_cost, 2),
        "fallback_value_usd": round(fallback_total, 2),
        "realtime_listings_usd": round(realtime_total, 2),
        "traded_cost_usd": round(traded_cost, 2),
        "traded_market_usd": round(traded_market, 2),
        "traded_gain_usd": round(traded_gain, 2),
        "traded_gain_pct": round(traded_gain_pct, 1),
        "discogs_min_usd": discogs_min,
        "discogs_median_usd": discogs_median,
        "discogs_max_usd": discogs_max,
        "discogs_value_date": discogs_date,
        "avg_cost_usd": round(avg_cost, 2),
        "avg_value_usd": round(avg_value, 2),
        "preorders_count": len(active_preorders),
        "preorders_spend_usd": round(preorders_spend, 2),
        "unassigned_count": len(unassigned),
        "unassigned_spend_usd": round(unassigned_spend, 2),
        "price_floor_usd": floor,
        "winners": winners,
        "losers": losers,
        "series": series,
        "by_style": _to_breakdown(style_buckets, sort_by="count", max_items=12),
        "by_genre": _to_breakdown(genre_buckets, sort_by="count", max_items=10),
        "by_year": _to_breakdown(year_buckets, sort_by="label"),
        "by_decade": _to_breakdown(decade_buckets, sort_by="label"),
        "by_retailer": _to_breakdown(retailer_buckets, sort_by="spend", max_items=12),
        "by_format": _to_breakdown(format_buckets, sort_by="count", max_items=12),
        "acquisitions_by_month": [
            {"month": k, "count": v["count"], "spend_usd": round(v["spend"], 2)}
            for k, v in sorted(acq_buckets.items())
        ],
        "acquisitions_confirmed_by_month": [
            {"month": k, "count": v["count"], "spend_usd": round(v["spend"], 2)}
            for k, v in sorted(confirmed_acq_buckets.items())
        ],
        "flatline_start": flatline_start,
        "flatline_end": flatline_end,
        "rarest_pressings": rarest_pressings,
        "highest_demand": highest_demand,
        "rarity_summary": rarity_summary,
        "pressing_breakdown": pressing_breakdown,
    }
