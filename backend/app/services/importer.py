from __future__ import annotations

import argparse
import csv
import io
import json
from pathlib import Path
from typing import Any

from app.db import VinylStore, parse_notes_fields, utc_now_iso
from app.models import ImportSummary
from app.services.valuation import compute_release_valuation


def import_legacy_json_dir(store: VinylStore, source_dir: Path | str) -> ImportSummary:
    """Import legacy JSON/JSONL files into SQLite (strictly read-only on source_dir)."""
    src = Path(source_dir)
    if not src.is_dir():
        raise FileNotFoundError(f"Legacy vinyl directory not found: {src}")

    summary = ImportSummary()
    now = utc_now_iso()

    # 1. collection.json
    col_path = src / "collection.json"
    if col_path.is_file():
        col_data = json.loads(col_path.read_text(encoding="utf-8"))
        synced_at = col_data.get("synced_at") or now
        releases_to_upsert: list[dict[str, Any]] = []
        for raw in col_data.get("releases", []):
            notes = raw.get("notes") or []
            media_c, sleeve_c, notes_t = parse_notes_fields(notes)
            market = raw.get("marketplace") or {}
            releases_to_upsert.append(
                {
                    "instance_id": int(raw["instance_id"]),
                    "release_id": int(raw["release_id"]),
                    "folder_id": int(raw.get("folder_id") or 1),
                    "date_added": raw.get("date_added"),
                    "rating": int(raw.get("rating") or 0),
                    "title": raw["title"],
                    "artists": raw.get("artists") or [],
                    "year": raw.get("year") or None,
                    "genres": raw.get("genres") or [],
                    "styles": raw.get("styles") or [],
                    "labels": raw.get("labels") or [],
                    "formats": raw.get("formats") or [],
                    "cover_image": raw.get("cover_image") or None,
                    "thumb": raw.get("thumb") or None,
                    "master_id": raw.get("master_id") or None,
                    "tracklist": raw.get("tracklist") or [],
                    "identifiers": raw.get("identifiers") or [],
                    "community": raw.get("community") or {},
                    "videos": raw.get("videos") or [],
                    "notes": notes,
                    "media_condition": media_c,
                    "sleeve_condition": sleeve_c,
                    "notes_text": notes_t,
                    "lowest_price": market.get("lowest_price"),
                    "num_for_sale": market.get("num_for_sale"),
                    "price_updated_at": synced_at,
                    "details_fetched_at": synced_at if raw.get("tracklist") else None,
                    "synced_at": synced_at,
                }
            )
        store.upsert_releases_bulk(releases_to_upsert, delete_missing=False)
        summary.releases_imported = len(releases_to_upsert)

    # 2. purchases_db.json
    purchases_path = src / "purchases_db.json"
    if purchases_path.is_file():
        pdb = json.loads(purchases_path.read_text(encoding="utf-8"))
        for rid_str, entry in pdb.items():
            price = entry.get("price")
            if price is None:
                continue
            store.upsert_purchase(
                int(rid_str),
                price_usd=float(price),
                retailer=str(entry.get("retailer") or "Unknown"),
                purchase_date=entry.get("date") or None,
                currency="USD",
                original_amount=float(price),
                notes=entry.get("notes") or None,
            )
            summary.purchases_imported += 1

    # 3. price_history.jsonl
    history_path = src / "price_history.jsonl"
    if history_path.is_file():
        rows: list[tuple[str, int, str, float | None, int | None, str]] = []
        with history_path.open("r", encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if not line:
                    continue
                try:
                    d = json.loads(line)
                except json.JSONDecodeError:
                    continue
                if "date" not in d or "release_id" not in d:
                    continue
                rows.append(
                    (
                        str(d["date"]),
                        int(d["release_id"]),
                        str(d.get("title") or ""),
                        float(d["lowest_price"]) if d.get("lowest_price") is not None else None,
                        int(d["num_for_sale"]) if d.get("num_for_sale") is not None else None,
                        "legacy_import",
                    )
                )
        store.upsert_price_snapshots(rows)
        summary.price_snapshots_imported = len(rows)

    # 4. wantlist.json
    wantlist_path = src / "wantlist.json"
    if wantlist_path.is_file():
        wl_data = json.loads(wantlist_path.read_text(encoding="utf-8"))
        wl_synced_at = wl_data.get("synced_at") or now
        items = []
        for w in wl_data.get("wants", []):
            wid = int(w["want_id"])
            items.append(
                {
                    "want_id": wid,
                    "release_id": int(w.get("release_id") or wid),
                    "date_added": w.get("date_added"),
                    "title": w["title"],
                    "artists": w.get("artists") or [],
                    "year": w.get("year") or None,
                    "genres": w.get("genres") or [],
                    "styles": w.get("styles") or [],
                    "labels": w.get("labels") or [],
                    "formats": w.get("formats") or [],
                    "cover_image": w.get("cover_image") or None,
                    "thumb": w.get("thumb") or None,
                    "master_id": w.get("master_id") or None,
                    "resource_url": w.get("resource_url"),
                    "lowest_price": w.get("lowest_price"),
                    "num_for_sale": w.get("num_for_sale"),
                    "synced_at": wl_synced_at,
                }
            )
        store.replace_wantlist(items)
        summary.wantlist_imported = len(items)

    # 5. pending_preorders.json (idempotent dedupe)
    preorders_path = src / "pending_preorders.json"
    if preorders_path.is_file():
        po_data = json.loads(preorders_path.read_text(encoding="utf-8"))
        existing_keys = {
            (
                p["title"].strip(),
                round(float(p["price_usd"]), 2),
                p["retailer"].strip(),
                p.get("order_date") or None,
            )
            for p in store.list_preorders()
        }
        for p in po_data.get("preorders", []):
            key = (
                str(p["title"]).strip(),
                round(float(p.get("price") or 0.0), 2),
                str(p.get("retailer") or "Unknown").strip(),
                p.get("date") or None,
            )
            if key in existing_keys:
                continue
            store.create_preorder(
                title=key[0],
                price_usd=key[1],
                retailer=key[2],
                order_date=key[3],
                status=str(p.get("status") or "pending"),
                notes=p.get("notes") or None,
            )
            existing_keys.add(key)
            summary.preorders_imported += 1

    # 6. unassigned_purchases.json (idempotent dedupe)
    unassigned_path = src / "unassigned_purchases.json"
    if unassigned_path.is_file():
        ua_data = json.loads(unassigned_path.read_text(encoding="utf-8"))
        existing_keys = {
            (
                u["title"].strip(),
                round(float(u["price_usd"]), 2),
                u["retailer"].strip(),
                u.get("purchase_date") or None,
            )
            for u in store.list_unassigned()
        }
        for u in ua_data.get("unassigned", []):
            key = (
                str(u["title"]).strip(),
                round(float(u.get("price") or 0.0), 2),
                str(u.get("retailer") or "Unknown").strip(),
                u.get("date") or None,
            )
            if key in existing_keys:
                continue
            store.create_unassigned(
                title=key[0],
                price_usd=key[1],
                retailer=key[2],
                purchase_date=key[3],
                notes=u.get("notes") or None,
            )
            existing_keys.add(key)
            summary.unassigned_imported += 1

    # 7. Seed initial portfolio snapshot for latest price_snapshot date if absent
    settings = store.get_settings()
    floor = float(settings.get("price_floor_usd", 2.0))
    snapshots = store.list_price_snapshots()
    if snapshots:
        latest_date = max(s["snapshot_date"] for s in snapshots)
        existing_portfolio_dates = {p["snapshot_date"] for p in store.list_portfolio_snapshots()}
        if latest_date not in existing_portfolio_dates:
            releases = store.list_releases()
            purchases = store.list_purchases()
            last_known = store.get_last_known_prices(floor=floor)
            total_cost = sum(
                float(purchases[int(r["release_id"])]["price_usd"])
                for r in releases
                if int(r["release_id"]) in purchases
                and purchases[int(r["release_id"])].get("price_usd")
            )
            realtime = sum(
                float(r["lowest_price"]) for r in releases if r.get("lowest_price") is not None
            )
            fallback = sum(
                compute_release_valuation(
                    r.get("lowest_price"),
                    last_known.get(int(r["release_id"])),
                    (
                        float(purchases[int(r["release_id"])]["price_usd"])
                        if int(r["release_id"]) in purchases
                        else None
                    ),
                    floor=floor,
                ).fallback_value
                for r in releases
            )
            store.upsert_portfolio_snapshot(
                latest_date,
                total_items=len(releases),
                total_cost_usd=total_cost,
                fallback_value_usd=fallback,
                realtime_listings_usd=realtime,
            )
            summary.portfolio_snapshots_created = 1

    return summary


def export_backup_json(store: VinylStore) -> dict[str, Any]:
    """Export all user-owned data and price history into a portable JSON structure."""
    purchases = store.list_purchases()
    legacy_purchases = {
        str(rid): {
            "price": p["price_usd"],
            "retailer": p["retailer"],
            "date": p["purchase_date"],
            "currency": p["currency"],
            "original_amount": p["original_amount"],
            "notes": p["notes"],
        }
        for rid, p in sorted(purchases.items())
    }
    return {
        "exported_at": utc_now_iso(),
        "purchases_db": legacy_purchases,
        "preorders": store.list_preorders(),
        "unassigned_purchases": store.list_unassigned(),
        "price_history": store.list_price_snapshots(),
        "portfolio_snapshots": store.list_portfolio_snapshots(),
        "wantlist_watch": store.list_wantlist_watches(),
        "settings": store.get_settings(),
    }


def export_purchases_csv(store: VinylStore) -> str:
    """Export joined collection + purchase ledger as CSV."""
    releases = store.list_releases()
    purchases = store.list_purchases()
    last_known = store.get_last_known_prices(
        floor=float(store.get_settings().get("price_floor_usd", 2.0))
    )

    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(
        [
            "release_id",
            "title",
            "artists",
            "year",
            "rating",
            "media_condition",
            "sleeve_condition",
            "paid_usd",
            "retailer",
            "purchase_date",
            "lowest_price_usd",
            "fallback_value_usd",
            "gain_usd",
            "gain_pct",
            "purchase_notes",
        ]
    )
    for r in releases:
        rid = int(r["release_id"])
        p = purchases.get(rid)
        val = compute_release_valuation(
            r.get("lowest_price"),
            last_known.get(rid),
            float(p["price_usd"]) if p else None,
            floor=float(store.get_settings().get("price_floor_usd", 2.0)),
        )
        writer.writerow(
            [
                rid,
                r["title"],
                "; ".join(r.get("artists") or []),
                r.get("year") or "",
                r.get("rating") or 0,
                r.get("media_condition") or "",
                r.get("sleeve_condition") or "",
                f"{p['price_usd']:.2f}" if p else "",
                p["retailer"] if p else "",
                p.get("purchase_date") or "" if p else "",
                f"{r['lowest_price']:.2f}" if r.get("lowest_price") is not None else "",
                f"{val.fallback_value:.2f}",
                f"{val.gain_usd:.2f}" if val.gain_usd is not None else "",
                f"{val.gain_pct:.1f}" if val.gain_pct is not None else "",
                p.get("notes") or "" if p else "",
            ]
        )
    return buf.getvalue()


def main() -> None:
    parser = argparse.ArgumentParser(description="Import legacy JSON/JSONL vinyl data into SQLite")
    parser.add_argument("--source", required=True, help="Path to legacy vinyl data directory")
    parser.add_argument("--db", required=True, help="Target SQLite DB path")
    args = parser.parse_args()

    store = VinylStore(Path(args.db))
    result = import_legacy_json_dir(store, Path(args.source))
    print(json.dumps(result.model_dump(), indent=2))


if __name__ == "__main__":
    main()
