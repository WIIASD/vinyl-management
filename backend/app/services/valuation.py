from __future__ import annotations

import re
from collections import defaultdict
from dataclasses import dataclass
from typing import Any

from app.models import ValueSource

_DISCOGS_ARTIST_NUM_RE = re.compile(r"\s*\(\d+\)\s*$")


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
                tags.add(desc)
        low_text = text.lower()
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
    }
