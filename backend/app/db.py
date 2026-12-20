from __future__ import annotations

import json
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterator

DEFAULT_SETTINGS: dict[str, Any] = {
    "price_floor_usd": 2.0,
    "fx_rates": {
        "USD": 1.0,
        "CNY": 0.1436,
        "JPY": 0.0068,
        "EUR": 1.08,
        "GBP": 1.27,
    },
    "daily_sync_hour": 3,
    "daily_sync_minute": 0,
    "price_refresh_mode": "daily",
    "price_refresh_weekday": 6,
    "rolling_batch_size": 20,
    "scheduler_enabled": True,
}

DEFAULT_FIELDS: list[tuple[int, str, str, list[str], int]] = [
    (
        1,
        "Media Condition",
        "dropdown",
        [
            "Mint (M)",
            "Near Mint (NM or M-)",
            "Very Good Plus (VG+)",
            "Very Good (VG)",
            "Good Plus (G+)",
            "Good (G)",
            "Fair (F)",
            "Poor (P)",
        ],
        1,
    ),
    (
        2,
        "Sleeve Condition",
        "dropdown",
        [
            "Generic",
            "No Cover",
            "Mint (M)",
            "Near Mint (NM or M-)",
            "Very Good Plus (VG+)",
            "Very Good (VG)",
            "Good Plus (G+)",
            "Good (G)",
            "Fair (F)",
            "Poor (P)",
        ],
        2,
    ),
    (3, "Notes", "textarea", [], 3),
]

DEFAULT_FOLDERS: list[tuple[int, str, int]] = [
    (0, "All", 0),
    (1, "Uncategorized", 0),
]

SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS releases (
    instance_id INTEGER PRIMARY KEY,
    release_id INTEGER NOT NULL,
    folder_id INTEGER NOT NULL DEFAULT 1,
    date_added TEXT,
    rating INTEGER NOT NULL DEFAULT 0,
    title TEXT NOT NULL,
    artists_json TEXT NOT NULL,
    year INTEGER,
    genres_json TEXT NOT NULL,
    styles_json TEXT NOT NULL,
    labels_json TEXT NOT NULL,
    formats_json TEXT NOT NULL,
    cover_image TEXT,
    thumb TEXT,
    master_id INTEGER,
    tracklist_json TEXT NOT NULL,
    identifiers_json TEXT NOT NULL,
    community_json TEXT NOT NULL,
    videos_json TEXT NOT NULL,
    notes_json TEXT NOT NULL,
    media_condition TEXT,
    sleeve_condition TEXT,
    notes_text TEXT,
    lowest_price REAL,
    num_for_sale INTEGER,
    price_updated_at TEXT,
    details_fetched_at TEXT,
    synced_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_releases_release_id ON releases(release_id);

CREATE TABLE IF NOT EXISTS purchases (
    release_id INTEGER PRIMARY KEY,
    price_usd REAL NOT NULL,
    retailer TEXT NOT NULL,
    purchase_date TEXT,
    currency TEXT DEFAULT 'USD',
    original_amount REAL,
    notes TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS price_snapshots (
    snapshot_date TEXT NOT NULL,
    release_id INTEGER NOT NULL,
    title TEXT NOT NULL,
    lowest_price REAL,
    num_for_sale INTEGER,
    source TEXT DEFAULT 'discogs',
    PRIMARY KEY (snapshot_date, release_id)
);
CREATE INDEX IF NOT EXISTS idx_price_snapshots_release_date
    ON price_snapshots(release_id, snapshot_date);

CREATE TABLE IF NOT EXISTS portfolio_snapshots (
    snapshot_date TEXT PRIMARY KEY,
    total_items INTEGER NOT NULL,
    total_cost_usd REAL NOT NULL,
    fallback_value_usd REAL NOT NULL,
    realtime_listings_usd REAL NOT NULL,
    discogs_min_usd REAL,
    discogs_median_usd REAL,
    discogs_max_usd REAL,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS wantlist (
    want_id INTEGER PRIMARY KEY,
    release_id INTEGER NOT NULL,
    date_added TEXT,
    title TEXT NOT NULL,
    artists_json TEXT NOT NULL,
    year INTEGER,
    genres_json TEXT NOT NULL,
    styles_json TEXT NOT NULL,
    labels_json TEXT NOT NULL,
    formats_json TEXT NOT NULL,
    cover_image TEXT,
    thumb TEXT,
    master_id INTEGER,
    resource_url TEXT,
    lowest_price REAL,
    num_for_sale INTEGER,
    synced_at TEXT
);

CREATE TABLE IF NOT EXISTS preorders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    price_usd REAL NOT NULL,
    retailer TEXT NOT NULL,
    order_date TEXT,
    status TEXT NOT NULL DEFAULT 'pending',
    notes TEXT,
    linked_release_id INTEGER,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS unassigned_purchases (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    price_usd REAL NOT NULL,
    retailer TEXT NOT NULL,
    purchase_date TEXT,
    notes TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS collection_fields (
    field_id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    field_type TEXT NOT NULL,
    options_json TEXT NOT NULL,
    position INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS collection_folders (
    folder_id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    count INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS sync_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    job_type TEXT NOT NULL,
    status TEXT NOT NULL,
    started_at TEXT NOT NULL,
    finished_at TEXT,
    items_synced INTEGER DEFAULT 0,
    deep_fetched INTEGER DEFAULT 0,
    prices_refreshed INTEGER DEFAULT 0,
    wantlist_synced INTEGER DEFAULT 0,
    new_releases INTEGER DEFAULT 0,
    error_message TEXT
);

CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value_json TEXT NOT NULL
);
"""


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def parse_notes_fields(
    notes: list[dict[str, Any]] | None,
) -> tuple[str | None, str | None, str | None]:
    media_condition: str | None = None
    sleeve_condition: str | None = None
    notes_text: str | None = None
    if not notes:
        return media_condition, sleeve_condition, notes_text
    for item in notes:
        fid = item.get("field_id")
        raw_val = item.get("value")
        val = str(raw_val).strip() if raw_val is not None else ""
        if not val:
            continue
        if fid == 1:
            media_condition = val
        elif fid == 2:
            sleeve_condition = val
        elif fid == 3:
            notes_text = val
    return media_condition, sleeve_condition, notes_text


def _loads(raw: str | None, default: Any) -> Any:
    if not raw:
        return default
    try:
        return json.loads(raw)
    except json.JSONDecodeError:
        return default


def _dumps(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False)


class VinylStore:
    def __init__(self, db_path: Path | str) -> None:
        self.db_path = Path(db_path)
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self.init_db()

    @contextmanager
    def connect(self) -> Iterator[sqlite3.Connection]:
        conn = sqlite3.connect(str(self.db_path), timeout=30.0)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA journal_mode=WAL;")
        conn.execute("PRAGMA foreign_keys=ON;")
        conn.execute("PRAGMA busy_timeout=5000;")
        try:
            yield conn
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()

    def init_db(self) -> None:
        with self.connect() as conn:
            conn.executescript(SCHEMA_SQL)
            field_count = conn.execute("SELECT COUNT(*) FROM collection_fields").fetchone()[0]
            if field_count == 0:
                conn.executemany(
                    "INSERT INTO collection_fields "
                    "(field_id, name, field_type, options_json, position) VALUES (?, ?, ?, ?, ?)",
                    [
                        (fid, name, ftype, _dumps(opts), pos)
                        for fid, name, ftype, opts, pos in DEFAULT_FIELDS
                    ],
                )
            folder_count = conn.execute("SELECT COUNT(*) FROM collection_folders").fetchone()[0]
            if folder_count == 0:
                conn.executemany(
                    "INSERT INTO collection_folders (folder_id, name, count) VALUES (?, ?, ?)",
                    DEFAULT_FOLDERS,
                )
            for key, value in DEFAULT_SETTINGS.items():
                conn.execute(
                    "INSERT OR IGNORE INTO settings (key, value_json) VALUES (?, ?)",
                    (key, _dumps(value)),
                )

    # ── Settings ─────────────────────────────────────────────────────────────
    def get_settings(self) -> dict[str, Any]:
        with self.connect() as conn:
            rows = conn.execute("SELECT key, value_json FROM settings").fetchall()
        merged = {k: (dict(v) if isinstance(v, dict) else v) for k, v in DEFAULT_SETTINGS.items()}
        for row in rows:
            merged[row["key"]] = _loads(row["value_json"], merged.get(row["key"]))
        return merged

    def update_settings(self, updates: dict[str, Any]) -> dict[str, Any]:
        with self.connect() as conn:
            for key, value in updates.items():
                if key not in DEFAULT_SETTINGS:
                    continue
                if key == "fx_rates" and isinstance(value, dict):
                    row = conn.execute(
                        "SELECT value_json FROM settings WHERE key = 'fx_rates'"
                    ).fetchone()
                    existing = (
                        _loads(row["value_json"], {}) if row else dict(DEFAULT_SETTINGS["fx_rates"])
                    )
                    existing.update({k.upper(): float(v) for k, v in value.items() if float(v) > 0})
                    value = existing
                conn.execute(
                    "INSERT INTO settings (key, value_json) VALUES (?, ?) "
                    "ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json",
                    (key, _dumps(value)),
                )
        return self.get_settings()

    def get_raw_setting(self, key: str) -> Any:
        with self.connect() as conn:
            row = conn.execute("SELECT value_json FROM settings WHERE key = ?", (key,)).fetchone()
        return _loads(row["value_json"], None) if row else None

    def set_raw_setting(self, key: str, value: Any) -> None:
        with self.connect() as conn:
            conn.execute(
                "INSERT INTO settings (key, value_json) VALUES (?, ?) "
                "ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json",
                (key, _dumps(value)),
            )

    # ── Row mapping helpers ──────────────────────────────────────────────────
    @staticmethod
    def _row_to_release(row: sqlite3.Row) -> dict[str, Any]:
        return {
            "instance_id": row["instance_id"],
            "release_id": row["release_id"],
            "folder_id": row["folder_id"],
            "date_added": row["date_added"],
            "rating": row["rating"],
            "title": row["title"],
            "artists": _loads(row["artists_json"], []),
            "year": row["year"],
            "genres": _loads(row["genres_json"], []),
            "styles": _loads(row["styles_json"], []),
            "labels": _loads(row["labels_json"], []),
            "formats": _loads(row["formats_json"], []),
            "cover_image": row["cover_image"] or None,
            "thumb": row["thumb"] or None,
            "master_id": row["master_id"],
            "tracklist": _loads(row["tracklist_json"], []),
            "identifiers": _loads(row["identifiers_json"], []),
            "community": _loads(row["community_json"], {}),
            "videos": _loads(row["videos_json"], []),
            "notes": _loads(row["notes_json"], []),
            "media_condition": row["media_condition"],
            "sleeve_condition": row["sleeve_condition"],
            "notes_text": row["notes_text"],
            "lowest_price": row["lowest_price"],
            "num_for_sale": row["num_for_sale"],
            "price_updated_at": row["price_updated_at"],
            "details_fetched_at": row["details_fetched_at"],
            "synced_at": row["synced_at"],
        }

    # ── Releases ─────────────────────────────────────────────────────────────
    def list_releases(self) -> list[dict[str, Any]]:
        with self.connect() as conn:
            rows = conn.execute(
                "SELECT * FROM releases ORDER BY date_added DESC, release_id DESC"
            ).fetchall()
        return [self._row_to_release(r) for r in rows]

    def count_releases(self) -> int:
        with self.connect() as conn:
            return int(conn.execute("SELECT COUNT(*) FROM releases").fetchone()[0])

    def get_release_by_id(self, release_id: int) -> dict[str, Any] | None:
        with self.connect() as conn:
            row = conn.execute(
                "SELECT * FROM releases WHERE release_id = ? ORDER BY date_added DESC LIMIT 1",
                (release_id,),
            ).fetchone()
        return self._row_to_release(row) if row else None

    def get_releases_by_instance(self) -> dict[int, dict[str, Any]]:
        with self.connect() as conn:
            rows = conn.execute("SELECT * FROM releases").fetchall()
        return {int(r["instance_id"]): self._row_to_release(r) for r in rows}

    def get_releases_for_price_refresh(self, limit: int | None = None) -> list[dict[str, Any]]:
        sql = (
            "SELECT * FROM releases "
            "ORDER BY (price_updated_at IS NOT NULL), price_updated_at ASC, release_id ASC"
        )
        params: tuple[Any, ...] = ()
        if limit is not None:
            sql += " LIMIT ?"
            params = (limit,)
        with self.connect() as conn:
            rows = conn.execute(sql, params).fetchall()
        return [self._row_to_release(r) for r in rows]

    def upsert_release(self, rec: dict[str, Any]) -> None:
        self.upsert_releases_bulk([rec])

    def upsert_releases_bulk(
        self, records: list[dict[str, Any]], delete_missing: bool = False
    ) -> None:
        with self.connect() as conn:
            if delete_missing:
                keep_ids = {int(r["instance_id"]) for r in records}
                existing_ids = {
                    int(r[0]) for r in conn.execute("SELECT instance_id FROM releases").fetchall()
                }
                removed = existing_ids - keep_ids
                if removed:
                    conn.executemany(
                        "DELETE FROM releases WHERE instance_id = ?",
                        [(iid,) for iid in removed],
                    )
            for rec in records:
                notes = rec.get("notes") or []
                media_c = rec.get("media_condition")
                sleeve_c = rec.get("sleeve_condition")
                notes_t = rec.get("notes_text")
                if media_c is None and sleeve_c is None and notes_t is None and notes:
                    media_c, sleeve_c, notes_t = parse_notes_fields(notes)
                conn.execute(
                    """
                    INSERT INTO releases (
                        instance_id, release_id, folder_id, date_added, rating, title,
                        artists_json, year, genres_json, styles_json, labels_json, formats_json,
                        cover_image, thumb, master_id, tracklist_json, identifiers_json,
                        community_json, videos_json, notes_json, media_condition,
                        sleeve_condition, notes_text, lowest_price, num_for_sale,
                        price_updated_at, details_fetched_at, synced_at
                    ) VALUES (
                        ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
                        ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
                    )
                    ON CONFLICT(instance_id) DO UPDATE SET
                        release_id = excluded.release_id,
                        folder_id = excluded.folder_id,
                        date_added = excluded.date_added,
                        rating = excluded.rating,
                        title = excluded.title,
                        artists_json = excluded.artists_json,
                        year = excluded.year,
                        genres_json = excluded.genres_json,
                        styles_json = excluded.styles_json,
                        labels_json = excluded.labels_json,
                        formats_json = excluded.formats_json,
                        cover_image = excluded.cover_image,
                        thumb = excluded.thumb,
                        master_id = excluded.master_id,
                        tracklist_json = excluded.tracklist_json,
                        identifiers_json = excluded.identifiers_json,
                        community_json = excluded.community_json,
                        videos_json = excluded.videos_json,
                        notes_json = excluded.notes_json,
                        media_condition = excluded.media_condition,
                        sleeve_condition = excluded.sleeve_condition,
                        notes_text = excluded.notes_text,
                        lowest_price = excluded.lowest_price,
                        num_for_sale = excluded.num_for_sale,
                        price_updated_at = excluded.price_updated_at,
                        details_fetched_at = excluded.details_fetched_at,
                        synced_at = excluded.synced_at
                    """,
                    (
                        int(rec["instance_id"]),
                        int(rec["release_id"]),
                        int(rec.get("folder_id") or 1),
                        rec.get("date_added"),
                        int(rec.get("rating") or 0),
                        rec["title"],
                        _dumps(rec.get("artists") or []),
                        rec.get("year") or None,
                        _dumps(rec.get("genres") or []),
                        _dumps(rec.get("styles") or []),
                        _dumps(rec.get("labels") or []),
                        _dumps(rec.get("formats") or []),
                        rec.get("cover_image") or None,
                        rec.get("thumb") or None,
                        rec.get("master_id") or None,
                        _dumps(rec.get("tracklist") or []),
                        _dumps(rec.get("identifiers") or []),
                        _dumps(rec.get("community") or {}),
                        _dumps(rec.get("videos") or []),
                        _dumps(notes),
                        media_c,
                        sleeve_c,
                        notes_t,
                        rec.get("lowest_price"),
                        rec.get("num_for_sale"),
                        rec.get("price_updated_at"),
                        rec.get("details_fetched_at"),
                        rec.get("synced_at"),
                    ),
                )

    def update_release_discogs_fields(
        self,
        instance_id: int,
        *,
        rating: int | None = None,
        folder_id: int | None = None,
        media_condition: str | None = None,
        sleeve_condition: str | None = None,
        notes_text: str | None = None,
    ) -> dict[str, Any] | None:
        with self.connect() as conn:
            row = conn.execute(
                "SELECT * FROM releases WHERE instance_id = ?", (instance_id,)
            ).fetchone()
            if not row:
                return None
            notes = _loads(row["notes_json"], [])
            notes_map = {int(n["field_id"]): n.get("value", "") for n in notes if "field_id" in n}

            new_rating = row["rating"] if rating is None else int(rating)
            new_folder = row["folder_id"] if folder_id is None else int(folder_id)
            new_media = row["media_condition"]
            new_sleeve = row["sleeve_condition"]
            new_notes_text = row["notes_text"]

            if media_condition is not None:
                new_media = media_condition.strip() or None
                notes_map[1] = media_condition.strip()
            if sleeve_condition is not None:
                new_sleeve = sleeve_condition.strip() or None
                notes_map[2] = sleeve_condition.strip()
            if notes_text is not None:
                new_notes_text = notes_text.strip() or None
                notes_map[3] = notes_text.strip()

            updated_notes = [
                {"field_id": fid, "value": val} for fid, val in sorted(notes_map.items()) if val
            ]
            conn.execute(
                """
                UPDATE releases
                SET rating = ?, folder_id = ?, media_condition = ?,
                    sleeve_condition = ?, notes_text = ?, notes_json = ?
                WHERE instance_id = ?
                """,
                (
                    new_rating,
                    new_folder,
                    new_media,
                    new_sleeve,
                    new_notes_text,
                    _dumps(updated_notes),
                    instance_id,
                ),
            )
            updated = conn.execute(
                "SELECT * FROM releases WHERE instance_id = ?", (instance_id,)
            ).fetchone()
        return self._row_to_release(updated) if updated else None

    def update_release_price(
        self,
        release_id: int,
        lowest_price: float | None,
        num_for_sale: int | None,
        updated_at: str,
    ) -> None:
        with self.connect() as conn:
            conn.execute(
                """
                UPDATE releases
                SET lowest_price = ?, num_for_sale = ?, price_updated_at = ?
                WHERE release_id = ?
                """,
                (lowest_price, num_for_sale, updated_at, release_id),
            )

    def delete_release_by_instance(self, instance_id: int) -> None:
        with self.connect() as conn:
            conn.execute("DELETE FROM releases WHERE instance_id = ?", (instance_id,))

    # ── Purchases ────────────────────────────────────────────────────────────
    @staticmethod
    def _row_to_purchase(row: sqlite3.Row) -> dict[str, Any]:
        return dict(row)

    def list_purchases(self) -> dict[int, dict[str, Any]]:
        with self.connect() as conn:
            rows = conn.execute("SELECT * FROM purchases").fetchall()
        return {int(r["release_id"]): self._row_to_purchase(r) for r in rows}

    def get_purchase(self, release_id: int) -> dict[str, Any] | None:
        with self.connect() as conn:
            row = conn.execute(
                "SELECT * FROM purchases WHERE release_id = ?", (release_id,)
            ).fetchone()
        return self._row_to_purchase(row) if row else None

    def upsert_purchase(
        self,
        release_id: int,
        *,
        price_usd: float,
        retailer: str,
        purchase_date: str | None = None,
        currency: str = "USD",
        original_amount: float | None = None,
        notes: str | None = None,
    ) -> dict[str, Any]:
        now = utc_now_iso()
        with self.connect() as conn:
            existing = conn.execute(
                "SELECT created_at FROM purchases WHERE release_id = ?", (release_id,)
            ).fetchone()
            created_at = existing["created_at"] if existing else now
            conn.execute(
                """
                INSERT INTO purchases (
                    release_id, price_usd, retailer, purchase_date, currency,
                    original_amount, notes, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(release_id) DO UPDATE SET
                    price_usd = excluded.price_usd,
                    retailer = excluded.retailer,
                    purchase_date = excluded.purchase_date,
                    currency = excluded.currency,
                    original_amount = excluded.original_amount,
                    notes = excluded.notes,
                    updated_at = excluded.updated_at
                """,
                (
                    release_id,
                    round(float(price_usd), 2),
                    retailer.strip(),
                    purchase_date or None,
                    (currency or "USD").upper(),
                    original_amount,
                    notes.strip() if notes else None,
                    created_at,
                    now,
                ),
            )
            row = conn.execute(
                "SELECT * FROM purchases WHERE release_id = ?", (release_id,)
            ).fetchone()
        return self._row_to_purchase(row)

    def delete_purchase(self, release_id: int) -> bool:
        with self.connect() as conn:
            cur = conn.execute("DELETE FROM purchases WHERE release_id = ?", (release_id,))
        return cur.rowcount > 0

    def list_retailers(self) -> list[str]:
        with self.connect() as conn:
            rows = conn.execute(
                """
                SELECT retailer, COUNT(*) as cnt FROM (
                    SELECT retailer FROM purchases
                    UNION ALL
                    SELECT retailer FROM preorders
                    UNION ALL
                    SELECT retailer FROM unassigned_purchases
                )
                WHERE retailer IS NOT NULL AND TRIM(retailer) != ''
                GROUP BY retailer
                ORDER BY cnt DESC, retailer ASC
                """
            ).fetchall()
        return [str(r["retailer"]) for r in rows]

    # ── Price Snapshots ──────────────────────────────────────────────────────
    def upsert_price_snapshots(
        self, rows: list[tuple[str, int, str, float | None, int | None, str]]
    ) -> None:
        if not rows:
            return
        with self.connect() as conn:
            conn.executemany(
                """
                INSERT INTO price_snapshots (
                    snapshot_date, release_id, title, lowest_price, num_for_sale, source
                ) VALUES (?, ?, ?, ?, ?, ?)
                ON CONFLICT(snapshot_date, release_id) DO UPDATE SET
                    title = excluded.title,
                    lowest_price = excluded.lowest_price,
                    num_for_sale = excluded.num_for_sale,
                    source = excluded.source
                """,
                rows,
            )

    def list_price_snapshots(self, release_id: int | None = None) -> list[dict[str, Any]]:
        with self.connect() as conn:
            if release_id is not None:
                rows = conn.execute(
                    "SELECT * FROM price_snapshots WHERE release_id = ? ORDER BY snapshot_date ASC",
                    (release_id,),
                ).fetchall()
            else:
                rows = conn.execute(
                    "SELECT * FROM price_snapshots ORDER BY snapshot_date ASC, release_id ASC"
                ).fetchall()
        return [dict(r) for r in rows]

    def get_last_known_prices(self, floor: float = 2.0) -> dict[int, float]:
        with self.connect() as conn:
            rows = conn.execute(
                """
                SELECT release_id, lowest_price
                FROM price_snapshots
                WHERE lowest_price IS NOT NULL AND lowest_price > ?
                ORDER BY snapshot_date ASC
                """,
                (floor,),
            ).fetchall()
        result: dict[int, float] = {}
        for row in rows:
            result[int(row["release_id"])] = float(row["lowest_price"])
        return result

    def count_price_snapshots(self) -> int:
        with self.connect() as conn:
            return int(conn.execute("SELECT COUNT(*) FROM price_snapshots").fetchone()[0])

    # ── Portfolio Snapshots ──────────────────────────────────────────────────
    def upsert_portfolio_snapshot(
        self,
        snapshot_date: str,
        *,
        total_items: int,
        total_cost_usd: float,
        fallback_value_usd: float,
        realtime_listings_usd: float,
        discogs_min_usd: float | None = None,
        discogs_median_usd: float | None = None,
        discogs_max_usd: float | None = None,
    ) -> None:
        now = utc_now_iso()
        with self.connect() as conn:
            existing = conn.execute(
                "SELECT discogs_min_usd, discogs_median_usd, discogs_max_usd "
                "FROM portfolio_snapshots WHERE snapshot_date = ?",
                (snapshot_date,),
            ).fetchone()
            if existing:
                if discogs_min_usd is None:
                    discogs_min_usd = existing["discogs_min_usd"]
                if discogs_median_usd is None:
                    discogs_median_usd = existing["discogs_median_usd"]
                if discogs_max_usd is None:
                    discogs_max_usd = existing["discogs_max_usd"]
            conn.execute(
                """
                INSERT INTO portfolio_snapshots (
                    snapshot_date, total_items, total_cost_usd, fallback_value_usd,
                    realtime_listings_usd, discogs_min_usd, discogs_median_usd,
                    discogs_max_usd, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(snapshot_date) DO UPDATE SET
                    total_items = excluded.total_items,
                    total_cost_usd = excluded.total_cost_usd,
                    fallback_value_usd = excluded.fallback_value_usd,
                    realtime_listings_usd = excluded.realtime_listings_usd,
                    discogs_min_usd = excluded.discogs_min_usd,
                    discogs_median_usd = excluded.discogs_median_usd,
                    discogs_max_usd = excluded.discogs_max_usd,
                    created_at = excluded.created_at
                """,
                (
                    snapshot_date,
                    total_items,
                    round(total_cost_usd, 2),
                    round(fallback_value_usd, 2),
                    round(realtime_listings_usd, 2),
                    discogs_min_usd,
                    discogs_median_usd,
                    discogs_max_usd,
                    now,
                ),
            )

    def list_portfolio_snapshots(self) -> list[dict[str, Any]]:
        with self.connect() as conn:
            rows = conn.execute(
                "SELECT * FROM portfolio_snapshots ORDER BY snapshot_date ASC"
            ).fetchall()
        return [dict(r) for r in rows]

    # ── Wantlist ─────────────────────────────────────────────────────────────
    def replace_wantlist(self, items: list[dict[str, Any]]) -> None:
        with self.connect() as conn:
            conn.execute("DELETE FROM wantlist")
            for item in items:
                conn.execute(
                    """
                    INSERT OR REPLACE INTO wantlist (
                        want_id, release_id, date_added, title, artists_json, year,
                        genres_json, styles_json, labels_json, formats_json,
                        cover_image, thumb, master_id, resource_url,
                        lowest_price, num_for_sale, synced_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        int(item["want_id"]),
                        int(item.get("release_id") or item["want_id"]),
                        item.get("date_added"),
                        item["title"],
                        _dumps(item.get("artists") or []),
                        item.get("year") or None,
                        _dumps(item.get("genres") or []),
                        _dumps(item.get("styles") or []),
                        _dumps(item.get("labels") or []),
                        _dumps(item.get("formats") or []),
                        item.get("cover_image") or None,
                        item.get("thumb") or None,
                        item.get("master_id") or None,
                        item.get("resource_url"),
                        item.get("lowest_price"),
                        item.get("num_for_sale"),
                        item.get("synced_at"),
                    ),
                )

    def list_wantlist(self) -> list[dict[str, Any]]:
        with self.connect() as conn:
            rows = conn.execute(
                "SELECT * FROM wantlist ORDER BY date_added DESC, title ASC"
            ).fetchall()
        return [
            {
                "want_id": r["want_id"],
                "release_id": r["release_id"],
                "date_added": r["date_added"],
                "title": r["title"],
                "artists": _loads(r["artists_json"], []),
                "year": r["year"],
                "genres": _loads(r["genres_json"], []),
                "styles": _loads(r["styles_json"], []),
                "labels": _loads(r["labels_json"], []),
                "formats": _loads(r["formats_json"], []),
                "cover_image": r["cover_image"] or None,
                "thumb": r["thumb"] or None,
                "master_id": r["master_id"],
                "resource_url": r["resource_url"],
                "lowest_price": r["lowest_price"],
                "num_for_sale": r["num_for_sale"],
                "synced_at": r["synced_at"],
            }
            for r in rows
        ]

    def delete_wantlist_item(self, release_id: int) -> bool:
        with self.connect() as conn:
            cur = conn.execute("DELETE FROM wantlist WHERE release_id = ?", (release_id,))
        return cur.rowcount > 0

    # ── Preorders ────────────────────────────────────────────────────────────
    def list_preorders(self) -> list[dict[str, Any]]:
        with self.connect() as conn:
            rows = conn.execute(
                "SELECT * FROM preorders "
                "ORDER BY CASE status WHEN 'pending' THEN 0 WHEN 'shipped' THEN 1 ELSE 2 END, "
                "order_date DESC, id DESC"
            ).fetchall()
        return [dict(r) for r in rows]

    def get_preorder(self, preorder_id: int) -> dict[str, Any] | None:
        with self.connect() as conn:
            row = conn.execute("SELECT * FROM preorders WHERE id = ?", (preorder_id,)).fetchone()
        return dict(row) if row else None

    def create_preorder(
        self,
        *,
        title: str,
        price_usd: float,
        retailer: str,
        order_date: str | None = None,
        status: str = "pending",
        notes: str | None = None,
        linked_release_id: int | None = None,
    ) -> dict[str, Any]:
        now = utc_now_iso()
        with self.connect() as conn:
            cur = conn.execute(
                """
                INSERT INTO preorders (
                    title, price_usd, retailer, order_date, status, notes,
                    linked_release_id, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    title.strip(),
                    round(float(price_usd), 2),
                    retailer.strip(),
                    order_date or None,
                    status,
                    notes.strip() if notes else None,
                    linked_release_id,
                    now,
                    now,
                ),
            )
            row = conn.execute("SELECT * FROM preorders WHERE id = ?", (cur.lastrowid,)).fetchone()
        return dict(row)

    def update_preorder(self, preorder_id: int, updates: dict[str, Any]) -> dict[str, Any] | None:
        allowed = {
            "title",
            "price_usd",
            "retailer",
            "order_date",
            "status",
            "notes",
            "linked_release_id",
        }
        filtered = {k: v for k, v in updates.items() if k in allowed}
        if not filtered:
            return self.get_preorder(preorder_id)
        if "price_usd" in filtered and filtered["price_usd"] is not None:
            filtered["price_usd"] = round(float(filtered["price_usd"]), 2)
        if "title" in filtered and filtered["title"] is not None:
            filtered["title"] = str(filtered["title"]).strip()
        if "retailer" in filtered and filtered["retailer"] is not None:
            filtered["retailer"] = str(filtered["retailer"]).strip()
        filtered["updated_at"] = utc_now_iso()
        assignments = ", ".join(f"{k} = ?" for k in filtered.keys())
        values = list(filtered.values()) + [preorder_id]
        with self.connect() as conn:
            cur = conn.execute(f"UPDATE preorders SET {assignments} WHERE id = ?", values)
            if cur.rowcount == 0:
                return None
            row = conn.execute("SELECT * FROM preorders WHERE id = ?", (preorder_id,)).fetchone()
        return dict(row) if row else None

    def delete_preorder(self, preorder_id: int) -> bool:
        with self.connect() as conn:
            cur = conn.execute("DELETE FROM preorders WHERE id = ?", (preorder_id,))
        return cur.rowcount > 0

    # ── Unassigned Purchases ─────────────────────────────────────────────────
    def list_unassigned(self) -> list[dict[str, Any]]:
        with self.connect() as conn:
            rows = conn.execute(
                "SELECT * FROM unassigned_purchases ORDER BY purchase_date DESC, id DESC"
            ).fetchall()
        return [dict(r) for r in rows]

    def get_unassigned(self, item_id: int) -> dict[str, Any] | None:
        with self.connect() as conn:
            row = conn.execute(
                "SELECT * FROM unassigned_purchases WHERE id = ?", (item_id,)
            ).fetchone()
        return dict(row) if row else None

    def create_unassigned(
        self,
        *,
        title: str,
        price_usd: float,
        retailer: str,
        purchase_date: str | None = None,
        notes: str | None = None,
    ) -> dict[str, Any]:
        now = utc_now_iso()
        with self.connect() as conn:
            cur = conn.execute(
                """
                INSERT INTO unassigned_purchases (
                    title, price_usd, retailer, purchase_date, notes, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    title.strip(),
                    round(float(price_usd), 2),
                    retailer.strip(),
                    purchase_date or None,
                    notes.strip() if notes else None,
                    now,
                    now,
                ),
            )
            row = conn.execute(
                "SELECT * FROM unassigned_purchases WHERE id = ?", (cur.lastrowid,)
            ).fetchone()
        return dict(row)

    def update_unassigned(self, item_id: int, updates: dict[str, Any]) -> dict[str, Any] | None:
        allowed = {"title", "price_usd", "retailer", "purchase_date", "notes"}
        filtered = {k: v for k, v in updates.items() if k in allowed}
        if not filtered:
            return self.get_unassigned(item_id)
        if "price_usd" in filtered and filtered["price_usd"] is not None:
            filtered["price_usd"] = round(float(filtered["price_usd"]), 2)
        if "title" in filtered and filtered["title"] is not None:
            filtered["title"] = str(filtered["title"]).strip()
        if "retailer" in filtered and filtered["retailer"] is not None:
            filtered["retailer"] = str(filtered["retailer"]).strip()
        filtered["updated_at"] = utc_now_iso()
        assignments = ", ".join(f"{k} = ?" for k in filtered.keys())
        values = list(filtered.values()) + [item_id]
        with self.connect() as conn:
            cur = conn.execute(
                f"UPDATE unassigned_purchases SET {assignments} WHERE id = ?", values
            )
            if cur.rowcount == 0:
                return None
            row = conn.execute(
                "SELECT * FROM unassigned_purchases WHERE id = ?", (item_id,)
            ).fetchone()
        return dict(row) if row else None

    def delete_unassigned(self, item_id: int) -> bool:
        with self.connect() as conn:
            cur = conn.execute("DELETE FROM unassigned_purchases WHERE id = ?", (item_id,))
        return cur.rowcount > 0

    # ── Folders & Custom Fields ──────────────────────────────────────────────
    def replace_folders(self, folders: list[dict[str, Any]]) -> None:
        with self.connect() as conn:
            conn.execute("DELETE FROM collection_folders")
            for f in folders:
                conn.execute(
                    "INSERT INTO collection_folders (folder_id, name, count) VALUES (?, ?, ?)",
                    (int(f["id"]), str(f["name"]), int(f.get("count") or 0)),
                )

    def list_folders(self) -> list[dict[str, Any]]:
        with self.connect() as conn:
            rows = conn.execute(
                "SELECT folder_id, name, count FROM collection_folders ORDER BY folder_id ASC"
            ).fetchall()
        return [dict(r) for r in rows]

    def replace_fields(self, fields: list[dict[str, Any]]) -> None:
        with self.connect() as conn:
            conn.execute("DELETE FROM collection_fields")
            for f in fields:
                conn.execute(
                    "INSERT INTO collection_fields "
                    "(field_id, name, field_type, options_json, position) VALUES (?, ?, ?, ?, ?)",
                    (
                        int(f["id"]),
                        str(f["name"]),
                        str(f.get("type", "text")),
                        _dumps(f.get("options") or []),
                        int(f.get("position") or 0),
                    ),
                )

    def list_fields(self) -> list[dict[str, Any]]:
        with self.connect() as conn:
            rows = conn.execute(
                "SELECT field_id, name, field_type, options_json, position "
                "FROM collection_fields ORDER BY position ASC, field_id ASC"
            ).fetchall()
        return [
            {
                "field_id": r["field_id"],
                "name": r["name"],
                "field_type": r["field_type"],
                "options": _loads(r["options_json"], []),
                "position": r["position"],
            }
            for r in rows
        ]

    # ── Sync Runs ────────────────────────────────────────────────────────────
    def create_sync_run(self, job_type: str) -> int:
        with self.connect() as conn:
            cur = conn.execute(
                "INSERT INTO sync_runs (job_type, status, started_at) VALUES (?, 'running', ?)",
                (job_type, utc_now_iso()),
            )
            return int(cur.lastrowid)

    def finish_sync_run(
        self,
        run_id: int,
        *,
        status: str,
        items_synced: int = 0,
        deep_fetched: int = 0,
        prices_refreshed: int = 0,
        wantlist_synced: int = 0,
        new_releases: int = 0,
        error_message: str | None = None,
    ) -> dict[str, Any]:
        with self.connect() as conn:
            conn.execute(
                """
                UPDATE sync_runs
                SET status = ?, finished_at = ?, items_synced = ?, deep_fetched = ?,
                    prices_refreshed = ?, wantlist_synced = ?, new_releases = ?, error_message = ?
                WHERE id = ?
                """,
                (
                    status,
                    utc_now_iso(),
                    items_synced,
                    deep_fetched,
                    prices_refreshed,
                    wantlist_synced,
                    new_releases,
                    error_message,
                    run_id,
                ),
            )
            row = conn.execute("SELECT * FROM sync_runs WHERE id = ?", (run_id,)).fetchone()
        return dict(row)

    def list_sync_runs(self, limit: int = 30) -> list[dict[str, Any]]:
        with self.connect() as conn:
            rows = conn.execute(
                "SELECT * FROM sync_runs ORDER BY id DESC LIMIT ?", (limit,)
            ).fetchall()
        return [dict(r) for r in rows]

    def get_last_sync_run(self) -> dict[str, Any] | None:
        runs = self.list_sync_runs(limit=1)
        return runs[0] if runs else None

    def get_last_successful_sync_date(self) -> str | None:
        with self.connect() as conn:
            row = conn.execute(
                "SELECT finished_at FROM sync_runs WHERE status = 'success' "
                "ORDER BY id DESC LIMIT 1"
            ).fetchone()
        return str(row["finished_at"]) if row and row["finished_at"] else None
