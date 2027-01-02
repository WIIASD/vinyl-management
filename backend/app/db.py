from __future__ import annotations

import json
import re
import sqlite3
import threading
import uuid
from collections.abc import Iterable, Iterator, Sequence
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

MEDIA_TRIAGE_DISMISS_SCOPES: tuple[str, ...] = ("media", "cover", "previews")
_MEDIA_TRIAGE_DISMISS_SCOPE_ORDER: dict[str, int] = {
    scope: idx for idx, scope in enumerate(MEDIA_TRIAGE_DISMISS_SCOPES)
}


def _sort_triage_dismiss_scopes(scopes: Iterable[str]) -> list[str]:
    unique = {s for s in scopes if s in _MEDIA_TRIAGE_DISMISS_SCOPE_ORDER}
    return sorted(unique, key=lambda s: _MEDIA_TRIAGE_DISMISS_SCOPE_ORDER[s])

DEFAULT_SETTINGS: dict[str, Any] = {
    "archive_title": "",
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
    "wantlist_monitor_enabled": True,
    "wantlist_restock_only_alerts": True,
    "wantlist_grail_tracked_low_alerts": True,
    "wantlist_high_interval_minutes": 5,
    "wantlist_normal_interval_minutes": 30,
    "wantlist_drop_pct_threshold": 15.0,
    "wantlist_alert_cooldown_hours": 24,
    "show_non_vinyl": False,
    "llm_model": "",
    "media_art_enabled": True,
    "media_art_ai_fallback": False,
    "media_art_ai_model": "",
    "telegram_enabled": True,
    "telegram_chat_id": "",
    "telegram_thread_id": None,
    "discord_enabled": True,
    "discord_channel_id": "",
    "discord_thread_id": "",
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
    no_receipt INTEGER NOT NULL DEFAULT 0,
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
    price_updated_at TEXT,
    prev_lowest_price REAL,
    all_time_low REAL,
    all_time_high REAL,
    blocked_from_sale INTEGER NOT NULL DEFAULT 0,
    synced_at TEXT
);

CREATE TABLE IF NOT EXISTS wantlist_watch (
    release_id INTEGER PRIMARY KEY,
    priority TEXT NOT NULL DEFAULT 'normal',
    target_price_usd REAL,
    alert_on_back_in_stock INTEGER NOT NULL DEFAULT 1,
    alert_on_drop_pct REAL,
    notes TEXT,
    last_alerted_price REAL,
    last_alerted_at TEXT,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS wantlist_price_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    observed_at TEXT NOT NULL,
    release_id INTEGER NOT NULL,
    lowest_price REAL,
    num_for_sale INTEGER
);
CREATE INDEX IF NOT EXISTS idx_wantlist_price_events_rel_time
    ON wantlist_price_events(release_id, observed_at);

CREATE TABLE IF NOT EXISTS wantlist_alerts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    release_id INTEGER NOT NULL,
    title TEXT NOT NULL,
    alert_type TEXT NOT NULL,
    old_price REAL,
    new_price REAL,
    target_price REAL,
    num_for_sale INTEGER,
    acknowledged INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    notify_status TEXT,
    notified_at TEXT,
    notify_error TEXT,
    notify_results TEXT
);
CREATE INDEX IF NOT EXISTS idx_wantlist_alerts_created
    ON wantlist_alerts(created_at DESC);

CREATE TABLE IF NOT EXISTS preorders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    price_usd REAL NOT NULL,
    retailer TEXT NOT NULL,
    order_date TEXT,
    expected_ship_date TEXT,
    order_number TEXT,
    currency TEXT,
    item_price REAL,
    shipping_cost REAL,
    tax_amount REAL,
    order_total REAL,
    receipt_id INTEGER,
    order_type TEXT NOT NULL DEFAULT 'preorder',
    status TEXT NOT NULL DEFAULT 'pending',
    notes TEXT,
    linked_release_id INTEGER,
    linked_release_meta_json TEXT,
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

CREATE TABLE IF NOT EXISTS cover_overrides (
    release_id INTEGER PRIMARY KEY,
    source TEXT NOT NULL,
    source_url TEXT NOT NULL,
    local_filename TEXT,
    content_type TEXT,
    width INTEGER,
    height INTEGER,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS cover_palettes (
    release_id INTEGER PRIMARY KEY,
    source_key TEXT NOT NULL,
    primary_hex TEXT NOT NULL,
    secondary_hex TEXT NOT NULL,
    accent_hex TEXT NOT NULL,
    is_monochrome INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS media_art (
    release_id INTEGER PRIMARY KEY,
    source_key TEXT NOT NULL,
    art_json TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    hidden INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS media_triage_dismissals (
    release_id INTEGER NOT NULL,
    scope TEXT NOT NULL,
    reason TEXT NOT NULL DEFAULT 'lacks_discogs_metadata',
    dismissed_at TEXT NOT NULL,
    PRIMARY KEY (release_id, scope)
);

CREATE TABLE IF NOT EXISTS pressing_overrides (
    release_id INTEGER PRIMARY KEY,
    packaging TEXT,
    discs_json TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS back_covers (
    release_id INTEGER PRIMARY KEY,
    image_url TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS gatefold_interiors (
    release_id INTEGER PRIMARY KEY,
    image_url TEXT NOT NULL,
    center_image_url TEXT,
    right_image_url TEXT,
    panel_count INTEGER NOT NULL DEFAULT 2,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS inner_sleeve_picks (
    release_id INTEGER NOT NULL,
    disc INTEGER NOT NULL,
    face TEXT NOT NULL,
    image_url TEXT NOT NULL,
    PRIMARY KEY (release_id, disc, face)
);

CREATE TABLE IF NOT EXISTS release_editions (
    release_id INTEGER PRIMARY KEY,
    edition_number TEXT,
    edition_total INTEGER,
    edition_note TEXT,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS musicbrainz_artists (
    name TEXT PRIMARY KEY,
    mbid TEXT,
    sort_name TEXT,
    fetched_at TEXT NOT NULL,
    website TEXT,
    website_checked_at TEXT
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

CREATE TABLE IF NOT EXISTS purchase_receipts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    sha256 TEXT NOT NULL UNIQUE,
    filename TEXT NOT NULL,
    content_type TEXT NOT NULL,
    file_ext TEXT NOT NULL,
    local_filename TEXT NOT NULL,
    byte_size INTEGER NOT NULL,
    extracted_json TEXT,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS release_receipts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    release_id INTEGER NOT NULL,
    receipt_id INTEGER NOT NULL REFERENCES purchase_receipts(id) ON DELETE CASCADE,
    purchase_date TEXT,
    order_number TEXT,
    retailer_detected TEXT,
    currency TEXT,
    item_price REAL,
    shipping_cost REAL,
    tax_amount REAL,
    order_total REAL,
    confidence TEXT NOT NULL DEFAULT 'medium',
    evidence TEXT NOT NULL DEFAULT '',
    raw_details_json TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(release_id, receipt_id)
);
CREATE INDEX IF NOT EXISTS idx_release_receipts_release_id
    ON release_receipts(release_id);

CREATE TABLE IF NOT EXISTS triage_queue_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    filename TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'queued',
    file_path TEXT,
    receipt_id INTEGER,
    content_type TEXT,
    scope TEXT NOT NULL DEFAULT 'missing_dates',
    match_count INTEGER NOT NULL DEFAULT 0,
    unmatched_count INTEGER NOT NULL DEFAULT 0,
    prompt_tokens INTEGER,
    completion_tokens INTEGER,
    total_tokens INTEGER,
    cost_usd REAL,
    model TEXT,
    error_message TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_triage_queue_status_id
    ON triage_queue_items(status, id);

CREATE TABLE IF NOT EXISTS triage_matches (
    release_id INTEGER PRIMARY KEY,
    title TEXT NOT NULL,
    artists_json TEXT NOT NULL,
    retailer TEXT NOT NULL,
    purchase_date TEXT NOT NULL,
    confidence TEXT NOT NULL DEFAULT 'medium',
    evidence TEXT NOT NULL DEFAULT '',
    source_item_id INTEGER,
    receipt_id INTEGER,
    order_number TEXT,
    retailer_detected TEXT,
    currency TEXT,
    item_price REAL,
    shipping_cost REAL,
    tax_amount REAL,
    order_total REAL,
    raw_details_json TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS triage_unmatched (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    dedupe_key TEXT NOT NULL UNIQUE,
    label TEXT NOT NULL,
    purchase_date TEXT,
    evidence TEXT NOT NULL DEFAULT '',
    source_item_id INTEGER,
    receipt_id INTEGER,
    retailer_detected TEXT,
    order_number TEXT,
    expected_ship_date TEXT,
    currency TEXT,
    item_price REAL,
    shipping_cost REAL,
    tax_amount REAL,
    order_total REAL,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS triage_preorder_drafts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    retailer TEXT NOT NULL DEFAULT '',
    order_date TEXT,
    expected_ship_date TEXT,
    order_number TEXT,
    order_type TEXT NOT NULL DEFAULT 'order',
    currency TEXT,
    item_price REAL,
    shipping_cost REAL,
    tax_amount REAL,
    order_total REAL,
    price_usd REAL,
    confidence TEXT NOT NULL DEFAULT 'medium',
    evidence TEXT NOT NULL DEFAULT '',
    notes TEXT,
    source_item_id INTEGER,
    receipt_id INTEGER,
    raw_details_json TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS release_series (
    release_id INTEGER PRIMARY KEY,
    series_name TEXT,
    media_type TEXT NOT NULL DEFAULT 'other',
    source TEXT NOT NULL DEFAULT 'manual',
    confidence TEXT NOT NULL DEFAULT 'high',
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_release_series_name ON release_series(series_name);

CREATE TABLE IF NOT EXISTS release_preview_meta (
    release_id INTEGER PRIMARY KEY,
    status TEXT NOT NULL,
    provider TEXT NOT NULL DEFAULT 'itunes',
    itunes_collection_id INTEGER,
    itunes_collection_name TEXT,
    storefront TEXT,
    matched_tracks INTEGER NOT NULL DEFAULT 0,
    total_tracks INTEGER NOT NULL DEFAULT 0,
    manual INTEGER NOT NULL DEFAULT 0,
    external_listen_url TEXT,
    external_listen_label TEXT,
    checked_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS track_previews (
    release_id INTEGER NOT NULL,
    track_index INTEGER NOT NULL,
    position TEXT NOT NULL DEFAULT '',
    track_title TEXT NOT NULL,
    preview_url TEXT NOT NULL,
    itunes_track_id INTEGER,
    matched_title TEXT,
    matched_artist TEXT,
    match_score REAL NOT NULL DEFAULT 0.0,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (release_id, track_index)
);
CREATE INDEX IF NOT EXISTS idx_track_previews_release ON track_previews(release_id);

-- Plex lives outside the settings table so the account token never reaches JSON backups.
CREATE TABLE IF NOT EXISTS plex_connection (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    client_identifier TEXT NOT NULL,
    account_token TEXT,
    server_id TEXT,
    server_name TEXT,
    public_links INTEGER NOT NULL DEFAULT 0,
    matched_at TEXT
);

CREATE TABLE IF NOT EXISTS release_plex_links (
    release_id INTEGER PRIMARY KEY,
    rating_key TEXT NOT NULL,
    plex_title TEXT NOT NULL DEFAULT '',
    plex_artist TEXT NOT NULL DEFAULT '',
    score REAL NOT NULL DEFAULT 0.0,
    matched_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS release_plex_tracks (
    release_id INTEGER NOT NULL,
    track_index INTEGER NOT NULL,
    part_key TEXT NOT NULL,
    PRIMARY KEY (release_id, track_index)
);

CREATE TABLE IF NOT EXISTS year_in_vinyl_narratives (
    year INTEGER NOT NULL,
    date_mode TEXT NOT NULL,
    fingerprint TEXT NOT NULL,
    headline TEXT NOT NULL,
    summary TEXT NOT NULL,
    highlights_json TEXT NOT NULL,
    model TEXT,
    created_at TEXT NOT NULL,
    PRIMARY KEY (year, date_mode)
);
"""

_TRIAGE_CONFIDENCE_RANK = {"low": 1, "medium": 2, "high": 3}

_CURRENCY_SYMBOLS = {
    "USD": "$",
    "CNY": "¥",
    "JPY": "¥",
    "EUR": "€",
    "GBP": "£",
}

_DUPLICATE_STOP_WORDS = frozenset(
    {
        "a",
        "an",
        "and",
        "the",
        "of",
        "to",
        "for",
        "in",
        "on",
        "vinyl",
        "lp",
        "1lp",
        "2lp",
        "3lp",
        "2xlp",
        "3xlp",
        "ost",
        "soundtrack",
        "original",
        "edition",
        "limited",
        "preorder",
        "pre",
        "order",
        "color",
        "colored",
        "splatter",
        "translucent",
        "disc",
        "set",
        "boxset",
        "box",
        "deluxe",
        "exclusive",
    }
)


def format_currency_amount(amount: float, currency: str) -> str:
    code = currency.upper()
    sym = _CURRENCY_SYMBOLS.get(code)
    if sym:
        return f"{sym}{amount:.2f}"
    return f"{amount:.2f} {code}"


def build_order_notes(
    *,
    order_number: str | None,
    amount: float | None,
    currency: str | None,
) -> str | None:
    clean_order = str(order_number or "").strip()
    cur = str(currency or "USD").strip().upper()
    non_usd_str = (
        format_currency_amount(float(amount), cur)
        if cur != "USD" and amount is not None
        else ""
    )
    if clean_order and non_usd_str:
        return f"Order #{clean_order} ({non_usd_str})"
    if clean_order:
        return f"Order #{clean_order}"
    if non_usd_str:
        return non_usd_str
    return None


def _clean_currency_code(value: Any) -> str | None:
    if value is None:
        return None
    text = str(value).strip().upper()
    if not text:
        return None
    if len(text) != 3 or not text.isalpha():
        raise ValueError("currency must be a 3-letter ISO code")
    return text


def _clean_non_neg_money(value: Any, field_name: str) -> float | None:
    if value is None:
        return None
    if isinstance(value, str) and not value.strip():
        return None
    num = float(value)
    if num < 0:
        raise ValueError(f"{field_name} cannot be negative")
    return round(num, 2)


def _clean_order_type(raw: Any, default: str = "order") -> str:
    if raw is None:
        return default
    text = str(raw).strip().lower()
    if not text:
        return default
    if text not in ("order", "preorder"):
        raise ValueError(f"Invalid order_type: {raw!r} (expected 'order' or 'preorder')")
    return text


def _clean_optional_str(value: Any, max_len: int) -> str | None:
    if value is None:
        return None
    text = str(value).strip()
    return text[:max_len] if text else None


def _normalize_order_number(text: str | None) -> str:
    if not text:
        return ""
    return re.sub(r"[^a-z0-9]+", "", str(text).lower())


def _split_cents(total_amount: float, count: int) -> list[float]:
    if count <= 0:
        return []
    total_cents = int(round(float(total_amount) * 100))
    base, rem = divmod(total_cents, count)
    return [round((base + (1 if i < rem else 0)) / 100.0, 2) for i in range(count)]


def _compute_fx_price_usd(
    *,
    currency: str | None,
    order_total: float | None,
    item_price: float | None,
    shipping_cost: float | None,
    tax_amount: float | None,
    fx_rates: dict[str, Any] | None,
) -> float | None:
    raw_amount: float | None
    if order_total is not None:
        raw_amount = float(order_total)
    elif any(v is not None for v in (item_price, shipping_cost, tax_amount)):
        raw_amount = (
            float(item_price or 0.0)
            + float(shipping_cost or 0.0)
            + float(tax_amount or 0.0)
        )
    else:
        return None
    cur = str(currency or "USD").strip().upper() or "USD"
    rates = fx_rates or {}
    rate = float(rates.get(cur, 1.0 if cur == "USD" else 0.0))
    if rate <= 0:
        return None
    return round(raw_amount * rate, 2)


def _meaningful_title_tokens(norm_title: str) -> set[str]:
    return {
        tok
        for tok in norm_title.split()
        if len(tok) >= 2 and tok not in _DUPLICATE_STOP_WORDS
    }


def _find_duplicate_preorder(
    title: str,
    order_number: str | None,
    active_preorders: list[dict[str, Any]],
) -> tuple[int | None, str | None]:
    norm_order = _normalize_order_number(order_number)
    if len(norm_order) >= 4:
        for po in active_preorders:
            po_order = _normalize_order_number(po.get("order_number"))
            if len(po_order) >= 4 and po_order == norm_order:
                return int(po["id"]), str(po["title"])

    norm_draft = _normalize_match_title(title or "")
    if not norm_draft:
        return None, None
    padded_draft = f" {norm_draft} "
    draft_tokens = _meaningful_title_tokens(norm_draft)

    for po in active_preorders:
        po_title = str(po.get("title") or "")
        norm_po = _normalize_match_title(po_title)
        if not norm_po:
            continue
        if norm_draft == norm_po:
            return int(po["id"]), po_title
        if len(norm_po) >= 6 and f" {norm_po} " in padded_draft:
            return int(po["id"]), po_title
        if len(norm_draft) >= 6 and f" {norm_draft} " in f" {norm_po} ":
            return int(po["id"]), po_title
        po_tokens = _meaningful_title_tokens(norm_po)
        if len(draft_tokens) >= 2 and len(po_tokens) >= 2:
            overlap = len(draft_tokens & po_tokens)
            smaller = min(len(draft_tokens), len(po_tokens))
            if overlap >= 2 and (overlap / smaller) >= 0.6:
                return int(po["id"]), po_title
    return None, None


_RECEIPT_UPDATE_FIELDS = frozenset(
    {
        "purchase_date",
        "order_number",
        "retailer_detected",
        "currency",
        "item_price",
        "shipping_cost",
        "tax_amount",
        "order_total",
        "evidence",
    }
)


def _clean_receipt_updates(
    updates: dict[str, Any], *, require_date: bool = False
) -> dict[str, Any]:
    cleaned: dict[str, Any] = {}
    for key, value in updates.items():
        if key not in _RECEIPT_UPDATE_FIELDS:
            continue
        if key == "purchase_date":
            text = str(value or "").strip()
            if not text:
                if require_date:
                    raise ValueError("purchase_date cannot be empty")
                cleaned[key] = None
            else:
                cleaned[key] = text[:32]
        elif key == "order_number":
            text = str(value or "").strip()
            cleaned[key] = text[:120] if text else None
        elif key == "retailer_detected":
            text = str(value or "").strip()
            cleaned[key] = text[:120] if text else None
        elif key == "currency":
            text = str(value or "").strip().upper()
            cleaned[key] = text[:8] if text else None
        elif key == "evidence":
            cleaned[key] = str(value or "").strip()[:240]
        else:
            if value is None:
                cleaned[key] = None
            else:
                num = float(value)
                if num < 0:
                    raise ValueError(f"{key} cannot be negative")
                cleaned[key] = round(num, 2)
    return cleaned


def _normalize_match_title(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", " ", text.lower()).strip()


def _label_matches_known_title(norm_label: str, known_titles: set[str]) -> bool:
    if not norm_label:
        return False
    if norm_label in known_titles:
        return True
    padded_label = f" {norm_label} "
    return any(len(kt) >= 6 and f" {kt} " in padded_label for kt in known_titles)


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


def resolve_archive_title(store: VinylStore, env_default: str = "Vinyl Archive") -> str:
    raw = str(store.get_settings().get("archive_title") or "").strip()
    if raw:
        return raw
    fallback = (env_default or "").strip()
    return fallback or "Vinyl Archive"


class VinylStore:
    def __init__(self, db_path: Path | str) -> None:
        self.db_path = Path(db_path)
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._local = threading.local()
        self.init_db()

    @contextmanager
    def connect(self) -> Iterator[sqlite3.Connection]:
        """The calling thread's connection, committed when the outermost block exits.

        Opening a connection costs far more than the small queries most store calls make, and
        one page can make dozens of them, so each thread keeps its connection open. A block
        opened inside another on the same thread shares the outer block's transaction.
        """
        local = self._local
        conn: sqlite3.Connection | None = getattr(local, "conn", None)
        if conn is None:
            conn = sqlite3.connect(str(self.db_path), timeout=30.0)
            conn.row_factory = sqlite3.Row
            conn.execute("PRAGMA journal_mode=WAL;")
            conn.execute("PRAGMA foreign_keys=ON;")
            conn.execute("PRAGMA busy_timeout=5000;")
            local.conn = conn
            local.depth = 0
        if local.depth:
            local.depth += 1
            try:
                yield conn
            finally:
                local.depth -= 1
            return
        local.depth = 1
        try:
            yield conn
            conn.commit()
        except BaseException:
            conn.rollback()
            raise
        finally:
            local.depth = 0

    def init_db(self) -> None:
        with self.connect() as conn:
            conn.executescript(SCHEMA_SQL)
            gatefold_cols = {
                r["name"] for r in conn.execute("PRAGMA table_info(gatefold_interiors)")
            }
            if "right_image_url" not in gatefold_cols:
                conn.execute("ALTER TABLE gatefold_interiors ADD COLUMN right_image_url TEXT")
            if "center_image_url" not in gatefold_cols:
                conn.execute("ALTER TABLE gatefold_interiors ADD COLUMN center_image_url TEXT")
            if "panel_count" not in gatefold_cols:
                conn.execute(
                    "ALTER TABLE gatefold_interiors "
                    "ADD COLUMN panel_count INTEGER NOT NULL DEFAULT 2"
                )
            # Idempotent migration for pre-existing purchases tables
            p_cols = {
                str(r["name"]) for r in conn.execute("PRAGMA table_info(purchases)").fetchall()
            }
            if "no_receipt" not in p_cols:
                conn.execute(
                    "ALTER TABLE purchases ADD COLUMN no_receipt INTEGER NOT NULL DEFAULT 0"
                )
            # Idempotent migration for pre-existing wantlist tables
            wl_cols = {
                str(r["name"]) for r in conn.execute("PRAGMA table_info(wantlist)").fetchall()
            }
            for col_name, col_def in (
                ("price_updated_at", "TEXT"),
                ("prev_lowest_price", "REAL"),
                ("all_time_low", "REAL"),
                ("all_time_high", "REAL"),
                ("blocked_from_sale", "INTEGER NOT NULL DEFAULT 0"),
            ):
                if col_name not in wl_cols:
                    conn.execute(f"ALTER TABLE wantlist ADD COLUMN {col_name} {col_def}")
            # Idempotent migration for pre-existing wantlist_alerts tables
            wa_cols = {
                str(r["name"])
                for r in conn.execute("PRAGMA table_info(wantlist_alerts)").fetchall()
            }
            for col_name, col_def in (
                ("notify_status", "TEXT"),
                ("notified_at", "TEXT"),
                ("notify_error", "TEXT"),
                ("notify_results", "TEXT"),
            ):
                if col_name not in wa_cols:
                    conn.execute(f"ALTER TABLE wantlist_alerts ADD COLUMN {col_name} {col_def}")
            # Idempotent migrations for pre-existing triage queue tables
            tq_cols = {
                str(r["name"])
                for r in conn.execute("PRAGMA table_info(triage_queue_items)").fetchall()
            }
            for col_name, col_def in (
                ("receipt_id", "INTEGER"),
                ("content_type", "TEXT"),
                ("scope", "TEXT NOT NULL DEFAULT 'missing_dates'"),
            ):
                if col_name not in tq_cols:
                    conn.execute(f"ALTER TABLE triage_queue_items ADD COLUMN {col_name} {col_def}")
            tm_cols = {
                str(r["name"]) for r in conn.execute("PRAGMA table_info(triage_matches)").fetchall()
            }
            for col_name, col_def in (
                ("receipt_id", "INTEGER"),
                ("order_number", "TEXT"),
                ("retailer_detected", "TEXT"),
                ("currency", "TEXT"),
                ("item_price", "REAL"),
                ("shipping_cost", "REAL"),
                ("tax_amount", "REAL"),
                ("order_total", "REAL"),
                ("raw_details_json", "TEXT"),
            ):
                if col_name not in tm_cols:
                    conn.execute(f"ALTER TABLE triage_matches ADD COLUMN {col_name} {col_def}")
            # Idempotent migrations for pre-existing preorders tables
            po_cols = {
                str(r["name"]) for r in conn.execute("PRAGMA table_info(preorders)").fetchall()
            }
            for col_name, col_def in (
                ("receipt_id", "INTEGER"),
                ("order_number", "TEXT"),
                ("expected_ship_date", "TEXT"),
                ("currency", "TEXT"),
                ("item_price", "REAL"),
                ("shipping_cost", "REAL"),
                ("tax_amount", "REAL"),
                ("order_total", "REAL"),
                ("order_type", "TEXT NOT NULL DEFAULT 'preorder'"),
                ("linked_release_meta_json", "TEXT"),
            ):
                if col_name not in po_cols:
                    conn.execute(f"ALTER TABLE preorders ADD COLUMN {col_name} {col_def}")
            # Idempotent migration for pre-existing triage_preorder_drafts tables
            tpd_cols = {
                str(r["name"])
                for r in conn.execute("PRAGMA table_info(triage_preorder_drafts)").fetchall()
            }
            if "order_type" not in tpd_cols:
                conn.execute(
                    "ALTER TABLE triage_preorder_drafts "
                    "ADD COLUMN order_type TEXT NOT NULL DEFAULT 'order'"
                )
            # Idempotent migrations for pre-existing triage_unmatched tables
            tu_cols = {
                str(r["name"])
                for r in conn.execute("PRAGMA table_info(triage_unmatched)").fetchall()
            }
            for col_name, col_def in (
                ("receipt_id", "INTEGER"),
                ("retailer_detected", "TEXT"),
                ("order_number", "TEXT"),
                ("expected_ship_date", "TEXT"),
                ("currency", "TEXT"),
                ("item_price", "REAL"),
                ("shipping_cost", "REAL"),
                ("tax_amount", "REAL"),
                ("order_total", "REAL"),
            ):
                if col_name not in tu_cols:
                    conn.execute(f"ALTER TABLE triage_unmatched ADD COLUMN {col_name} {col_def}")
            # Idempotent migration for pre-existing release_preview_meta tables
            rpm_cols = {
                str(r["name"])
                for r in conn.execute("PRAGMA table_info(release_preview_meta)").fetchall()
            }
            for col_name, col_def in (
                ("manual", "INTEGER NOT NULL DEFAULT 0"),
                ("external_listen_url", "TEXT"),
                ("external_listen_label", "TEXT"),
            ):
                if col_name not in rpm_cols:
                    conn.execute(
                        f"ALTER TABLE release_preview_meta ADD COLUMN {col_name} {col_def}"
                    )
            # Idempotent migration for pre-existing track_previews tables
            tp_cols = {
                str(r["name"])
                for r in conn.execute("PRAGMA table_info(track_previews)").fetchall()
            }
            if "matched_artist" not in tp_cols:
                conn.execute("ALTER TABLE track_previews ADD COLUMN matched_artist TEXT")
            # Idempotent migration for musicbrainz_artists tables from before artist websites
            mb_cols = {
                str(r["name"])
                for r in conn.execute("PRAGMA table_info(musicbrainz_artists)").fetchall()
            }
            for col_name in ("website", "website_checked_at"):
                if col_name not in mb_cols:
                    conn.execute(f"ALTER TABLE musicbrainz_artists ADD COLUMN {col_name} TEXT")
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
                if key == "archive_title":
                    value = " ".join(str(value or "").split())[:80]
                elif key == "fx_rates" and isinstance(value, dict):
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
            row = conn.execute(
                "SELECT release_id FROM releases WHERE instance_id = ?",
                (instance_id,),
            ).fetchone()
            conn.execute("DELETE FROM releases WHERE instance_id = ?", (instance_id,))
            if row is not None:
                rid = int(row["release_id"])
                still_exists = conn.execute(
                    "SELECT 1 FROM releases WHERE release_id = ? LIMIT 1",
                    (rid,),
                ).fetchone()
                if still_exists is None:
                    conn.execute(
                        "DELETE FROM media_triage_dismissals WHERE release_id = ?",
                        (rid,),
                    )

    # ── Purchases ────────────────────────────────────────────────────────────
    @staticmethod
    def _row_to_purchase(row: sqlite3.Row) -> dict[str, Any]:
        data = dict(row)
        data["no_receipt"] = bool(data.get("no_receipt"))
        return data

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
        no_receipt: bool | None = None,
    ) -> dict[str, Any]:
        now = utc_now_iso()
        with self.connect() as conn:
            existing = conn.execute(
                "SELECT created_at, no_receipt FROM purchases WHERE release_id = ?", (release_id,)
            ).fetchone()
            created_at = existing["created_at"] if existing else now
            effective_no_receipt = (
                int(bool(no_receipt))
                if no_receipt is not None
                else (int(existing["no_receipt"]) if existing else 0)
            )
            conn.execute(
                """
                INSERT INTO purchases (
                    release_id, price_usd, retailer, purchase_date, currency,
                    original_amount, notes, no_receipt, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(release_id) DO UPDATE SET
                    price_usd = excluded.price_usd,
                    retailer = excluded.retailer,
                    purchase_date = excluded.purchase_date,
                    currency = excluded.currency,
                    original_amount = excluded.original_amount,
                    notes = excluded.notes,
                    no_receipt = excluded.no_receipt,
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
                    effective_no_receipt,
                    created_at,
                    now,
                ),
            )
            if (purchase_date or "").strip():
                pending = conn.execute(
                    "SELECT * FROM triage_matches WHERE release_id = ?", (release_id,)
                ).fetchone()
                if pending and pending["receipt_id"] is not None:
                    conn.execute(
                        """
                        INSERT INTO release_receipts (
                            release_id, receipt_id, purchase_date, order_number,
                            retailer_detected, currency, item_price, shipping_cost,
                            tax_amount, order_total, confidence, evidence,
                            raw_details_json, created_at, updated_at
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        ON CONFLICT(release_id, receipt_id) DO UPDATE SET
                            purchase_date = excluded.purchase_date,
                            order_number = excluded.order_number,
                            retailer_detected = excluded.retailer_detected,
                            currency = excluded.currency,
                            item_price = excluded.item_price,
                            shipping_cost = excluded.shipping_cost,
                            tax_amount = excluded.tax_amount,
                            order_total = excluded.order_total,
                            confidence = excluded.confidence,
                            evidence = excluded.evidence,
                            raw_details_json = excluded.raw_details_json,
                            updated_at = excluded.updated_at
                        """,
                        (
                            release_id,
                            int(pending["receipt_id"]),
                            (purchase_date or "").strip(),
                            pending["order_number"],
                            pending["retailer_detected"],
                            pending["currency"],
                            pending["item_price"],
                            pending["shipping_cost"],
                            pending["tax_amount"],
                            pending["order_total"],
                            pending["confidence"] or "medium",
                            pending["evidence"] or "",
                            pending["raw_details_json"],
                            now,
                            now,
                        ),
                    )
                    conn.execute(
                        "UPDATE purchases SET no_receipt = 0 WHERE release_id = ?",
                        (release_id,),
                    )
                conn.execute("DELETE FROM triage_matches WHERE release_id = ?", (release_id,))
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

    def get_last_known_prices(
        self, floor: float = 2.0, *, release_id: int | None = None
    ) -> dict[int, float]:
        only_release = "" if release_id is None else "AND release_id = ?"
        with self.connect() as conn:
            rows = conn.execute(
                f"""
                SELECT release_id, lowest_price
                FROM price_snapshots
                WHERE lowest_price IS NOT NULL AND lowest_price > ? {only_release}
                ORDER BY snapshot_date ASC
                """,
                (floor,) if release_id is None else (floor, release_id),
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
            keep_ids = {int(item["want_id"]) for item in items}
            existing_ids = {
                int(r[0]) for r in conn.execute("SELECT want_id FROM wantlist").fetchall()
            }
            removed = existing_ids - keep_ids
            if removed:
                conn.executemany(
                    "DELETE FROM wantlist WHERE want_id = ?",
                    [(wid,) for wid in removed],
                )
            for item in items:
                conn.execute(
                    """
                    INSERT INTO wantlist (
                        want_id, release_id, date_added, title, artists_json, year,
                        genres_json, styles_json, labels_json, formats_json,
                        cover_image, thumb, master_id, resource_url,
                        lowest_price, num_for_sale, synced_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(want_id) DO UPDATE SET
                        release_id = excluded.release_id,
                        date_added = excluded.date_added,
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
                        resource_url = excluded.resource_url,
                        synced_at = excluded.synced_at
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

    @staticmethod
    def _row_to_wantlist_item(r: sqlite3.Row) -> dict[str, Any]:
        return {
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
            "price_updated_at": r["price_updated_at"],
            "prev_lowest_price": r["prev_lowest_price"],
            "all_time_low": r["all_time_low"],
            "all_time_high": r["all_time_high"],
            "blocked_from_sale": bool(r["blocked_from_sale"]),
            "synced_at": r["synced_at"],
            "priority": r["watch_priority"] or "normal",
            "target_price_usd": r["watch_target_price_usd"],
            "alert_on_back_in_stock": (
                True
                if r["watch_alert_on_back_in_stock"] is None
                else bool(r["watch_alert_on_back_in_stock"])
            ),
            "alert_on_drop_pct": r["watch_alert_on_drop_pct"],
            "notes": r["watch_notes"],
            "last_alerted_price": r["watch_last_alerted_price"],
            "last_alerted_at": r["watch_last_alerted_at"],
        }

    _WANTLIST_SELECT = """
        SELECT
            w.*,
            ww.priority AS watch_priority,
            ww.target_price_usd AS watch_target_price_usd,
            ww.alert_on_back_in_stock AS watch_alert_on_back_in_stock,
            ww.alert_on_drop_pct AS watch_alert_on_drop_pct,
            ww.notes AS watch_notes,
            ww.last_alerted_price AS watch_last_alerted_price,
            ww.last_alerted_at AS watch_last_alerted_at
        FROM wantlist w
        LEFT JOIN wantlist_watch ww ON w.release_id = ww.release_id
    """

    def list_wantlist(self) -> list[dict[str, Any]]:
        with self.connect() as conn:
            rows = conn.execute(
                f"{self._WANTLIST_SELECT} ORDER BY w.date_added DESC, w.title ASC"
            ).fetchall()
        return [self._row_to_wantlist_item(r) for r in rows]

    def get_wantlist_item(self, release_id: int) -> dict[str, Any] | None:
        with self.connect() as conn:
            row = conn.execute(
                f"{self._WANTLIST_SELECT} WHERE w.release_id = ? LIMIT 1",
                (release_id,),
            ).fetchone()
        return self._row_to_wantlist_item(row) if row else None

    def upsert_wantlist_watch(
        self,
        release_id: int,
        updates: dict[str, Any],
    ) -> dict[str, Any]:
        now = utc_now_iso()
        with self.connect() as conn:
            existing = conn.execute(
                "SELECT * FROM wantlist_watch WHERE release_id = ?", (release_id,)
            ).fetchone()
            cur = (
                dict(existing)
                if existing
                else {
                    "priority": "normal",
                    "target_price_usd": None,
                    "alert_on_back_in_stock": 1,
                    "alert_on_drop_pct": None,
                    "notes": None,
                    "last_alerted_price": None,
                    "last_alerted_at": None,
                }
            )
            if "priority" in updates and updates["priority"] is not None:
                prio = str(updates["priority"]).lower()
                if prio not in ("high", "normal", "paused"):
                    raise ValueError(f"Invalid priority: {prio}")
                cur["priority"] = prio
            if "target_price_usd" in updates:
                val = updates["target_price_usd"]
                cur["target_price_usd"] = round(float(val), 2) if val is not None else None
            if (
                "alert_on_back_in_stock" in updates
                and updates["alert_on_back_in_stock"] is not None
            ):
                cur["alert_on_back_in_stock"] = 1 if updates["alert_on_back_in_stock"] else 0
            if "alert_on_drop_pct" in updates:
                val = updates["alert_on_drop_pct"]
                cur["alert_on_drop_pct"] = float(val) if val is not None else None
            if "notes" in updates:
                val = updates["notes"]
                cur["notes"] = str(val).strip() if val is not None and str(val).strip() else None

            conn.execute(
                """
                INSERT INTO wantlist_watch (
                    release_id, priority, target_price_usd, alert_on_back_in_stock,
                    alert_on_drop_pct, notes, last_alerted_price, last_alerted_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(release_id) DO UPDATE SET
                    priority = excluded.priority,
                    target_price_usd = excluded.target_price_usd,
                    alert_on_back_in_stock = excluded.alert_on_back_in_stock,
                    alert_on_drop_pct = excluded.alert_on_drop_pct,
                    notes = excluded.notes,
                    updated_at = excluded.updated_at
                """,
                (
                    release_id,
                    cur["priority"],
                    cur["target_price_usd"],
                    cur["alert_on_back_in_stock"],
                    cur["alert_on_drop_pct"],
                    cur["notes"],
                    cur["last_alerted_price"],
                    cur["last_alerted_at"],
                    now,
                ),
            )
            row = conn.execute(
                "SELECT * FROM wantlist_watch WHERE release_id = ?", (release_id,)
            ).fetchone()
        return dict(row)

    def list_wantlist_watches(self) -> list[dict[str, Any]]:
        with self.connect() as conn:
            rows = conn.execute("SELECT * FROM wantlist_watch ORDER BY release_id ASC").fetchall()
        return [dict(r) for r in rows]

    def update_wantlist_last_alerted(
        self,
        release_id: int,
        price: float | None,
        alerted_at: str,
    ) -> None:
        with self.connect() as conn:
            conn.execute(
                """
                INSERT INTO wantlist_watch (
                    release_id, priority, target_price_usd, alert_on_back_in_stock,
                    alert_on_drop_pct, notes, last_alerted_price, last_alerted_at, updated_at
                ) VALUES (?, 'normal', NULL, 1, NULL, NULL, ?, ?, ?)
                ON CONFLICT(release_id) DO UPDATE SET
                    last_alerted_price = excluded.last_alerted_price,
                    last_alerted_at = excluded.last_alerted_at,
                    updated_at = excluded.updated_at
                """,
                (release_id, price, alerted_at, alerted_at),
            )

    def record_wantlist_price_check(
        self,
        release_id: int,
        *,
        lowest_price: float | None,
        num_for_sale: int | None,
        blocked_from_sale: bool,
        checked_at: str,
        floor: float = 2.0,
    ) -> dict[str, Any]:
        with self.connect() as conn:
            row = conn.execute(
                "SELECT lowest_price, num_for_sale, prev_lowest_price, "
                "all_time_low, all_time_high, price_updated_at "
                "FROM wantlist WHERE release_id = ? LIMIT 1",
                (release_id,),
            ).fetchone()
            if not row:
                return {
                    "old_price": None,
                    "new_price": lowest_price,
                    "old_num_for_sale": None,
                    "new_num_for_sale": num_for_sale,
                    "prev_all_time_low": None,
                    "new_all_time_low": None,
                    "was_unpriced": True,
                    "changed": False,
                }

            old_price = row["lowest_price"]
            old_num = row["num_for_sale"]
            prev_lowest = row["prev_lowest_price"]
            old_atl = row["all_time_low"]
            old_ath = row["all_time_high"]
            was_unpriced = row["price_updated_at"] is None

            new_prev = prev_lowest
            if lowest_price != old_price and old_price is not None:
                new_prev = old_price

            new_atl = old_atl
            new_ath = old_ath
            if lowest_price is not None and lowest_price > floor:
                if new_atl is None or lowest_price < new_atl:
                    new_atl = lowest_price
                if new_ath is None or lowest_price > new_ath:
                    new_ath = lowest_price

            conn.execute(
                """
                UPDATE wantlist
                SET lowest_price = ?,
                    num_for_sale = ?,
                    prev_lowest_price = ?,
                    all_time_low = ?,
                    all_time_high = ?,
                    blocked_from_sale = ?,
                    price_updated_at = ?
                WHERE release_id = ?
                """,
                (
                    lowest_price,
                    num_for_sale,
                    new_prev,
                    new_atl,
                    new_ath,
                    1 if blocked_from_sale else 0,
                    checked_at,
                    release_id,
                ),
            )

            event_count = conn.execute(
                "SELECT COUNT(*) FROM wantlist_price_events WHERE release_id = ?",
                (release_id,),
            ).fetchone()[0]
            changed = (lowest_price != old_price) or (num_for_sale != old_num)
            if event_count == 0 or changed:
                conn.execute(
                    """
                    INSERT INTO wantlist_price_events (
                        observed_at, release_id, lowest_price, num_for_sale
                    ) VALUES (?, ?, ?, ?)
                    """,
                    (checked_at, release_id, lowest_price, num_for_sale),
                )

            return {
                "old_price": old_price,
                "new_price": lowest_price,
                "old_num_for_sale": old_num,
                "new_num_for_sale": num_for_sale,
                "prev_all_time_low": old_atl,
                "new_all_time_low": new_atl,
                "was_unpriced": was_unpriced,
                "changed": changed,
            }

    def list_wantlist_price_events(
        self,
        release_id: int,
        limit: int = 500,
    ) -> list[dict[str, Any]]:
        with self.connect() as conn:
            rows = conn.execute(
                """
                SELECT * FROM (
                    SELECT * FROM wantlist_price_events
                    WHERE release_id = ?
                    ORDER BY observed_at DESC, id DESC
                    LIMIT ?
                ) ORDER BY observed_at ASC, id ASC
                """,
                (release_id, limit),
            ).fetchall()
        return [dict(r) for r in rows]

    def create_wantlist_alert(
        self,
        *,
        release_id: int,
        title: str,
        alert_type: str,
        old_price: float | None,
        new_price: float | None,
        target_price: float | None,
        num_for_sale: int | None,
        created_at: str | None = None,
    ) -> dict[str, Any]:
        ts = created_at or utc_now_iso()
        with self.connect() as conn:
            cur = conn.execute(
                """
                INSERT INTO wantlist_alerts (
                    release_id, title, alert_type, old_price, new_price,
                    target_price, num_for_sale, acknowledged, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)
                """,
                (
                    release_id,
                    title,
                    alert_type,
                    old_price,
                    new_price,
                    target_price,
                    num_for_sale,
                    ts,
                ),
            )
            row = conn.execute(
                "SELECT * FROM wantlist_alerts WHERE id = ?", (cur.lastrowid,)
            ).fetchone()
        return dict(row)

    def list_wantlist_alerts(
        self,
        *,
        unacknowledged_only: bool = False,
        release_id: int | None = None,
        limit: int = 100,
    ) -> list[dict[str, Any]]:
        clauses: list[str] = []
        params: list[Any] = []
        if unacknowledged_only:
            clauses.append("acknowledged = 0")
        if release_id is not None:
            clauses.append("release_id = ?")
            params.append(release_id)
        where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        params.append(limit)
        with self.connect() as conn:
            rows = conn.execute(
                f"SELECT * FROM wantlist_alerts {where} ORDER BY created_at DESC, id DESC LIMIT ?",
                params,
            ).fetchall()
        result = []
        for r in rows:
            item = dict(r)
            item["acknowledged"] = bool(item["acknowledged"])
            result.append(item)
        return result

    def get_wantlist_alert(self, alert_id: int) -> dict[str, Any] | None:
        with self.connect() as conn:
            row = conn.execute(
                "SELECT * FROM wantlist_alerts WHERE id = ?", (alert_id,)
            ).fetchone()
        if not row:
            return None
        item = dict(row)
        item["acknowledged"] = bool(item["acknowledged"])
        return item

    def acknowledge_wantlist_alert(self, alert_id: int) -> bool:
        with self.connect() as conn:
            cur = conn.execute(
                "UPDATE wantlist_alerts SET acknowledged = 1 WHERE id = ?", (alert_id,)
            )
        return cur.rowcount > 0

    def acknowledge_all_wantlist_alerts(self) -> int:
        with self.connect() as conn:
            cur = conn.execute("UPDATE wantlist_alerts SET acknowledged = 1 WHERE acknowledged = 0")
        return int(cur.rowcount)

    def count_unacknowledged_wantlist_alerts(self) -> int:
        with self.connect() as conn:
            return int(
                conn.execute(
                    "SELECT COUNT(*) FROM wantlist_alerts WHERE acknowledged = 0"
                ).fetchone()[0]
            )

    def update_wantlist_alert_delivery(
        self,
        alert_id: int,
        *,
        status: str,
        notified_at: str | None = None,
        error: str | None = None,
        results: dict[str, Any] | None = None,
    ) -> None:
        with self.connect() as conn:
            if results is not None:
                conn.execute(
                    """
                    UPDATE wantlist_alerts
                    SET notify_status = ?, notified_at = ?, notify_error = ?, notify_results = ?
                    WHERE id = ?
                    """,
                    (status, notified_at, error, json.dumps(results), int(alert_id)),
                )
            else:
                conn.execute(
                    """
                    UPDATE wantlist_alerts
                    SET notify_status = ?, notified_at = ?, notify_error = ?
                    WHERE id = ?
                    """,
                    (status, notified_at, error, int(alert_id)),
                )

    def get_last_wantlist_alert_delivery(
        self,
        provider: str | None = None,
    ) -> dict[str, Any] | None:
        if provider is None:
            with self.connect() as conn:
                row = conn.execute(
                    """
                    SELECT * FROM wantlist_alerts
                    WHERE notify_status IS NOT NULL
                    ORDER BY COALESCE(notified_at, created_at) DESC, id DESC
                    LIMIT 1
                    """
                ).fetchone()
            if not row:
                return None
            item = dict(row)
            item["acknowledged"] = bool(item["acknowledged"])
            return item

        if provider not in ("telegram", "discord"):
            return None

        with self.connect() as conn:
            rows = conn.execute(
                """
                SELECT * FROM wantlist_alerts
                WHERE notify_status IS NOT NULL
                ORDER BY COALESCE(notified_at, created_at) DESC, id DESC
                LIMIT 100
                """
            ).fetchall()

        for row in rows:
            raw_results = row["notify_results"]
            if raw_results is None:
                if provider == "telegram":
                    item = dict(row)
                    item["acknowledged"] = bool(item["acknowledged"])
                    return item
                continue
            parsed = _loads(str(raw_results), None)
            if not isinstance(parsed, dict):
                continue
            entry = parsed.get(provider)
            if isinstance(entry, dict):
                return {
                    "notify_status": entry.get("status"),
                    "notified_at": entry.get("notified_at") or row["created_at"],
                    "notify_error": entry.get("error"),
                }
        return None

    def delete_wantlist_item(self, release_id: int) -> bool:
        with self.connect() as conn:
            cur = conn.execute("DELETE FROM wantlist WHERE release_id = ?", (release_id,))
        return cur.rowcount > 0

    # ── Preorders ────────────────────────────────────────────────────────────
    @staticmethod
    def _row_to_preorder(row: sqlite3.Row) -> dict[str, Any]:
        data = dict(row)
        raw_rid = data.get("receipt_id")
        receipt_id = int(raw_rid) if raw_rid is not None else None
        data["receipt_id"] = receipt_id
        data["receipt_filename"] = data.get("receipt_filename")
        data["receipt_url"] = (
            f"/api/receipts/{receipt_id}/file" if receipt_id is not None else None
        )
        data["order_type"] = _clean_order_type(data.get("order_type"), default="preorder")
        raw_meta = data.get("linked_release_meta_json")
        if isinstance(raw_meta, str) and raw_meta.strip():
            try:
                parsed_meta = json.loads(raw_meta)
                data["linked_release_meta"] = parsed_meta if isinstance(parsed_meta, dict) else None
            except (TypeError, ValueError, json.JSONDecodeError):
                data["linked_release_meta"] = None
        else:
            data["linked_release_meta"] = None
        return data

    def list_preorders(self) -> list[dict[str, Any]]:
        with self.connect() as conn:
            rows = conn.execute(
                """
                SELECT p.*, pr.filename AS receipt_filename
                FROM preorders p
                LEFT JOIN purchase_receipts pr ON pr.id = p.receipt_id
                ORDER BY CASE p.status WHEN 'pending' THEN 0 WHEN 'shipped' THEN 1 ELSE 2 END,
                         p.order_date DESC, p.id DESC
                """
            ).fetchall()
        return [self._row_to_preorder(r) for r in rows]

    def get_preorder(self, preorder_id: int) -> dict[str, Any] | None:
        with self.connect() as conn:
            row = conn.execute(
                """
                SELECT p.*, pr.filename AS receipt_filename
                FROM preorders p
                LEFT JOIN purchase_receipts pr ON pr.id = p.receipt_id
                WHERE p.id = ?
                """,
                (preorder_id,),
            ).fetchone()
        return self._row_to_preorder(row) if row else None

    def create_preorder(
        self,
        *,
        title: str,
        price_usd: float,
        retailer: str,
        order_date: str | None = None,
        expected_ship_date: str | None = None,
        order_number: str | None = None,
        currency: str | None = None,
        item_price: float | None = None,
        shipping_cost: float | None = None,
        tax_amount: float | None = None,
        order_total: float | None = None,
        receipt_id: int | None = None,
        order_type: str = "order",
        status: str = "pending",
        notes: str | None = None,
        linked_release_id: int | None = None,
        linked_release_meta: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        cleaned_price = _clean_non_neg_money(price_usd, "price_usd")
        if cleaned_price is None:
            raise ValueError("price_usd is required")
        cleaned_currency = _clean_currency_code(currency)
        cleaned_item = _clean_non_neg_money(item_price, "item_price")
        cleaned_ship = _clean_non_neg_money(shipping_cost, "shipping_cost")
        cleaned_tax = _clean_non_neg_money(tax_amount, "tax_amount")
        cleaned_total = _clean_non_neg_money(order_total, "order_total")
        cleaned_order_date = _clean_optional_str(order_date, 32)
        cleaned_expected_ship = _clean_optional_str(expected_ship_date, 40)
        cleaned_order_number = _clean_optional_str(order_number, 120)
        cleaned_order_type = _clean_order_type(order_type, default="order")
        cleaned_notes = _clean_optional_str(notes, 1000)
        cleaned_meta_json = (
            _dumps(linked_release_meta)
            if linked_release_id is not None and isinstance(linked_release_meta, dict)
            else None
        )
        now = utc_now_iso()
        with self.connect() as conn:
            cur = conn.execute(
                """
                INSERT INTO preorders (
                    title, price_usd, retailer, order_date, expected_ship_date,
                    order_number, currency, item_price, shipping_cost, tax_amount,
                    order_total, receipt_id, order_type, status, notes, linked_release_id,
                    linked_release_meta_json, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    title.strip(),
                    cleaned_price,
                    retailer.strip(),
                    cleaned_order_date,
                    cleaned_expected_ship,
                    cleaned_order_number,
                    cleaned_currency,
                    cleaned_item,
                    cleaned_ship,
                    cleaned_tax,
                    cleaned_total,
                    int(receipt_id) if receipt_id is not None else None,
                    cleaned_order_type,
                    status,
                    cleaned_notes,
                    linked_release_id,
                    cleaned_meta_json,
                    now,
                    now,
                ),
            )
            row = conn.execute(
                """
                SELECT p.*, pr.filename AS receipt_filename
                FROM preorders p
                LEFT JOIN purchase_receipts pr ON pr.id = p.receipt_id
                WHERE p.id = ?
                """,
                (cur.lastrowid,),
            ).fetchone()
        return self._row_to_preorder(row)

    def update_preorder(self, preorder_id: int, updates: dict[str, Any]) -> dict[str, Any] | None:
        allowed = {
            "title",
            "price_usd",
            "retailer",
            "order_date",
            "expected_ship_date",
            "order_number",
            "currency",
            "item_price",
            "shipping_cost",
            "tax_amount",
            "order_total",
            "receipt_id",
            "order_type",
            "status",
            "notes",
            "linked_release_id",
            "linked_release_meta",
            "linked_release_meta_json",
        }
        filtered: dict[str, Any] = {}
        for k, v in updates.items():
            if k not in allowed:
                continue
            if k == "price_usd":
                if v is not None:
                    filtered[k] = _clean_non_neg_money(v, k)
            elif k in ("item_price", "shipping_cost", "tax_amount", "order_total"):
                filtered[k] = _clean_non_neg_money(v, k)
            elif k == "currency":
                filtered[k] = _clean_currency_code(v)
            elif k == "order_date":
                filtered[k] = _clean_optional_str(v, 32)
            elif k == "expected_ship_date":
                filtered[k] = _clean_optional_str(v, 40)
            elif k == "order_number":
                filtered[k] = _clean_optional_str(v, 120)
            elif k == "notes":
                filtered[k] = _clean_optional_str(v, 1000)
            elif k == "title" and v is not None:
                text = str(v).strip()
                if not text:
                    raise ValueError("title cannot be empty")
                filtered[k] = text
            elif k == "retailer" and v is not None:
                text = str(v).strip()
                if not text:
                    raise ValueError("retailer cannot be empty")
                filtered[k] = text
            elif k == "receipt_id":
                filtered[k] = int(v) if v is not None else None
            elif k == "order_type":
                if v is not None:
                    filtered[k] = _clean_order_type(v, default="order")
            elif k == "linked_release_meta":
                filtered["linked_release_meta_json"] = (
                    _dumps(v) if isinstance(v, dict) else None
                )
            elif k == "linked_release_id":
                filtered["linked_release_id"] = int(v) if v is not None else None
            else:
                filtered[k] = v
        if "linked_release_id" in updates and updates["linked_release_id"] is None:
            filtered["linked_release_meta_json"] = None
        if not filtered:
            return self.get_preorder(preorder_id)
        filtered["updated_at"] = utc_now_iso()
        assignments = ", ".join(f"{k} = ?" for k in filtered.keys())
        values = list(filtered.values()) + [preorder_id]
        with self.connect() as conn:
            cur = conn.execute(f"UPDATE preorders SET {assignments} WHERE id = ?", values)
            if cur.rowcount == 0:
                return None
            row = conn.execute(
                """
                SELECT p.*, pr.filename AS receipt_filename
                FROM preorders p
                LEFT JOIN purchase_receipts pr ON pr.id = p.receipt_id
                WHERE p.id = ?
                """,
                (preorder_id,),
            ).fetchone()
        return self._row_to_preorder(row) if row else None

    def delete_preorder(self, preorder_id: int) -> bool:
        with self.connect() as conn:
            cur = conn.execute("DELETE FROM preorders WHERE id = ?", (preorder_id,))
        return cur.rowcount > 0

    def count_preorder_receipt_links(self, receipt_id: int) -> int:
        with self.connect() as conn:
            return int(
                conn.execute(
                    """
                    SELECT COUNT(*) FROM (
                        SELECT id FROM preorders WHERE receipt_id = ?
                        UNION ALL
                        SELECT id FROM release_receipts WHERE receipt_id = ?
                    )
                    """,
                    (receipt_id, receipt_id),
                ).fetchone()[0]
            )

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

    def fail_interrupted_sync_runs(self) -> None:
        with self.connect() as conn:
            conn.execute(
                """
                UPDATE sync_runs
                SET status = 'failed', finished_at = ?,
                    error_message = 'Interrupted by server restart'
                WHERE status = 'running'
                """,
                (utc_now_iso(),),
            )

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

    # ── Cover Overrides ──────────────────────────────────────────────────────
    def list_cover_overrides(self) -> dict[int, dict[str, Any]]:
        with self.connect() as conn:
            rows = conn.execute("SELECT * FROM cover_overrides").fetchall()
        return {int(r["release_id"]): dict(r) for r in rows}

    def get_cover_override(self, release_id: int) -> dict[str, Any] | None:
        with self.connect() as conn:
            row = conn.execute(
                "SELECT * FROM cover_overrides WHERE release_id = ?", (release_id,)
            ).fetchone()
        return dict(row) if row else None

    def upsert_cover_override(
        self,
        release_id: int,
        *,
        source: str,
        source_url: str,
        local_filename: str | None = None,
        content_type: str | None = None,
        width: int | None = None,
        height: int | None = None,
    ) -> dict[str, Any]:
        now = utc_now_iso()
        with self.connect() as conn:
            conn.execute(
                """
                INSERT INTO cover_overrides (
                    release_id, source, source_url, local_filename,
                    content_type, width, height, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(release_id) DO UPDATE SET
                    source = excluded.source,
                    source_url = excluded.source_url,
                    local_filename = excluded.local_filename,
                    content_type = excluded.content_type,
                    width = excluded.width,
                    height = excluded.height,
                    updated_at = excluded.updated_at
                """,
                (
                    release_id,
                    source,
                    source_url,
                    local_filename,
                    content_type,
                    width,
                    height,
                    now,
                ),
            )
            row = conn.execute(
                "SELECT * FROM cover_overrides WHERE release_id = ?", (release_id,)
            ).fetchone()
        return dict(row)

    def delete_cover_override(self, release_id: int) -> dict[str, Any] | None:
        with self.connect() as conn:
            row = conn.execute(
                "SELECT * FROM cover_overrides WHERE release_id = ?", (release_id,)
            ).fetchone()
            if not row:
                return None
            conn.execute("DELETE FROM cover_overrides WHERE release_id = ?", (release_id,))
        return dict(row)

    # ── Pressing Overrides ───────────────────────────────────────────────────
    @staticmethod
    def _row_to_pressing_override(row: sqlite3.Row) -> dict[str, Any]:
        return {
            "release_id": int(row["release_id"]),
            "packaging": str(row["packaging"]) if row["packaging"] else None,
            "discs": _loads(row["discs_json"], []),
            "updated_at": str(row["updated_at"]),
        }

    def list_pressing_overrides(self) -> dict[int, dict[str, Any]]:
        with self.connect() as conn:
            rows = conn.execute("SELECT * FROM pressing_overrides").fetchall()
        return {int(r["release_id"]): self._row_to_pressing_override(r) for r in rows}

    def get_pressing_override(self, release_id: int) -> dict[str, Any] | None:
        with self.connect() as conn:
            row = conn.execute(
                "SELECT * FROM pressing_overrides WHERE release_id = ?", (release_id,)
            ).fetchone()
        return self._row_to_pressing_override(row) if row else None

    def upsert_pressing_override(
        self,
        release_id: int,
        packaging: str | None,
        discs: list[dict[str, Any]],
    ) -> dict[str, Any]:
        now = utc_now_iso()
        with self.connect() as conn:
            conn.execute(
                """
                INSERT INTO pressing_overrides (
                    release_id, packaging, discs_json, updated_at
                ) VALUES (?, ?, ?, ?)
                ON CONFLICT(release_id) DO UPDATE SET
                    packaging = excluded.packaging,
                    discs_json = excluded.discs_json,
                    updated_at = excluded.updated_at
                """,
                (release_id, packaging, _dumps(discs), now),
            )
            row = conn.execute(
                "SELECT * FROM pressing_overrides WHERE release_id = ?", (release_id,)
            ).fetchone()
        return self._row_to_pressing_override(row)

    def delete_pressing_override(self, release_id: int) -> bool:
        with self.connect() as conn:
            cur = conn.execute(
                "DELETE FROM pressing_overrides WHERE release_id = ?", (release_id,)
            )
        return cur.rowcount > 0

    # ── Back Covers Chosen From Discogs Photos ───────────────────────────────
    def list_back_covers(self) -> dict[int, str]:
        with self.connect() as conn:
            rows = conn.execute("SELECT release_id, image_url FROM back_covers").fetchall()
        return {int(r["release_id"]): str(r["image_url"]) for r in rows}

    def get_back_cover(self, release_id: int) -> str | None:
        """The owner's pick: a photo URL, "" when they removed it, None when never chosen."""
        with self.connect() as conn:
            row = conn.execute(
                "SELECT image_url FROM back_covers WHERE release_id = ?", (release_id,)
            ).fetchone()
        return str(row["image_url"]) if row else None

    def set_back_cover(self, release_id: int, image_url: str | None) -> None:
        """Remembers the photo of the release's back cover; None remembers there is none."""
        with self.connect() as conn:
            conn.execute(
                """
                INSERT INTO back_covers (release_id, image_url, updated_at) VALUES (?, ?, ?)
                ON CONFLICT(release_id) DO UPDATE SET
                    image_url = excluded.image_url,
                    updated_at = excluded.updated_at
                """,
                (release_id, image_url or "", utc_now_iso()),
            )

    def clear_back_cover_override(self, release_id: int) -> None:
        """Removes any manual pick or suppression row for the release's back cover."""
        with self.connect() as conn:
            conn.execute("DELETE FROM back_covers WHERE release_id = ?", (release_id,))

    def list_gatefold_interiors(self) -> dict[int, tuple[str, str | None, str | None, int]]:
        with self.connect() as conn:
            rows = conn.execute(
                "SELECT release_id, image_url, center_image_url, right_image_url, panel_count "
                "FROM gatefold_interiors"
            ).fetchall()
        out: dict[int, tuple[str, str | None, str | None, int]] = {}
        for r in rows:
            img = r["image_url"]
            center = r["center_image_url"]
            right = r["right_image_url"]
            panels = (
                3
                if img and (r["panel_count"] == 3 or (center and right))
                else 2
            )
            out[int(r["release_id"])] = (img, center, right, panels)
        return out

    def get_gatefold_interior(
        self, release_id: int
    ) -> tuple[str, str | None, str | None, int] | None:
        with self.connect() as conn:
            row = conn.execute(
                "SELECT image_url, center_image_url, right_image_url, panel_count "
                "FROM gatefold_interiors WHERE release_id = ?",
                (release_id,),
            ).fetchone()
        if not row:
            return None
        img = row["image_url"]
        center = row["center_image_url"]
        right = row["right_image_url"]
        panels = 3 if img and (row["panel_count"] == 3 or (center and right)) else 2
        return (img, center, right, panels)

    def set_gatefold_interior(
        self,
        release_id: int,
        image_url: str | None,
        right_image_url: str | None = None,
        *,
        center_image_url: str | None = None,
        panel_count: int | None = None,
    ) -> None:
        """Remembers the gatefold/trifold interior; None or '' suppresses automatic detection."""
        clean_url = image_url or ""
        if not clean_url:
            clean_center: str | None = None
            clean_right: str | None = None
            clean_panels = 2
        else:
            clean_right = right_image_url or None
            clean_center = center_image_url if (center_image_url and clean_right) else None
            if clean_center is not None:
                clean_panels = 3
            elif panel_count == 3 and clean_right is None:
                clean_panels = 3
            else:
                clean_panels = 2
        with self.connect() as conn:
            conn.execute(
                """
                INSERT INTO gatefold_interiors (
                    release_id, image_url, center_image_url, right_image_url,
                    panel_count, updated_at
                )
                VALUES (?, ?, ?, ?, ?, ?)
                ON CONFLICT(release_id) DO UPDATE SET
                    image_url = excluded.image_url,
                    center_image_url = excluded.center_image_url,
                    right_image_url = excluded.right_image_url,
                    panel_count = excluded.panel_count,
                    updated_at = excluded.updated_at
                """,
                (release_id, clean_url, clean_center, clean_right, clean_panels, utc_now_iso()),
            )

    def clear_gatefold_override(self, release_id: int) -> None:
        """Removes any manual pick or suppression row for the release's gatefold interior."""
        with self.connect() as conn:
            conn.execute("DELETE FROM gatefold_interiors WHERE release_id = ?", (release_id,))

    def list_inner_sleeve_picks(
        self, release_id: int | None = None
    ) -> dict[int, dict[tuple[int, str], str]]:
        query = "SELECT release_id, disc, face, image_url FROM inner_sleeve_picks"
        picks: dict[int, dict[tuple[int, str], str]] = {}
        with self.connect() as conn:
            rows = (
                conn.execute(query)
                if release_id is None
                else conn.execute(query + " WHERE release_id = ?", (release_id,))
            )
            for rid, disc, face, url in rows:
                picks.setdefault(rid, {})[disc, face] = url
        return picks

    def set_inner_sleeve_pick(
        self, release_id: int, disc: int, face: str, image_url: str | None
    ) -> None:
        """An empty string hides this face; None restores automatic detection."""
        with self.connect() as conn:
            if image_url is None:
                conn.execute(
                    "DELETE FROM inner_sleeve_picks WHERE release_id=? AND disc=? AND face=?",
                    (release_id, disc, face),
                )
            else:
                conn.execute(
                    """
                    INSERT INTO inner_sleeve_picks (release_id, disc, face, image_url)
                    VALUES (?, ?, ?, ?)
                    ON CONFLICT(release_id, disc, face) DO UPDATE SET image_url=excluded.image_url
                    """,
                    (release_id, disc, face, image_url),
                )

    def clear_inner_sleeve_overrides(self, release_id: int) -> None:
        """Removes all manual picks and suppression rows for a release's inner sleeves."""
        with self.connect() as conn:
            conn.execute("DELETE FROM inner_sleeve_picks WHERE release_id = ?", (release_id,))

    # ── Numbered Release Editions ────────────────────────────────────────────
    @staticmethod
    def _row_to_edition(row: sqlite3.Row) -> dict[str, Any]:
        return {
            "release_id": int(row["release_id"]),
            "edition_number": (
                str(row["edition_number"]) if row["edition_number"] is not None else None
            ),
            "edition_total": (
                int(row["edition_total"]) if row["edition_total"] is not None else None
            ),
            "edition_note": (
                str(row["edition_note"]) if row["edition_note"] is not None else None
            ),
            "updated_at": str(row["updated_at"]),
        }

    def list_release_editions(self) -> dict[int, dict[str, Any]]:
        with self.connect() as conn:
            rows = conn.execute("SELECT * FROM release_editions").fetchall()
        return {int(r["release_id"]): self._row_to_edition(r) for r in rows}

    def get_release_edition(self, release_id: int) -> dict[str, Any] | None:
        with self.connect() as conn:
            row = conn.execute(
                "SELECT * FROM release_editions WHERE release_id = ?", (release_id,)
            ).fetchone()
        return self._row_to_edition(row) if row else None

    def upsert_release_edition(
        self,
        release_id: int,
        *,
        edition_number: str | None = None,
        edition_total: int | None = None,
        edition_note: str | None = None,
    ) -> dict[str, Any]:
        now = utc_now_iso()
        with self.connect() as conn:
            conn.execute(
                """
                INSERT INTO release_editions (
                    release_id, edition_number, edition_total, edition_note, updated_at
                ) VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(release_id) DO UPDATE SET
                    edition_number = excluded.edition_number,
                    edition_total = excluded.edition_total,
                    edition_note = excluded.edition_note,
                    updated_at = excluded.updated_at
                """,
                (release_id, edition_number, edition_total, edition_note, now),
            )
            row = conn.execute(
                "SELECT * FROM release_editions WHERE release_id = ?", (release_id,)
            ).fetchone()
        return self._row_to_edition(row)

    def delete_release_edition(self, release_id: int) -> bool:
        with self.connect() as conn:
            cur = conn.execute(
                "DELETE FROM release_editions WHERE release_id = ?", (release_id,)
            )
        return cur.rowcount > 0

    # ── MusicBrainz Artists (sort names) ─────────────────────────────────────
    def get_artist_sort_names(self) -> dict[str, str]:
        """Artist name -> sort name, for artists MusicBrainz knows."""
        with self.connect() as conn:
            rows = conn.execute(
                "SELECT name, sort_name FROM musicbrainz_artists WHERE sort_name IS NOT NULL"
            ).fetchall()
        return {str(r["name"]): str(r["sort_name"]) for r in rows}

    def list_musicbrainz_artist_lookups(self) -> dict[str, dict[str, Any]]:
        """Every looked-up artist, including misses (mbid and sort_name None)."""
        with self.connect() as conn:
            rows = conn.execute("SELECT * FROM musicbrainz_artists").fetchall()
        return {str(r["name"]): dict(r) for r in rows}

    def get_artist_websites(self) -> dict[str, str]:
        """Artist name -> official website, for artists MusicBrainz lists one for."""
        with self.connect() as conn:
            rows = conn.execute(
                "SELECT name, website FROM musicbrainz_artists WHERE website IS NOT NULL"
            ).fetchall()
        return {str(r["name"]): str(r["website"]) for r in rows}

    def set_artist_website(self, name: str, website: str | None) -> None:
        with self.connect() as conn:
            conn.execute(
                "UPDATE musicbrainz_artists SET website = ?, website_checked_at = ? WHERE name = ?",
                (website, utc_now_iso(), name),
            )

    def upsert_musicbrainz_artist(
        self, name: str, mbid: str | None, sort_name: str | None
    ) -> None:
        with self.connect() as conn:
            conn.execute(
                """
                INSERT INTO musicbrainz_artists (name, mbid, sort_name, fetched_at)
                VALUES (?, ?, ?, ?)
                ON CONFLICT(name) DO UPDATE SET
                    mbid = excluded.mbid,
                    sort_name = excluded.sort_name,
                    fetched_at = excluded.fetched_at
                """,
                (name, mbid, sort_name, utc_now_iso()),
            )

    # ── Cover Color Palettes ─────────────────────────────────────────────────
    @staticmethod
    def _row_to_palette(row: sqlite3.Row) -> dict[str, Any]:
        return {
            "release_id": int(row["release_id"]),
            "source_key": str(row["source_key"]),
            "primary": str(row["primary_hex"]),
            "secondary": str(row["secondary_hex"]),
            "accent": str(row["accent_hex"]),
            "is_monochrome": bool(row["is_monochrome"]),
            "updated_at": str(row["updated_at"]),
        }

    def get_cover_palette(self, release_id: int) -> dict[str, Any] | None:
        with self.connect() as conn:
            row = conn.execute(
                "SELECT * FROM cover_palettes WHERE release_id = ?", (release_id,)
            ).fetchone()
        return self._row_to_palette(row) if row else None

    def list_cover_palettes(self) -> dict[int, dict[str, Any]]:
        with self.connect() as conn:
            rows = conn.execute("SELECT * FROM cover_palettes").fetchall()
        return {int(r["release_id"]): self._row_to_palette(r) for r in rows}

    def upsert_cover_palette(
        self,
        release_id: int,
        *,
        source_key: str,
        primary: str,
        secondary: str,
        accent: str,
        is_monochrome: bool = False,
    ) -> dict[str, Any]:
        now = utc_now_iso()
        with self.connect() as conn:
            conn.execute(
                """
                INSERT INTO cover_palettes (
                    release_id, source_key, primary_hex, secondary_hex,
                    accent_hex, is_monochrome, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(release_id) DO UPDATE SET
                    source_key = excluded.source_key,
                    primary_hex = excluded.primary_hex,
                    secondary_hex = excluded.secondary_hex,
                    accent_hex = excluded.accent_hex,
                    is_monochrome = excluded.is_monochrome,
                    updated_at = excluded.updated_at
                """,
                (
                    release_id,
                    source_key,
                    primary,
                    secondary,
                    accent,
                    1 if is_monochrome else 0,
                    now,
                ),
            )
            row = conn.execute(
                "SELECT * FROM cover_palettes WHERE release_id = ?", (release_id,)
            ).fetchone()
        return self._row_to_palette(row)

    def delete_cover_palette(self, release_id: int) -> None:
        with self.connect() as conn:
            conn.execute("DELETE FROM cover_palettes WHERE release_id = ?", (release_id,))

    # ── Label / Disc / Shell Photos Found in Discogs Galleries ───────────────
    @staticmethod
    def _row_to_media_art(row: sqlite3.Row) -> dict[str, Any]:
        try:
            raw = json.loads(row["art_json"])
        except (TypeError, ValueError):
            raw = {}
        if not isinstance(raw, dict):
            raw = {}
        art: dict[str, list[str]] = {}
        for key in ("labels", "discs", "shells"):
            value = raw.get(key)
            art[key] = [n for n in value if isinstance(n, str)] if isinstance(value, list) else []
        back_cover = raw.get("back_cover")
        gatefold = raw.get("gatefold")
        gatefold_center = raw.get("gatefold_center")
        gatefold_right = raw.get("gatefold_right")
        clean_gatefold = gatefold if isinstance(gatefold, str) and gatefold else None
        clean_gatefold_right = (
            gatefold_right
            if clean_gatefold and isinstance(gatefold_right, str) and gatefold_right
            else None
        )
        clean_gatefold_center = (
            gatefold_center
            if (
                clean_gatefold
                and clean_gatefold_right
                and isinstance(gatefold_center, str)
                and gatefold_center
            )
            else None
        )
        raw_panels = raw.get("gatefold_panels")
        clean_gatefold_panels = (
            3
            if clean_gatefold
            and (
                clean_gatefold_center is not None
                or (
                    raw_panels == 3
                    and not isinstance(raw_panels, bool)
                    and clean_gatefold_right is None
                )
            )
            else 2
        )
        inner_sleeves = raw.get("inner_sleeves")
        raw_sources = raw.get("sources")
        sources: dict[str, dict[str, Any]] = {}
        if isinstance(raw_sources, dict):
            for fname, meta in raw_sources.items():
                if isinstance(fname, str) and isinstance(meta, dict):
                    sources[fname] = meta
        raw_target_scans = raw.get("target_scans")
        target_scans: dict[str, dict[str, Any]] = {}
        if isinstance(raw_target_scans, dict):
            for target_key, meta in raw_target_scans.items():
                if isinstance(target_key, str) and isinstance(meta, dict):
                    target_scans[target_key] = meta
        return {
            "release_id": int(row["release_id"]),
            "source_key": str(row["source_key"]),
            "art": art,
            "back_cover": back_cover if isinstance(back_cover, str) and back_cover else None,
            "gatefold": clean_gatefold,
            "gatefold_center": clean_gatefold_center,
            "gatefold_right": clean_gatefold_right,
            "gatefold_panels": clean_gatefold_panels,
            "inner_sleeves": inner_sleeves if isinstance(inner_sleeves, list) else [],
            "sources": sources,
            "target_scans": target_scans,
            "manual": bool(raw.get("manual", False)),
            "updated_at": str(row["updated_at"]),
            "hidden": bool(row["hidden"]),
        }

    def get_media_art(self, release_id: int) -> dict[str, Any] | None:
        with self.connect() as conn:
            row = conn.execute(
                "SELECT * FROM media_art WHERE release_id = ?", (release_id,)
            ).fetchone()
        return self._row_to_media_art(row) if row else None

    def list_media_art(self) -> dict[int, dict[str, Any]]:
        with self.connect() as conn:
            rows = conn.execute("SELECT * FROM media_art").fetchall()
        return {int(r["release_id"]): self._row_to_media_art(r) for r in rows}

    def upsert_media_art(
        self,
        release_id: int,
        *,
        source_key: str,
        art: dict[str, list[str]],
        back_cover: str | None = None,
        gatefold: str | None = None,
        gatefold_center: str | None = None,
        gatefold_right: str | None = None,
        gatefold_panels: int = 2,
        inner_sleeves: list[str] | None = None,
        sources: dict[str, dict[str, Any]] | None = None,
        target_scans: dict[str, dict[str, Any]] | None = None,
        manual: bool = False,
    ) -> None:
        stored: dict[str, Any] = dict(art)
        if back_cover:
            stored["back_cover"] = back_cover
        if gatefold:
            stored["gatefold"] = gatefold
            if gatefold_right:
                stored["gatefold_right"] = gatefold_right
                if gatefold_center:
                    stored["gatefold_center"] = gatefold_center
                    stored["gatefold_panels"] = 3
            elif gatefold_panels == 3:
                stored["gatefold_panels"] = 3
        if inner_sleeves:
            stored["inner_sleeves"] = inner_sleeves
        if sources:
            stored["sources"] = sources
        if target_scans:
            stored["target_scans"] = target_scans
        if manual:
            stored["manual"] = True
        with self.connect() as conn:
            conn.execute(
                """
                INSERT INTO media_art (release_id, source_key, art_json, updated_at)
                VALUES (?, ?, ?, ?)
                ON CONFLICT(release_id) DO UPDATE SET
                    source_key = excluded.source_key,
                    art_json = excluded.art_json,
                    updated_at = excluded.updated_at
                """,
                (release_id, source_key, json.dumps(stored), utc_now_iso()),
            )

    def delete_media_art(self, release_id: int) -> None:
        with self.connect() as conn:
            conn.execute("DELETE FROM media_art WHERE release_id = ?", (release_id,))

    def set_media_art_hidden(self, release_id: int, hidden: bool) -> None:
        """Switches one release between its Discogs photos and the drawn art.

        A release that hasn't been scanned yet gets an empty entry that is already due a scan.
        """
        with self.connect() as conn:
            conn.execute(
                """
                INSERT INTO media_art (release_id, source_key, art_json, updated_at, hidden)
                VALUES (?, '', '{}', '1970-01-01T00:00:00+00:00', ?)
                ON CONFLICT(release_id) DO UPDATE SET hidden = excluded.hidden
                """,
                (release_id, int(hidden)),
            )

    # ── Scoped Media Triage Dismissals ───────────────────────────────────────
    def list_media_triage_dismissals(self) -> dict[int, list[str]]:
        with self.connect() as conn:
            rows = conn.execute(
                "SELECT release_id, scope FROM media_triage_dismissals"
            ).fetchall()
        grouped: dict[int, set[str]] = {}
        for row in rows:
            scope = str(row["scope"])
            if scope not in _MEDIA_TRIAGE_DISMISS_SCOPE_ORDER:
                continue
            rid = int(row["release_id"])
            grouped.setdefault(rid, set()).add(scope)
        return {
            rid: _sort_triage_dismiss_scopes(scopes)
            for rid, scopes in sorted(grouped.items())
            if scopes
        }

    def get_media_triage_dismissals(self, release_id: int) -> list[str]:
        with self.connect() as conn:
            rows = conn.execute(
                "SELECT scope FROM media_triage_dismissals WHERE release_id = ?",
                (release_id,),
            ).fetchall()
        return _sort_triage_dismiss_scopes(str(r["scope"]) for r in rows)

    def set_media_triage_dismissed(
        self,
        release_id: int,
        scopes: Sequence[str],
        *,
        dismissed: bool,
        reason: str = "lacks_discogs_metadata",
    ) -> list[str]:
        normalized: list[str] = []
        seen: set[str] = set()
        for raw in scopes:
            scope = str(raw).strip()
            if scope not in _MEDIA_TRIAGE_DISMISS_SCOPE_ORDER:
                raise ValueError(f"Unsupported triage dismissal scope: {raw!r}")
            if scope not in seen:
                seen.add(scope)
                normalized.append(scope)
        if not normalized:
            raise ValueError("At least one triage dismissal scope is required")
        clean_reason = str(reason or "").strip() or "lacks_discogs_metadata"
        now = utc_now_iso()
        with self.connect() as conn:
            if dismissed:
                conn.executemany(
                    """
                    INSERT INTO media_triage_dismissals (release_id, scope, reason, dismissed_at)
                    VALUES (?, ?, ?, ?)
                    ON CONFLICT(release_id, scope) DO UPDATE SET
                        reason = excluded.reason,
                        dismissed_at = excluded.dismissed_at
                    """,
                    [(release_id, scope, clean_reason, now) for scope in normalized],
                )
            else:
                conn.executemany(
                    "DELETE FROM media_triage_dismissals WHERE release_id = ? AND scope = ?",
                    [(release_id, scope) for scope in normalized],
                )
            rows = conn.execute(
                "SELECT scope FROM media_triage_dismissals WHERE release_id = ?",
                (release_id,),
            ).fetchall()
        return _sort_triage_dismiss_scopes(str(r["scope"]) for r in rows)

    def delete_media_triage_dismissals(self, release_id: int) -> None:
        with self.connect() as conn:
            conn.execute(
                "DELETE FROM media_triage_dismissals WHERE release_id = ?",
                (release_id,),
            )

    # ── Purchase Receipt Archive ─────────────────────────────────────────────
    def get_or_create_purchase_receipt(
        self,
        *,
        sha256: str,
        filename: str,
        content_type: str,
        file_ext: str,
        local_filename: str,
        byte_size: int,
    ) -> dict[str, Any]:
        now = utc_now_iso()
        with self.connect() as conn:
            conn.execute(
                """
                INSERT OR IGNORE INTO purchase_receipts (
                    sha256, filename, content_type, file_ext, local_filename,
                    byte_size, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (sha256, filename, content_type, file_ext, local_filename, byte_size, now),
            )
            row = conn.execute(
                "SELECT * FROM purchase_receipts WHERE sha256 = ?", (sha256,)
            ).fetchone()
        return dict(row)

    def get_purchase_receipt(self, receipt_id: int) -> dict[str, Any] | None:
        with self.connect() as conn:
            row = conn.execute(
                "SELECT * FROM purchase_receipts WHERE id = ?", (receipt_id,)
            ).fetchone()
        return dict(row) if row else None

    def update_receipt_extracted_json(self, receipt_id: int, extracted: dict[str, Any]) -> None:
        with self.connect() as conn:
            conn.execute(
                "UPDATE purchase_receipts SET extracted_json = ? WHERE id = ?",
                (_dumps(extracted), receipt_id),
            )

    def upsert_release_receipt(
        self,
        release_id: int,
        receipt_id: int,
        *,
        purchase_date: str | None = None,
        order_number: str | None = None,
        retailer_detected: str | None = None,
        currency: str | None = None,
        item_price: float | None = None,
        shipping_cost: float | None = None,
        tax_amount: float | None = None,
        order_total: float | None = None,
        confidence: str = "medium",
        evidence: str = "",
        raw_details_json: str | None = None,
    ) -> dict[str, Any]:
        now = utc_now_iso()
        with self.connect() as conn:
            conn.execute(
                """
                INSERT INTO release_receipts (
                    release_id, receipt_id, purchase_date, order_number,
                    retailer_detected, currency, item_price, shipping_cost,
                    tax_amount, order_total, confidence, evidence,
                    raw_details_json, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(release_id, receipt_id) DO UPDATE SET
                    purchase_date = excluded.purchase_date,
                    order_number = excluded.order_number,
                    retailer_detected = excluded.retailer_detected,
                    currency = excluded.currency,
                    item_price = excluded.item_price,
                    shipping_cost = excluded.shipping_cost,
                    tax_amount = excluded.tax_amount,
                    order_total = excluded.order_total,
                    confidence = excluded.confidence,
                    evidence = excluded.evidence,
                    raw_details_json = excluded.raw_details_json,
                    updated_at = excluded.updated_at
                """,
                (
                    release_id,
                    receipt_id,
                    purchase_date,
                    order_number,
                    retailer_detected,
                    currency,
                    item_price,
                    shipping_cost,
                    tax_amount,
                    order_total,
                    confidence,
                    evidence,
                    raw_details_json,
                    now,
                    now,
                ),
            )
            row = conn.execute(
                "SELECT * FROM release_receipts WHERE release_id = ? AND receipt_id = ?",
                (release_id, receipt_id),
            ).fetchone()
        return dict(row)

    def get_receipt_counts(self) -> dict[int, int]:
        with self.connect() as conn:
            rows = conn.execute(
                "SELECT release_id, COUNT(*) AS cnt FROM release_receipts GROUP BY release_id"
            ).fetchall()
        return {int(r["release_id"]): int(r["cnt"]) for r in rows}

    def list_release_receipts(self, release_id: int) -> list[dict[str, Any]]:
        with self.connect() as conn:
            rows = conn.execute(
                """
                SELECT rr.*,
                       pr.filename AS filename,
                       pr.content_type AS content_type,
                       pr.byte_size AS byte_size,
                       pr.local_filename AS local_filename
                FROM release_receipts rr
                JOIN purchase_receipts pr ON pr.id = rr.receipt_id
                WHERE rr.release_id = ?
                ORDER BY rr.updated_at DESC, rr.id DESC
                """,
                (release_id,),
            ).fetchall()
        return [dict(r) for r in rows]

    def update_release_receipt(
        self,
        release_id: int,
        receipt_id: int,
        updates: dict[str, Any],
    ) -> dict[str, Any] | None:
        cleaned = _clean_receipt_updates(updates, require_date=False)
        now = utc_now_iso()
        with self.connect() as conn:
            existing = conn.execute(
                "SELECT id FROM release_receipts WHERE release_id = ? AND receipt_id = ?",
                (release_id, receipt_id),
            ).fetchone()
            if not existing:
                return None
            if cleaned:
                set_clauses = [f"{col} = ?" for col in cleaned]
                set_clauses.append("updated_at = ?")
                params = [*cleaned.values(), now, release_id, receipt_id]
                conn.execute(
                    f"""
                    UPDATE release_receipts
                    SET {", ".join(set_clauses)}
                    WHERE release_id = ? AND receipt_id = ?
                    """,
                    params,
                )
            row = conn.execute(
                """
                SELECT rr.*,
                       pr.filename AS filename,
                       pr.content_type AS content_type,
                       pr.byte_size AS byte_size,
                       pr.local_filename AS local_filename
                FROM release_receipts rr
                JOIN purchase_receipts pr ON pr.id = rr.receipt_id
                WHERE rr.release_id = ? AND rr.receipt_id = ?
                """,
                (release_id, receipt_id),
            ).fetchone()
        return dict(row) if row else None

    @staticmethod
    def _cleanup_orphan_receipts(
        conn: sqlite3.Connection,
        candidate_ids: list[int] | None = None,
    ) -> list[str]:
        params: list[Any] = []
        id_clause = ""
        if candidate_ids is not None:
            clean_ids = sorted({int(cid) for cid in candidate_ids if cid is not None})
            if not clean_ids:
                return []
            placeholders = ",".join("?" for _ in clean_ids)
            id_clause = f"AND pr.id IN ({placeholders})"
            params.extend(clean_ids)
        orphan_rows = conn.execute(
            f"""
            SELECT pr.id, pr.local_filename
            FROM purchase_receipts pr
            WHERE 1 = 1
              {id_clause}
              AND NOT EXISTS (SELECT 1 FROM release_receipts x WHERE x.receipt_id = pr.id)
              AND NOT EXISTS (SELECT 1 FROM preorders x WHERE x.receipt_id = pr.id)
              AND NOT EXISTS (SELECT 1 FROM triage_queue_items x WHERE x.receipt_id = pr.id)
              AND NOT EXISTS (SELECT 1 FROM triage_matches x WHERE x.receipt_id = pr.id)
              AND NOT EXISTS (SELECT 1 FROM triage_preorder_drafts x WHERE x.receipt_id = pr.id)
              AND NOT EXISTS (SELECT 1 FROM triage_unmatched x WHERE x.receipt_id = pr.id)
            """,
            params,
        ).fetchall()
        orphan_files = [str(r["local_filename"]) for r in orphan_rows if r["local_filename"]]
        if orphan_rows:
            orphan_ids = [int(r["id"]) for r in orphan_rows]
            placeholders = ",".join("?" for _ in orphan_ids)
            conn.execute(
                f"DELETE FROM purchase_receipts WHERE id IN ({placeholders})",
                orphan_ids,
            )
        return orphan_files

    def cleanup_orphan_receipts(self, candidate_ids: list[int] | None = None) -> list[str]:
        with self.connect() as conn:
            return self._cleanup_orphan_receipts(conn, candidate_ids)

    def delete_release_receipt(self, release_id: int, receipt_id: int) -> tuple[bool, str | None]:
        with self.connect() as conn:
            cur = conn.execute(
                "DELETE FROM release_receipts WHERE release_id = ? AND receipt_id = ?",
                (release_id, receipt_id),
            )
            if cur.rowcount == 0:
                return False, None
            orphans = self._cleanup_orphan_receipts(conn, [receipt_id])
        return True, (orphans[0] if orphans else None)

    # ── Screenshot Triage Queue ──────────────────────────────────────────────
    def enqueue_triage_items(self, items: list[dict[str, Any]]) -> list[dict[str, Any]]:
        if not items:
            return []
        now = utc_now_iso()
        inserted_ids: list[int] = []
        with self.connect() as conn:
            for item in items:
                cur = conn.execute(
                    """
                    INSERT INTO triage_queue_items (
                        filename, status, file_path, receipt_id, content_type, scope,
                        created_at, updated_at
                    ) VALUES (?, 'queued', ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        item["filename"],
                        item["file_path"],
                        item.get("receipt_id"),
                        item.get("content_type"),
                        str(item.get("scope") or "missing_dates"),
                        now,
                        now,
                    ),
                )
                inserted_ids.append(int(cur.lastrowid))
            placeholders = ",".join("?" for _ in inserted_ids)
            rows = conn.execute(
                f"SELECT * FROM triage_queue_items WHERE id IN ({placeholders}) ORDER BY id ASC",
                inserted_ids,
            ).fetchall()
        return [dict(r) for r in rows]

    def claim_next_triage_batch(self, limit: int = 3) -> list[dict[str, Any]]:
        now = utc_now_iso()
        max_batch = max(1, limit)
        with self.connect() as conn:
            rows = conn.execute(
                "SELECT id, filename, content_type, scope FROM triage_queue_items "
                "WHERE status = 'queued' ORDER BY id ASC LIMIT ?",
                (max(max_batch, 3),),
            ).fetchall()
            if not rows:
                return []

            def _is_pdf(r: sqlite3.Row) -> bool:
                ct = str(r["content_type"] or "").lower()
                fn = str(r["filename"] or "").lower()
                return ct == "application/pdf" or fn.endswith(".pdf")

            first = rows[0]
            if _is_pdf(first):
                ids = [int(first["id"])]
            else:
                first_scope = str(first["scope"] or "missing_dates")
                ids = []
                for row in rows:
                    if len(ids) >= max_batch:
                        break
                    if _is_pdf(row) or str(row["scope"] or "missing_dates") != first_scope:
                        break
                    ids.append(int(row["id"]))

            placeholders = ",".join("?" for _ in ids)
            conn.execute(
                f"""
                UPDATE triage_queue_items
                SET status = 'scanning', updated_at = ?
                WHERE status = 'queued' AND id IN ({placeholders})
                """,
                [now, *ids],
            )
            claimed = conn.execute(
                f"SELECT * FROM triage_queue_items WHERE id IN ({placeholders}) "
                "AND status = 'scanning' ORDER BY id ASC",
                ids,
            ).fetchall()
        return [dict(r) for r in claimed]

    def complete_triage_item(
        self,
        item_id: int,
        *,
        match_count: int = 0,
        unmatched_count: int = 0,
        prompt_tokens: int | None = None,
        completion_tokens: int | None = None,
        total_tokens: int | None = None,
        cost_usd: float | None = None,
        model: str | None = None,
    ) -> None:
        now = utc_now_iso()
        with self.connect() as conn:
            conn.execute(
                """
                UPDATE triage_queue_items
                SET status = 'done',
                    file_path = NULL,
                    match_count = ?,
                    unmatched_count = ?,
                    prompt_tokens = ?,
                    completion_tokens = ?,
                    total_tokens = ?,
                    cost_usd = ?,
                    model = ?,
                    error_message = NULL,
                    updated_at = ?
                WHERE id = ?
                """,
                (
                    match_count,
                    unmatched_count,
                    prompt_tokens,
                    completion_tokens,
                    total_tokens,
                    cost_usd,
                    model,
                    now,
                    item_id,
                ),
            )

    def fail_triage_item(self, item_id: int, error_message: str) -> None:
        now = utc_now_iso()
        with self.connect() as conn:
            conn.execute(
                """
                UPDATE triage_queue_items
                SET status = 'error',
                    file_path = NULL,
                    error_message = ?,
                    updated_at = ?
                WHERE id = ?
                """,
                (error_message[:400], now, item_id),
            )

    def upsert_triage_matches(
        self,
        matches: list[dict[str, Any]],
        *,
        source_item_id: int | None = None,
    ) -> None:
        if not matches:
            return
        now = utc_now_iso()
        with self.connect() as conn:
            for match in matches:
                rid = int(match["release_id"])
                incoming_conf = str(match.get("confidence") or "medium").lower()
                if incoming_conf not in _TRIAGE_CONFIDENCE_RANK:
                    incoming_conf = "medium"
                existing = conn.execute(
                    "SELECT confidence FROM triage_matches WHERE release_id = ?", (rid,)
                ).fetchone()
                if existing:
                    existing_rank = _TRIAGE_CONFIDENCE_RANK.get(
                        str(existing["confidence"] or "medium").lower(), 2
                    )
                    if _TRIAGE_CONFIDENCE_RANK[incoming_conf] <= existing_rank:
                        continue
                raw_details = match.get("raw_details")
                raw_details_json = (
                    _dumps(raw_details)
                    if isinstance(raw_details, dict)
                    else (str(raw_details) if raw_details else None)
                )
                conn.execute(
                    """
                    INSERT INTO triage_matches (
                        release_id, title, artists_json, retailer, purchase_date,
                        confidence, evidence, source_item_id, receipt_id,
                        order_number, retailer_detected, currency, item_price,
                        shipping_cost, tax_amount, order_total, raw_details_json,
                        created_at, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(release_id) DO UPDATE SET
                        title = excluded.title,
                        artists_json = excluded.artists_json,
                        retailer = excluded.retailer,
                        purchase_date = excluded.purchase_date,
                        confidence = excluded.confidence,
                        evidence = excluded.evidence,
                        source_item_id = excluded.source_item_id,
                        receipt_id = excluded.receipt_id,
                        order_number = excluded.order_number,
                        retailer_detected = excluded.retailer_detected,
                        currency = excluded.currency,
                        item_price = excluded.item_price,
                        shipping_cost = excluded.shipping_cost,
                        tax_amount = excluded.tax_amount,
                        order_total = excluded.order_total,
                        raw_details_json = excluded.raw_details_json,
                        updated_at = excluded.updated_at
                    """,
                    (
                        rid,
                        str(match.get("title") or ""),
                        _dumps(match.get("artists") or []),
                        str(match.get("retailer") or ""),
                        str(match["purchase_date"]),
                        incoming_conf,
                        str(match.get("evidence") or "")[:240],
                        match.get("source_item_id") or source_item_id,
                        match.get("receipt_id"),
                        match.get("order_number"),
                        match.get("retailer_detected"),
                        match.get("currency"),
                        match.get("item_price"),
                        match.get("shipping_cost"),
                        match.get("tax_amount"),
                        match.get("order_total"),
                        raw_details_json,
                        now,
                        now,
                    ),
                )

    def upsert_triage_unmatched(
        self,
        unmatched: list[dict[str, Any]],
        *,
        source_item_id: int | None = None,
        cap: int = 30,
    ) -> None:
        if not unmatched:
            return
        now = utc_now_iso()
        with self.connect() as conn:
            current_count = int(conn.execute("SELECT COUNT(*) FROM triage_unmatched").fetchone()[0])
            if current_count >= cap:
                return
            for item in unmatched:
                if current_count >= cap:
                    break
                label = str(item.get("label") or "").strip()[:160]
                if not label:
                    continue
                purchase_date = item.get("purchase_date")
                dedupe_key = f"{label.lower()}|{purchase_date or ''}"
                raw_cur = item.get("currency")
                currency = (
                    str(raw_cur).strip().upper()
                    if raw_cur and len(str(raw_cur).strip()) == 3
                    else None
                )
                cur = conn.execute(
                    """
                    INSERT OR IGNORE INTO triage_unmatched (
                        dedupe_key, label, purchase_date, evidence, source_item_id,
                        receipt_id, retailer_detected, order_number, expected_ship_date,
                        currency, item_price, shipping_cost, tax_amount, order_total,
                        created_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        dedupe_key,
                        label,
                        purchase_date,
                        str(item.get("evidence") or "")[:240],
                        item.get("source_item_id") or source_item_id,
                        item.get("receipt_id"),
                        _clean_optional_str(item.get("retailer_detected"), 120),
                        _clean_optional_str(item.get("order_number"), 120),
                        _clean_optional_str(item.get("expected_ship_date"), 40),
                        currency,
                        item.get("item_price"),
                        item.get("shipping_cost"),
                        item.get("tax_amount"),
                        item.get("order_total"),
                        now,
                    ),
                )
                if cur.rowcount > 0:
                    current_count += 1

    def list_triage_queue_items(self) -> list[dict[str, Any]]:
        with self.connect() as conn:
            rows = conn.execute(
                """
                SELECT q.*, pr.extracted_json AS extracted_json
                FROM triage_queue_items q
                LEFT JOIN purchase_receipts pr ON pr.id = q.receipt_id
                ORDER BY q.id ASC
                """
            ).fetchall()
        return [dict(r) for r in rows]

    def get_receipt_coverage(self) -> dict[str, int]:
        with self.connect() as conn:
            total_priced = int(conn.execute("SELECT COUNT(*) FROM purchases").fetchone()[0])
            missing_date = int(
                conn.execute(
                    "SELECT COUNT(*) FROM purchases WHERE TRIM(COALESCE(purchase_date, '')) = ''"
                ).fetchone()[0]
            )
            with_receipt = int(
                conn.execute(
                    """
                    SELECT COUNT(DISTINCT rr.release_id)
                    FROM release_receipts rr
                    JOIN purchases p ON p.release_id = rr.release_id
                    """
                ).fetchone()[0]
            )
            no_receipt = int(
                conn.execute(
                    """
                    SELECT COUNT(*)
                    FROM purchases p
                    WHERE p.no_receipt = 1
                      AND NOT EXISTS (
                          SELECT 1 FROM release_receipts rr
                          WHERE rr.release_id = p.release_id
                      )
                    """
                ).fetchone()[0]
            )
            unpriced_missing_receipt = int(
                conn.execute(
                    """
                    SELECT COUNT(DISTINCT r.release_id)
                    FROM releases r
                    WHERE NOT EXISTS (
                        SELECT 1 FROM purchases p WHERE p.release_id = r.release_id
                    )
                    AND NOT EXISTS (
                        SELECT 1 FROM release_receipts rr WHERE rr.release_id = r.release_id
                    )
                    """
                ).fetchone()[0]
            )
        return {
            "total_priced": total_priced,
            "with_receipt": with_receipt,
            "no_receipt": no_receipt,
            "missing_receipt": max(0, total_priced - with_receipt - no_receipt),
            "missing_date": missing_date,
            "unpriced_missing_receipt": unpriced_missing_receipt,
        }

    def get_triage_match(self, release_id: int) -> dict[str, Any] | None:
        with self.connect() as conn:
            row = conn.execute(
                "SELECT * FROM triage_matches WHERE release_id = ?",
                (release_id,),
            ).fetchone()
        return dict(row) if row else None

    def count_receipt_links(self, receipt_id: int) -> int:
        with self.connect() as conn:
            return int(
                conn.execute(
                    """
                    SELECT COUNT(DISTINCT release_id) FROM (
                        SELECT release_id FROM triage_matches WHERE receipt_id = ?
                        UNION
                        SELECT release_id FROM release_receipts WHERE receipt_id = ?
                    )
                    """,
                    (receipt_id, receipt_id),
                ).fetchone()[0]
            )

    def list_triage_matches(self) -> list[dict[str, Any]]:
        with self.connect() as conn:
            rows = conn.execute(
                """
                SELECT tm.*,
                       pr.filename AS receipt_filename,
                       p.release_id AS purchase_release_id,
                       p.purchase_date AS existing_purchase_date,
                       p.price_usd AS existing_price_usd,
                       p.retailer AS existing_retailer
                FROM triage_matches tm
                LEFT JOIN purchase_receipts pr ON pr.id = tm.receipt_id
                LEFT JOIN purchases p ON p.release_id = tm.release_id
                WHERE (
                    tm.receipt_id IS NOT NULL
                    AND NOT EXISTS (
                        SELECT 1 FROM release_receipts rr
                        WHERE rr.release_id = tm.release_id
                          AND rr.receipt_id = tm.receipt_id
                    )
                ) OR (
                    tm.receipt_id IS NULL
                    AND NOT EXISTS (
                        SELECT 1 FROM purchases p2
                        WHERE p2.release_id = tm.release_id
                          AND TRIM(COALESCE(p2.purchase_date, '')) != ''
                    )
                )
                """
            ).fetchall()
        shared_counts: dict[int, int] = {}
        for r in rows:
            if r["receipt_id"] is not None:
                rid_key = int(r["receipt_id"])
                shared_counts[rid_key] = shared_counts.get(rid_key, 0) + 1
        fx_rates = self.get_settings().get("fx_rates", {}) if rows else {}
        items = []
        for r in rows:
            existing_date = str(r["existing_purchase_date"] or "").strip() or None
            existing_price_usd = (
                float(r["existing_price_usd"]) if r["existing_price_usd"] is not None else None
            )
            existing_retailer = (
                str(r["existing_retailer"]) if r["existing_retailer"] is not None else None
            )
            has_purchase = r["purchase_release_id"] is not None
            shared_count = (
                shared_counts.get(int(r["receipt_id"]), 1)
                if r["receipt_id"] is not None
                else 1
            )
            order_total = r["order_total"]
            item_price = r["item_price"]
            raw_amount = (
                order_total
                if (shared_count <= 1 and order_total is not None)
                else (item_price if item_price is not None else order_total)
            )
            cur = str(r["currency"] or "USD").upper()
            rate = float(fx_rates.get(cur, 1.0 if cur == "USD" else 0.0))
            suggested_price_usd = (
                round(float(raw_amount) * rate, 2) if raw_amount is not None and rate > 0 else None
            )
            items.append(
                {
                    "release_id": int(r["release_id"]),
                    "title": r["title"],
                    "artists": _loads(r["artists_json"], []),
                    "retailer": r["retailer"],
                    "purchase_date": r["purchase_date"],
                    "confidence": r["confidence"],
                    "evidence": r["evidence"] or "",
                    "receipt_id": int(r["receipt_id"]) if r["receipt_id"] is not None else None,
                    "receipt_filename": r["receipt_filename"],
                    "receipt_url": (
                        f"/api/receipts/{int(r['receipt_id'])}/file"
                        if r["receipt_id"] is not None
                        else None
                    ),
                    "order_number": r["order_number"],
                    "retailer_detected": r["retailer_detected"],
                    "currency": r["currency"],
                    "item_price": r["item_price"],
                    "shipping_cost": r["shipping_cost"],
                    "tax_amount": r["tax_amount"],
                    "order_total": r["order_total"],
                    "existing_purchase_date": existing_date,
                    "existing_price_usd": existing_price_usd,
                    "existing_retailer": existing_retailer,
                    "already_dated": existing_date is not None,
                    "has_purchase": has_purchase,
                    "suggested_price_usd": suggested_price_usd,
                }
            )
        items.sort(
            key=lambda m: (
                -_TRIAGE_CONFIDENCE_RANK.get(str(m["confidence"]).lower(), 2),
                str(m["title"]).lower(),
            )
        )
        return items

    def list_triage_unmatched(
        self,
        *,
        fx_rates: dict[str, Any] | None = None,
    ) -> list[dict[str, Any]]:
        with self.connect() as conn:
            unmatched_rows = conn.execute(
                """
                SELECT tu.id, tu.label, tu.purchase_date, tu.evidence, tu.receipt_id,
                       pr.filename AS receipt_filename,
                       tu.retailer_detected, tu.order_number, tu.expected_ship_date,
                       tu.currency, tu.item_price, tu.shipping_cost, tu.tax_amount,
                       tu.order_total
                FROM triage_unmatched tu
                LEFT JOIN purchase_receipts pr ON pr.id = tu.receipt_id
                ORDER BY tu.id ASC
                """
            ).fetchall()
            matched_rows = conn.execute(
                """
                SELECT DISTINCT title FROM triage_matches
                WHERE TRIM(COALESCE(title, '')) != ''
                """
            ).fetchall()
            archived_rows = conn.execute(
                """
                SELECT DISTINCT r.title
                FROM release_receipts rr
                JOIN releases r ON r.release_id = rr.release_id
                WHERE TRIM(COALESCE(r.title, '')) != ''
                """
            ).fetchall()
        known_titles = {
            norm
            for row in (*matched_rows, *archived_rows)
            if (norm := _normalize_match_title(str(row["title"])))
        }
        needs_fx = fx_rates is None and any(
            r["order_total"] is not None
            or r["item_price"] is not None
            or r["shipping_cost"] is not None
            or r["tax_amount"] is not None
            for r in unmatched_rows
        )
        effective_fx = self.get_settings().get("fx_rates", {}) if needs_fx else (fx_rates or {})
        out: list[dict[str, Any]] = []
        for r in unmatched_rows:
            if _label_matches_known_title(_normalize_match_title(str(r["label"])), known_titles):
                continue
            receipt_id = int(r["receipt_id"]) if r["receipt_id"] is not None else None
            suggested_usd = _compute_fx_price_usd(
                currency=r["currency"],
                order_total=r["order_total"],
                item_price=r["item_price"],
                shipping_cost=r["shipping_cost"],
                tax_amount=r["tax_amount"],
                fx_rates=effective_fx,
            )
            out.append(
                {
                    "id": int(r["id"]),
                    "label": r["label"],
                    "purchase_date": r["purchase_date"],
                    "evidence": r["evidence"] or "",
                    "receipt_id": receipt_id,
                    "receipt_filename": r["receipt_filename"],
                    "receipt_url": (
                        f"/api/receipts/{receipt_id}/file" if receipt_id is not None else None
                    ),
                    "retailer_detected": r["retailer_detected"],
                    "order_number": r["order_number"],
                    "expected_ship_date": r["expected_ship_date"],
                    "currency": r["currency"],
                    "item_price": r["item_price"],
                    "shipping_cost": r["shipping_cost"],
                    "tax_amount": r["tax_amount"],
                    "order_total": r["order_total"],
                    "suggested_price_usd": suggested_usd,
                }
            )
        return out

    # ── Triage Preorder Drafts ───────────────────────────────────────────────
    @staticmethod
    def _row_to_preorder_draft(
        row: sqlite3.Row,
        active_preorders: list[dict[str, Any]] | None = None,
    ) -> dict[str, Any]:
        raw_rid = row["receipt_id"]
        receipt_id = int(raw_rid) if raw_rid is not None else None
        dup_id: int | None = None
        dup_title: str | None = None
        if active_preorders:
            dup_id, dup_title = _find_duplicate_preorder(
                str(row["title"] or ""),
                row["order_number"],
                active_preorders,
            )
        return {
            "id": int(row["id"]),
            "title": str(row["title"]),
            "retailer": str(row["retailer"] or ""),
            "order_date": row["order_date"],
            "expected_ship_date": row["expected_ship_date"],
            "order_number": row["order_number"],
            "order_type": _clean_order_type(row["order_type"], default="order"),
            "currency": row["currency"],
            "item_price": row["item_price"],
            "shipping_cost": row["shipping_cost"],
            "tax_amount": row["tax_amount"],
            "order_total": row["order_total"],
            "price_usd": row["price_usd"],
            "confidence": str(row["confidence"] or "medium"),
            "evidence": str(row["evidence"] or ""),
            "notes": row["notes"],
            "source_item_id": int(row["source_item_id"])
            if row["source_item_id"] is not None
            else None,
            "receipt_id": receipt_id,
            "receipt_filename": row["receipt_filename"],
            "receipt_url": (
                f"/api/receipts/{receipt_id}/file" if receipt_id is not None else None
            ),
            "duplicate_preorder_id": dup_id,
            "duplicate_preorder_title": dup_title,
            "created_at": str(row["created_at"]),
            "updated_at": str(row["updated_at"]),
        }

    def insert_triage_preorder_drafts(
        self,
        drafts: list[dict[str, Any]],
        *,
        source_item_id: int | None = None,
    ) -> list[dict[str, Any]]:
        if not drafts:
            return []
        now = utc_now_iso()
        inserted_ids: list[int] = []
        with self.connect() as conn:
            for item in drafts:
                title = str(item.get("title") or "").strip()[:300]
                if not title:
                    continue
                conf = str(item.get("confidence") or "medium").lower()
                if conf not in _TRIAGE_CONFIDENCE_RANK:
                    conf = "medium"
                raw_details = item.get("raw_details")
                raw_details_json = (
                    _dumps(raw_details)
                    if isinstance(raw_details, dict)
                    else (str(raw_details) if raw_details else None)
                )
                cur_code = _clean_currency_code(item.get("currency"))
                cur = conn.execute(
                    """
                    INSERT INTO triage_preorder_drafts (
                        title, retailer, order_date, expected_ship_date, order_number,
                        order_type, currency, item_price, shipping_cost, tax_amount, order_total,
                        price_usd, confidence, evidence, notes, source_item_id,
                        receipt_id, raw_details_json, created_at, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        title,
                        str(item.get("retailer") or "").strip()[:200],
                        _clean_optional_str(item.get("order_date"), 32),
                        _clean_optional_str(item.get("expected_ship_date"), 40),
                        _clean_optional_str(item.get("order_number"), 120),
                        _clean_order_type(item.get("order_type"), default="order"),
                        cur_code,
                        _clean_non_neg_money(item.get("item_price"), "item_price"),
                        _clean_non_neg_money(item.get("shipping_cost"), "shipping_cost"),
                        _clean_non_neg_money(item.get("tax_amount"), "tax_amount"),
                        _clean_non_neg_money(item.get("order_total"), "order_total"),
                        _clean_non_neg_money(item.get("price_usd"), "price_usd"),
                        conf,
                        str(item.get("evidence") or "").strip()[:240],
                        _clean_optional_str(item.get("notes"), 1000),
                        item.get("source_item_id") or source_item_id,
                        int(item["receipt_id"]) if item.get("receipt_id") is not None else None,
                        raw_details_json,
                        now,
                        now,
                    ),
                )
                inserted_ids.append(int(cur.lastrowid))
            if not inserted_ids:
                return []
            placeholders = ",".join("?" for _ in inserted_ids)
            rows = conn.execute(
                f"""
                SELECT d.*, pr.filename AS receipt_filename
                FROM triage_preorder_drafts d
                LEFT JOIN purchase_receipts pr ON pr.id = d.receipt_id
                WHERE d.id IN ({placeholders})
                ORDER BY d.id ASC
                """,
                inserted_ids,
            ).fetchall()
            active_rows = conn.execute(
                "SELECT id, title, order_number FROM preorders WHERE status != 'arrived'"
            ).fetchall()
        active_pos = [dict(r) for r in active_rows]
        return [self._row_to_preorder_draft(r, active_pos) for r in rows]

    def list_triage_preorder_drafts(self) -> list[dict[str, Any]]:
        with self.connect() as conn:
            rows = conn.execute(
                """
                SELECT d.*, pr.filename AS receipt_filename
                FROM triage_preorder_drafts d
                LEFT JOIN purchase_receipts pr ON pr.id = d.receipt_id
                ORDER BY d.id ASC
                """
            ).fetchall()
            active_rows = conn.execute(
                "SELECT id, title, order_number FROM preorders WHERE status != 'arrived'"
            ).fetchall()
        active_pos = [dict(r) for r in active_rows]
        return [self._row_to_preorder_draft(r, active_pos) for r in rows]

    def get_triage_preorder_draft(self, draft_id: int) -> dict[str, Any] | None:
        with self.connect() as conn:
            row = conn.execute(
                """
                SELECT d.*, pr.filename AS receipt_filename
                FROM triage_preorder_drafts d
                LEFT JOIN purchase_receipts pr ON pr.id = d.receipt_id
                WHERE d.id = ?
                """,
                (draft_id,),
            ).fetchone()
            if not row:
                return None
            active_rows = conn.execute(
                "SELECT id, title, order_number FROM preorders WHERE status != 'arrived'"
            ).fetchall()
        return self._row_to_preorder_draft(row, [dict(r) for r in active_rows])

    def update_triage_preorder_draft(self, draft_id: int, updates: dict[str, Any]) -> bool:
        allowed = {
            "title",
            "retailer",
            "order_date",
            "expected_ship_date",
            "order_number",
            "order_type",
            "currency",
            "item_price",
            "shipping_cost",
            "tax_amount",
            "order_total",
            "price_usd",
            "confidence",
            "evidence",
            "notes",
        }
        cleaned: dict[str, Any] = {}
        for k, v in updates.items():
            if k not in allowed:
                continue
            if k == "title":
                text = str(v or "").strip()[:300]
                if not text:
                    raise ValueError("title cannot be empty")
                cleaned[k] = text
            elif k == "retailer":
                cleaned[k] = str(v or "").strip()[:200]
            elif k == "order_date":
                cleaned[k] = _clean_optional_str(v, 32)
            elif k == "expected_ship_date":
                cleaned[k] = _clean_optional_str(v, 40)
            elif k == "order_number":
                cleaned[k] = _clean_optional_str(v, 120)
            elif k == "order_type":
                if v is not None:
                    cleaned[k] = _clean_order_type(v, default="order")
            elif k == "currency":
                cleaned[k] = _clean_currency_code(v)
            elif k in ("item_price", "shipping_cost", "tax_amount", "order_total", "price_usd"):
                cleaned[k] = _clean_non_neg_money(v, k)
            elif k == "confidence":
                conf = str(v or "medium").strip().lower()
                if conf not in _TRIAGE_CONFIDENCE_RANK:
                    raise ValueError(f"Invalid confidence: {conf}")
                cleaned[k] = conf
            elif k == "evidence":
                cleaned[k] = str(v or "").strip()[:240]
            elif k == "notes":
                cleaned[k] = _clean_optional_str(v, 1000)

        now = utc_now_iso()
        with self.connect() as conn:
            existing = conn.execute(
                "SELECT id FROM triage_preorder_drafts WHERE id = ?", (draft_id,)
            ).fetchone()
            if not existing:
                return False
            if cleaned:
                set_clauses = [f"{col} = ?" for col in cleaned]
                set_clauses.append("updated_at = ?")
                conn.execute(
                    f"UPDATE triage_preorder_drafts SET {', '.join(set_clauses)} WHERE id = ?",
                    [*cleaned.values(), now, draft_id],
                )
        return True

    def create_manual_triage_preorder_draft(
        self,
        *,
        receipt_id: int | None = None,
        source_item_id: int | None = None,
        title: str | None = None,
        retailer: str | None = None,
        order_date: str | None = None,
        expected_ship_date: str | None = None,
        order_number: str | None = None,
        order_type: str | None = None,
        currency: str | None = None,
        item_price: float | None = None,
        shipping_cost: float | None = None,
        tax_amount: float | None = None,
        order_total: float | None = None,
        price_usd: float | None = None,
        notes: str | None = None,
    ) -> dict[str, Any]:
        now = utc_now_iso()
        with self.connect() as conn:
            sibling: sqlite3.Row | None = None
            if receipt_id is not None:
                rc = conn.execute(
                    "SELECT id FROM purchase_receipts WHERE id = ?", (int(receipt_id),)
                ).fetchone()
                if not rc:
                    raise LookupError(f"Receipt {receipt_id} not found")
                sibling = conn.execute(
                    "SELECT * FROM triage_preorder_drafts WHERE receipt_id = ? "
                    "ORDER BY id ASC LIMIT 1",
                    (int(receipt_id),),
                ).fetchone()

            resolved_title = (str(title or "").strip()[:300]) or "New Order Item"
            if retailer is not None:
                resolved_retailer = str(retailer).strip()[:200]
            elif sibling is not None:
                resolved_retailer = str(sibling["retailer"] or "").strip()[:200]
            else:
                resolved_retailer = ""

            def _inherit_opt(value: Any, col: str) -> Any:
                if value is not None:
                    return value
                return sibling[col] if sibling is not None else None

            resolved_order_date = _clean_optional_str(
                _inherit_opt(order_date, "order_date"), 32
            )
            resolved_expected_ship = _clean_optional_str(
                _inherit_opt(expected_ship_date, "expected_ship_date"), 40
            )
            resolved_order_number = _clean_optional_str(
                _inherit_opt(order_number, "order_number"), 120
            )
            resolved_order_type = _clean_order_type(
                _inherit_opt(order_type, "order_type"), default="order"
            )
            resolved_currency = _clean_currency_code(_inherit_opt(currency, "currency"))
            resolved_item_price = _clean_non_neg_money(item_price, "item_price")
            resolved_shipping_cost = _clean_non_neg_money(shipping_cost, "shipping_cost")
            resolved_tax_amount = _clean_non_neg_money(tax_amount, "tax_amount")
            resolved_order_total = _clean_non_neg_money(
                _inherit_opt(order_total, "order_total"), "order_total"
            )
            resolved_price_usd = _clean_non_neg_money(price_usd, "price_usd")
            resolved_notes = _clean_optional_str(_inherit_opt(notes, "notes"), 1000)
            resolved_source_item_id = (
                int(source_item_id)
                if source_item_id is not None
                else (
                    int(sibling["source_item_id"])
                    if sibling is not None and sibling["source_item_id"] is not None
                    else None
                )
            )
            cur = conn.execute(
                """
                INSERT INTO triage_preorder_drafts (
                    title, retailer, order_date, expected_ship_date, order_number,
                    order_type, currency, item_price, shipping_cost, tax_amount, order_total,
                    price_usd, confidence, evidence, notes, source_item_id,
                    receipt_id, raw_details_json, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'medium', ?, ?, ?, ?, NULL, ?, ?)
                """,
                (
                    resolved_title,
                    resolved_retailer,
                    resolved_order_date,
                    resolved_expected_ship,
                    resolved_order_number,
                    resolved_order_type,
                    resolved_currency,
                    resolved_item_price,
                    resolved_shipping_cost,
                    resolved_tax_amount,
                    resolved_order_total,
                    resolved_price_usd,
                    "Manually added from receipt",
                    resolved_notes,
                    resolved_source_item_id,
                    int(receipt_id) if receipt_id is not None else None,
                    now,
                    now,
                ),
            )
            new_id = int(cur.lastrowid)
            row = conn.execute(
                """
                SELECT d.*, pr.filename AS receipt_filename
                FROM triage_preorder_drafts d
                LEFT JOIN purchase_receipts pr ON pr.id = d.receipt_id
                WHERE d.id = ?
                """,
                (new_id,),
            ).fetchone()
            active_rows = conn.execute(
                "SELECT id, title, order_number FROM preorders WHERE status != 'arrived'"
            ).fetchall()
        return self._row_to_preorder_draft(row, [dict(r) for r in active_rows])

    def split_triage_preorder_draft(
        self,
        draft_id: int,
        *,
        count: int = 2,
        overrides: dict[str, Any] | None = None,
    ) -> list[dict[str, Any]] | None:
        if count < 2 or count > 10:
            raise ValueError("count must be between 2 and 10")
        allowed_overrides = {
            "title",
            "retailer",
            "order_date",
            "expected_ship_date",
            "order_type",
            "price_usd",
        }
        cleaned: dict[str, Any] = {}
        for k, v in (overrides or {}).items():
            if k not in allowed_overrides:
                continue
            if k == "title":
                text = str(v or "").strip()[:300]
                if not text:
                    raise ValueError("title cannot be empty")
                cleaned[k] = text
            elif k == "retailer":
                cleaned[k] = str(v or "").strip()[:200]
            elif k == "order_date":
                cleaned[k] = _clean_optional_str(v, 32)
            elif k == "expected_ship_date":
                cleaned[k] = _clean_optional_str(v, 40)
            elif k == "order_type":
                if v is not None:
                    cleaned[k] = _clean_order_type(v, default="order")
            elif k == "price_usd":
                cleaned[k] = _clean_non_neg_money(v, "price_usd")

        now = utc_now_iso()
        with self.connect() as conn:
            row = conn.execute(
                "SELECT * FROM triage_preorder_drafts WHERE id = ?", (draft_id,)
            ).fetchone()
            if not row:
                return None

            base_title = str(cleaned.get("title", row["title"]) or "").strip()[:300]
            if not base_title:
                raise ValueError("title cannot be empty")
            base_retailer = str(
                cleaned["retailer"] if "retailer" in cleaned else (row["retailer"] or "")
            ).strip()[:200]
            base_order_date = (
                cleaned["order_date"] if "order_date" in cleaned else row["order_date"]
            )
            base_expected_ship = (
                cleaned["expected_ship_date"]
                if "expected_ship_date" in cleaned
                else row["expected_ship_date"]
            )
            base_order_type = (
                cleaned["order_type"]
                if "order_type" in cleaned
                else _clean_order_type(row["order_type"], default="order")
            )
            base_price_usd = (
                cleaned["price_usd"] if "price_usd" in cleaned else row["price_usd"]
            )
            base_item_price = row["item_price"]
            base_shipping_cost = row["shipping_cost"]
            base_tax_amount = row["tax_amount"]
            receipt_id = int(row["receipt_id"]) if row["receipt_id"] is not None else None

            order_total = row["order_total"]
            if order_total is None:
                is_sole = receipt_id is None
                if receipt_id is not None:
                    cnt_row = conn.execute(
                        "SELECT COUNT(*) AS cnt FROM triage_preorder_drafts WHERE receipt_id = ?",
                        (receipt_id,),
                    ).fetchone()
                    is_sole = int(cnt_row["cnt"]) == 1
                if is_sole and any(
                    v is not None
                    for v in (base_item_price, base_shipping_cost, base_tax_amount)
                ):
                    order_total = round(
                        float(base_item_price or 0.0)
                        + float(base_shipping_cost or 0.0)
                        + float(base_tax_amount or 0.0),
                        2,
                    )

            price_shares: list[float | None] = (
                _split_cents(float(base_price_usd), count)
                if base_price_usd is not None
                else [None] * count
            )
            item_shares: list[float | None] = (
                _split_cents(float(base_item_price), count)
                if base_item_price is not None
                else [None] * count
            )
            ship_shares: list[float | None] = (
                _split_cents(float(base_shipping_cost), count)
                if base_shipping_cost is not None
                else [None] * count
            )
            tax_shares: list[float | None] = (
                _split_cents(float(base_tax_amount), count)
                if base_tax_amount is not None
                else [None] * count
            )

            conn.execute(
                """
                UPDATE triage_preorder_drafts
                SET title = ?,
                    retailer = ?,
                    order_date = ?,
                    expected_ship_date = ?,
                    order_type = ?,
                    item_price = ?,
                    shipping_cost = ?,
                    tax_amount = ?,
                    order_total = ?,
                    price_usd = ?,
                    updated_at = ?
                WHERE id = ?
                """,
                (
                    base_title,
                    base_retailer,
                    base_order_date,
                    base_expected_ship,
                    base_order_type,
                    item_shares[0],
                    ship_shares[0],
                    tax_shares[0],
                    order_total,
                    price_shares[0],
                    now,
                    draft_id,
                ),
            )

            affected_ids = [draft_id]
            for i in range(2, count + 1):
                idx = i - 1
                sibling_title = f"{base_title[:294]} ({i})"
                cur = conn.execute(
                    """
                    INSERT INTO triage_preorder_drafts (
                        title, retailer, order_date, expected_ship_date, order_number,
                        order_type, currency, item_price, shipping_cost, tax_amount, order_total,
                        price_usd, confidence, evidence, notes, source_item_id,
                        receipt_id, raw_details_json, created_at, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)
                    """,
                    (
                        sibling_title,
                        base_retailer,
                        base_order_date,
                        base_expected_ship,
                        row["order_number"],
                        base_order_type,
                        row["currency"],
                        item_shares[idx],
                        ship_shares[idx],
                        tax_shares[idx],
                        order_total,
                        price_shares[idx],
                        str(row["confidence"] or "medium"),
                        str(row["evidence"] or ""),
                        row["notes"],
                        row["source_item_id"],
                        receipt_id,
                        now,
                        now,
                    ),
                )
                affected_ids.append(int(cur.lastrowid))

            placeholders = ",".join("?" for _ in affected_ids)
            rows = conn.execute(
                f"""
                SELECT d.*, pr.filename AS receipt_filename
                FROM triage_preorder_drafts d
                LEFT JOIN purchase_receipts pr ON pr.id = d.receipt_id
                WHERE d.id IN ({placeholders})
                ORDER BY d.id ASC
                """,
                affected_ids,
            ).fetchall()
            active_rows = conn.execute(
                "SELECT id, title, order_number FROM preorders WHERE status != 'arrived'"
            ).fetchall()
        active_pos = [dict(r) for r in active_rows]
        return [self._row_to_preorder_draft(r, active_pos) for r in rows]

    def delete_triage_preorder_draft(self, draft_id: int) -> tuple[bool, str | None]:
        with self.connect() as conn:
            row = conn.execute(
                "SELECT receipt_id FROM triage_preorder_drafts WHERE id = ?", (draft_id,)
            ).fetchone()
            if not row:
                return False, None
            receipt_id = int(row["receipt_id"]) if row["receipt_id"] is not None else None
            conn.execute("DELETE FROM triage_preorder_drafts WHERE id = ?", (draft_id,))
            orphan_filename: str | None = None
            if receipt_id is not None:
                orphans = self._cleanup_orphan_receipts(conn, [receipt_id])
                orphan_filename = orphans[0] if orphans else None
        return True, orphan_filename

    def promote_unmatched_to_preorder_draft(
        self,
        unmatched_id: int,
        fx_rates: dict[str, Any] | None = None,
    ) -> dict[str, Any] | None:
        now = utc_now_iso()
        with self.connect() as conn:
            u_row = conn.execute(
                "SELECT * FROM triage_unmatched WHERE id = ?", (unmatched_id,)
            ).fetchone()
            if not u_row:
                return None
            order_total = u_row["order_total"]
            item_price = u_row["item_price"]
            shipping_cost = u_row["shipping_cost"]
            tax_amount = u_row["tax_amount"]
            currency = u_row["currency"]
            price_usd = _compute_fx_price_usd(
                currency=currency,
                order_total=order_total,
                item_price=item_price,
                shipping_cost=shipping_cost,
                tax_amount=tax_amount,
                fx_rates=fx_rates,
            )
            landed_orig = (
                order_total
                if order_total is not None
                else (
                    float(item_price or 0.0)
                    + float(shipping_cost or 0.0)
                    + float(tax_amount or 0.0)
                    if any(v is not None for v in (item_price, shipping_cost, tax_amount))
                    else None
                )
            )
            notes = build_order_notes(
                order_number=u_row["order_number"],
                amount=landed_orig,
                currency=currency,
            )
            cur = conn.execute(
                """
                INSERT INTO triage_preorder_drafts (
                    title, retailer, order_date, expected_ship_date, order_number,
                    order_type, currency, item_price, shipping_cost, tax_amount, order_total,
                    price_usd, confidence, evidence, notes, source_item_id,
                    receipt_id, raw_details_json, created_at, updated_at
                ) VALUES (
                    ?, ?, ?, ?, ?, 'order', ?, ?, ?, ?, ?, ?, 'medium', ?, ?, ?, ?, NULL, ?, ?
                )
                """,
                (
                    str(u_row["label"]).strip()[:300],
                    str(u_row["retailer_detected"] or "").strip()[:200],
                    u_row["purchase_date"],
                    u_row["expected_ship_date"],
                    u_row["order_number"],
                    currency,
                    item_price,
                    shipping_cost,
                    tax_amount,
                    order_total,
                    price_usd,
                    str(u_row["evidence"] or "")[:240],
                    notes,
                    u_row["source_item_id"],
                    u_row["receipt_id"],
                    now,
                    now,
                ),
            )
            new_id = int(cur.lastrowid)
            conn.execute("DELETE FROM triage_unmatched WHERE id = ?", (unmatched_id,))
            d_row = conn.execute(
                """
                SELECT d.*, pr.filename AS receipt_filename
                FROM triage_preorder_drafts d
                LEFT JOIN purchase_receipts pr ON pr.id = d.receipt_id
                WHERE d.id = ?
                """,
                (new_id,),
            ).fetchone()
            active_rows = conn.execute(
                "SELECT id, title, order_number FROM preorders WHERE status != 'arrived'"
            ).fetchall()
        return self._row_to_preorder_draft(d_row, [dict(r) for r in active_rows])

    def create_manual_triage_match(
        self,
        release_id: int,
        receipt_id: int,
        *,
        purchase_date: str,
        order_number: str | None = None,
        retailer_detected: str | None = None,
        currency: str | None = None,
        item_price: float | None = None,
        shipping_cost: float | None = None,
        tax_amount: float | None = None,
        order_total: float | None = None,
        evidence: str = "Manually linked to receipt",
    ) -> None:
        release = self.get_release_by_id(release_id)
        if not release:
            raise LookupError(f"Release {release_id} not found in collection")
        purchase = self.get_purchase(release_id)
        receipt = self.get_purchase_receipt(receipt_id)
        if not receipt:
            raise LookupError(f"Receipt {receipt_id} not found")

        cleaned = _clean_receipt_updates(
            {
                "purchase_date": purchase_date,
                "order_number": order_number,
                "retailer_detected": retailer_detected,
                "currency": currency,
                "item_price": item_price,
                "shipping_cost": shipping_cost,
                "tax_amount": tax_amount,
                "order_total": order_total,
                "evidence": evidence,
            },
            require_date=True,
        )
        retailer_label = (
            str(purchase.get("retailer") or "")
            if purchase
            else str(cleaned.get("retailer_detected") or "")
        )
        now = utc_now_iso()
        with self.connect() as conn:
            q_row = conn.execute(
                "SELECT id FROM triage_queue_items WHERE receipt_id = ? ORDER BY id DESC LIMIT 1",
                (receipt_id,),
            ).fetchone()
            source_item_id = int(q_row["id"]) if q_row else None
            conn.execute(
                """
                INSERT INTO triage_matches (
                    release_id, title, artists_json, retailer, purchase_date,
                    confidence, evidence, source_item_id, receipt_id,
                    order_number, retailer_detected, currency, item_price,
                    shipping_cost, tax_amount, order_total, raw_details_json,
                    created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, 'high', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)
                ON CONFLICT(release_id) DO UPDATE SET
                    title = excluded.title,
                    artists_json = excluded.artists_json,
                    retailer = excluded.retailer,
                    purchase_date = excluded.purchase_date,
                    confidence = 'high',
                    evidence = excluded.evidence,
                    source_item_id = excluded.source_item_id,
                    receipt_id = excluded.receipt_id,
                    order_number = excluded.order_number,
                    retailer_detected = excluded.retailer_detected,
                    currency = excluded.currency,
                    item_price = excluded.item_price,
                    shipping_cost = excluded.shipping_cost,
                    tax_amount = excluded.tax_amount,
                    order_total = excluded.order_total,
                    updated_at = excluded.updated_at
                """,
                (
                    release_id,
                    str(release.get("title") or ""),
                    _dumps(release.get("artists") or []),
                    retailer_label,
                    cleaned["purchase_date"],
                    cleaned.get("evidence") or "Manually linked to receipt",
                    source_item_id,
                    receipt_id,
                    cleaned.get("order_number"),
                    cleaned.get("retailer_detected"),
                    cleaned.get("currency"),
                    cleaned.get("item_price"),
                    cleaned.get("shipping_cost"),
                    cleaned.get("tax_amount"),
                    cleaned.get("order_total"),
                    now,
                    now,
                ),
            )

    def update_triage_match(self, release_id: int, updates: dict[str, Any]) -> bool:
        cleaned = _clean_receipt_updates(updates, require_date=True)
        now = utc_now_iso()
        with self.connect() as conn:
            existing = conn.execute(
                "SELECT release_id FROM triage_matches WHERE release_id = ?", (release_id,)
            ).fetchone()
            if not existing:
                return False
            if cleaned:
                set_clauses = [f"{col} = ?" for col in cleaned]
                set_clauses.append("updated_at = ?")
                params = [*cleaned.values(), now, release_id]
                conn.execute(
                    f"UPDATE triage_matches SET {', '.join(set_clauses)} WHERE release_id = ?",
                    params,
                )
        return True

    def delete_triage_match(self, release_id: int) -> bool:
        with self.connect() as conn:
            cur = conn.execute("DELETE FROM triage_matches WHERE release_id = ?", (release_id,))
        return cur.rowcount > 0

    def prune_completed_preorder_queue_items(self) -> list[str]:
        with self.connect() as conn:
            rows = conn.execute(
                """
                SELECT q.id, q.receipt_id
                FROM triage_queue_items q
                WHERE q.scope = 'new_preorders'
                  AND q.status = 'done'
                  AND NOT EXISTS (
                      SELECT 1 FROM triage_preorder_drafts d
                      WHERE d.source_item_id = q.id
                         OR (q.receipt_id IS NOT NULL AND d.receipt_id = q.receipt_id)
                  )
                """
            ).fetchall()
            if not rows:
                return []
            item_ids = [int(r["id"]) for r in rows]
            receipt_ids = [int(r["receipt_id"]) for r in rows if r["receipt_id"] is not None]
            placeholders = ",".join("?" for _ in item_ids)
            conn.execute(
                f"DELETE FROM triage_queue_items WHERE id IN ({placeholders})",
                item_ids,
            )
            if receipt_ids:
                return self._cleanup_orphan_receipts(conn, receipt_ids)
            return []

    def clear_triage_queue(self) -> list[str]:
        with self.connect() as conn:
            conn.execute("DELETE FROM triage_queue_items")
            conn.execute("DELETE FROM triage_matches")
            conn.execute("DELETE FROM triage_unmatched")
            conn.execute("DELETE FROM triage_preorder_drafts")
            return self._cleanup_orphan_receipts(conn)

    def recover_interrupted_triage_items(self) -> list[dict[str, Any]]:
        now = utc_now_iso()
        with self.connect() as conn:
            rows = conn.execute(
                "SELECT * FROM triage_queue_items WHERE status = 'scanning' ORDER BY id ASC"
            ).fetchall()
            for row in rows:
                item_id = int(row["id"])
                raw_path = row["file_path"]
                if raw_path and Path(str(raw_path)).is_file():
                    conn.execute(
                        "UPDATE triage_queue_items SET status = 'queued', updated_at = ? "
                        "WHERE id = ?",
                        (now, item_id),
                    )
                else:
                    conn.execute(
                        """
                        UPDATE triage_queue_items
                        SET status = 'error',
                            file_path = NULL,
                            error_message = 'Interrupted by server restart',
                            updated_at = ?
                        WHERE id = ?
                        """,
                        (now, item_id),
                    )
            queued = conn.execute(
                "SELECT * FROM triage_queue_items WHERE status = 'queued' ORDER BY id ASC"
            ).fetchall()
        return [dict(r) for r in queued]

    # ── Release Series / Franchise Tags ──────────────────────────────────────
    @staticmethod
    def _clean_series_fields(
        series_name: str | None,
        media_type: str = "other",
        source: str = "manual",
        confidence: str = "high",
    ) -> tuple[str | None, str, str, str]:
        cleaned_name = str(series_name).strip()[:120] if series_name is not None else ""
        norm_name = cleaned_name or None
        valid_media = {"anime", "game", "movie", "tv", "other"}
        norm_media = media_type.strip().lower() if isinstance(media_type, str) else "other"
        if norm_media not in valid_media:
            norm_media = "other"
        norm_source = source if source in {"ai", "manual"} else "manual"
        norm_conf = confidence if confidence in {"high", "medium", "low"} else "high"
        return norm_name, norm_media, norm_source, norm_conf

    def list_release_series(self) -> dict[int, dict[str, Any]]:
        with self.connect() as conn:
            rows = conn.execute("SELECT * FROM release_series").fetchall()
        return {int(row["release_id"]): dict(row) for row in rows}

    def get_release_series(self, release_id: int) -> dict[str, Any] | None:
        with self.connect() as conn:
            row = conn.execute(
                "SELECT * FROM release_series WHERE release_id = ?", (release_id,)
            ).fetchone()
        return dict(row) if row else None

    def upsert_release_series(
        self,
        release_id: int,
        *,
        series_name: str | None,
        media_type: str = "other",
        source: str = "manual",
        confidence: str = "high",
    ) -> dict[str, Any]:
        norm_name, norm_media, norm_source, norm_conf = self._clean_series_fields(
            series_name, media_type=media_type, source=source, confidence=confidence
        )
        now = utc_now_iso()
        with self.connect() as conn:
            conn.execute(
                """
                INSERT INTO release_series (
                    release_id, series_name, media_type, source, confidence, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?)
                ON CONFLICT(release_id) DO UPDATE SET
                    series_name = excluded.series_name,
                    media_type = excluded.media_type,
                    source = excluded.source,
                    confidence = excluded.confidence,
                    updated_at = excluded.updated_at
                """,
                (release_id, norm_name, norm_media, norm_source, norm_conf, now),
            )
            row = conn.execute(
                "SELECT * FROM release_series WHERE release_id = ?", (release_id,)
            ).fetchone()
        return dict(row)

    def bulk_upsert_ai_series(
        self,
        entries: list[dict[str, Any]],
        *,
        overwrite_ai: bool = False,
    ) -> tuple[int, int]:
        now = utc_now_iso()
        tagged_count = 0
        standalone_count = 0
        with self.connect() as conn:
            existing = {
                int(r["release_id"]): str(r["source"])
                for r in conn.execute("SELECT release_id, source FROM release_series").fetchall()
            }
            for entry in entries:
                rid = int(entry["release_id"])
                if rid in existing:
                    if existing[rid] == "manual" or not overwrite_ai:
                        continue
                norm_name, norm_media, _src, norm_conf = self._clean_series_fields(
                    entry.get("series_name"),
                    media_type=str(entry.get("media_type") or "other"),
                    source="ai",
                    confidence=str(entry.get("confidence") or "medium"),
                )
                conn.execute(
                    """
                    INSERT INTO release_series (
                        release_id, series_name, media_type, source, confidence, updated_at
                    ) VALUES (?, ?, ?, 'ai', ?, ?)
                    ON CONFLICT(release_id) DO UPDATE SET
                        series_name = excluded.series_name,
                        media_type = excluded.media_type,
                        source = 'ai',
                        confidence = excluded.confidence,
                        updated_at = excluded.updated_at
                    """,
                    (rid, norm_name, norm_media, norm_conf, now),
                )
                existing[rid] = "ai"
                if norm_name:
                    tagged_count += 1
                else:
                    standalone_count += 1
        return tagged_count, standalone_count

    def rename_or_merge_series(
        self,
        old_name: str,
        new_name: str,
        *,
        media_type: str | None = None,
    ) -> int:
        old_clean = old_name.strip()
        if not old_clean:
            return 0
        new_clean = new_name.strip()[:120]
        now = utc_now_iso()
        valid_media = {"anime", "game", "movie", "tv", "other"}
        norm_media = (
            media_type.strip().lower()
            if isinstance(media_type, str) and media_type.strip().lower() in valid_media
            else None
        )
        with self.connect() as conn:
            if not new_clean:
                cur = conn.execute(
                    """
                    UPDATE release_series
                    SET series_name = NULL,
                        source = 'manual',
                        confidence = 'high',
                        updated_at = ?
                    WHERE series_name IS NOT NULL
                      AND LOWER(TRIM(series_name)) = LOWER(?)
                    """,
                    (now, old_clean),
                )
            elif norm_media is not None:
                cur = conn.execute(
                    """
                    UPDATE release_series
                    SET series_name = ?,
                        media_type = ?,
                        source = 'manual',
                        confidence = 'high',
                        updated_at = ?
                    WHERE series_name IS NOT NULL
                      AND LOWER(TRIM(series_name)) = LOWER(?)
                    """,
                    (new_clean, norm_media, now, old_clean),
                )
            else:
                cur = conn.execute(
                    """
                    UPDATE release_series
                    SET series_name = ?,
                        source = 'manual',
                        confidence = 'high',
                        updated_at = ?
                    WHERE series_name IS NOT NULL
                      AND LOWER(TRIM(series_name)) = LOWER(?)
                    """,
                    (new_clean, now, old_clean),
                )
            return int(cur.rowcount)

    def list_distinct_series(self) -> list[dict[str, Any]]:
        with self.connect() as conn:
            rows = conn.execute(
                """
                SELECT
                    rs.series_name AS name,
                    rs.media_type AS media_type,
                    rs.source AS source
                FROM release_series rs
                INNER JOIN (SELECT DISTINCT release_id FROM releases) rel
                    ON rel.release_id = rs.release_id
                WHERE rs.series_name IS NOT NULL AND TRIM(rs.series_name) != ''
                """
            ).fetchall()
        grouped: dict[str, dict[str, Any]] = {}
        for row in rows:
            name = str(row["name"]).strip()
            if not name:
                continue
            bucket = grouped.get(name)
            if bucket is None:
                bucket = {
                    "name": name,
                    "media_counts": {},
                    "count": 0,
                    "manual_count": 0,
                }
                grouped[name] = bucket
            bucket["count"] += 1
            if str(row["source"]) == "manual":
                bucket["manual_count"] += 1
            mtype = str(row["media_type"] or "other")
            bucket["media_counts"][mtype] = bucket["media_counts"].get(mtype, 0) + 1
        result: list[dict[str, Any]] = []
        for bucket in grouped.values():
            dominant_media = max(
                bucket["media_counts"].items(),
                key=lambda kv: (kv[1], kv[0] != "other"),
            )[0]
            result.append(
                {
                    "name": bucket["name"],
                    "media_type": dominant_media,
                    "count": bucket["count"],
                    "manual_count": bucket["manual_count"],
                }
            )
        result.sort(key=lambda item: (-item["count"], item["name"].lower()))
        return result

    def get_release_track_previews(self, release_id: int) -> dict[int, dict[str, Any]]:
        with self.connect() as conn:
            rows = conn.execute(
                """
                SELECT release_id, track_index, position, track_title, preview_url,
                       itunes_track_id, matched_title, matched_artist, match_score, updated_at
                FROM track_previews
                WHERE release_id = ?
                ORDER BY track_index ASC
                """,
                (int(release_id),),
            ).fetchall()
        return {int(row["track_index"]): dict(row) for row in rows}

    def list_all_track_previews(self) -> dict[int, dict[int, dict[str, Any]]]:
        with self.connect() as conn:
            rows = conn.execute(
                """
                SELECT release_id, track_index, position, track_title, preview_url,
                       itunes_track_id, matched_title, matched_artist, match_score, updated_at
                FROM track_previews
                ORDER BY release_id ASC, track_index ASC
                """
            ).fetchall()
        out: dict[int, dict[int, dict[str, Any]]] = {}
        for row in rows:
            rid = int(row["release_id"])
            out.setdefault(rid, {})[int(row["track_index"])] = dict(row)
        return out

    def get_release_preview_meta(self, release_id: int) -> dict[str, Any] | None:
        with self.connect() as conn:
            row = conn.execute(
                """
                SELECT release_id, status, provider, itunes_collection_id,
                       itunes_collection_name, storefront, matched_tracks,
                       total_tracks, manual, external_listen_url,
                       external_listen_label, checked_at
                FROM release_preview_meta
                WHERE release_id = ?
                """,
                (int(release_id),),
            ).fetchone()
        if row is None:
            return None
        item = dict(row)
        item["manual"] = bool(item.get("manual"))
        return item

    def list_release_preview_meta(self) -> dict[int, dict[str, Any]]:
        with self.connect() as conn:
            rows = conn.execute(
                """
                SELECT release_id, status, provider, itunes_collection_id,
                       itunes_collection_name, storefront, matched_tracks,
                       total_tracks, manual, external_listen_url,
                       external_listen_label, checked_at
                FROM release_preview_meta
                """
            ).fetchall()
        out: dict[int, dict[str, Any]] = {}
        for row in rows:
            item = dict(row)
            item["manual"] = bool(item.get("manual"))
            out[int(row["release_id"])] = item
        return out

    def replace_release_track_previews(
        self,
        release_id: int,
        meta: dict[str, Any],
        tracks: list[dict[str, Any]],
    ) -> None:
        rid = int(release_id)
        now = str(meta.get("checked_at") or utc_now_iso())
        has_ext_url = "external_listen_url" in meta
        has_ext_label = "external_listen_label" in meta
        with self.connect() as conn:
            if not (has_ext_url and has_ext_label):
                prev = conn.execute(
                    """
                    SELECT external_listen_url, external_listen_label
                    FROM release_preview_meta
                    WHERE release_id = ?
                    """,
                    (rid,),
                ).fetchone()
                raw_ext_url = (
                    meta["external_listen_url"]
                    if has_ext_url
                    else (prev["external_listen_url"] if prev else None)
                )
                raw_ext_label = (
                    meta["external_listen_label"]
                    if has_ext_label
                    else (prev["external_listen_label"] if prev else None)
                )
            else:
                raw_ext_url = meta["external_listen_url"]
                raw_ext_label = meta["external_listen_label"]
            ext_url = (str(raw_ext_url).strip() or None) if raw_ext_url is not None else None
            ext_label = (
                (str(raw_ext_label).strip() or None) if raw_ext_label is not None else None
            )
            conn.execute("DELETE FROM track_previews WHERE release_id = ?", (rid,))
            for tr in tracks:
                conn.execute(
                    """
                    INSERT INTO track_previews (
                        release_id, track_index, position, track_title, preview_url,
                        itunes_track_id, matched_title, matched_artist, match_score, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        rid,
                        int(tr["track_index"]),
                        str(tr.get("position") or ""),
                        str(tr.get("track_title") or ""),
                        str(tr["preview_url"]),
                        int(tr["itunes_track_id"])
                        if tr.get("itunes_track_id") is not None
                        else None,
                        str(tr["matched_title"])
                        if tr.get("matched_title") is not None
                        else None,
                        (str(tr["matched_artist"]).strip()[:240] or None)
                        if tr.get("matched_artist") is not None
                        else None,
                        float(tr.get("match_score") or 0.0),
                        str(tr.get("updated_at") or now),
                    ),
                )
            conn.execute(
                """
                INSERT INTO release_preview_meta (
                    release_id, status, provider, itunes_collection_id,
                    itunes_collection_name, storefront, matched_tracks,
                    total_tracks, manual, external_listen_url,
                    external_listen_label, checked_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(release_id) DO UPDATE SET
                    status = excluded.status,
                    provider = excluded.provider,
                    itunes_collection_id = excluded.itunes_collection_id,
                    itunes_collection_name = excluded.itunes_collection_name,
                    storefront = excluded.storefront,
                    matched_tracks = excluded.matched_tracks,
                    total_tracks = excluded.total_tracks,
                    manual = excluded.manual,
                    external_listen_url = excluded.external_listen_url,
                    external_listen_label = excluded.external_listen_label,
                    checked_at = excluded.checked_at
                """,
                (
                    rid,
                    str(meta["status"]),
                    str(meta.get("provider") or "itunes"),
                    int(meta["itunes_collection_id"])
                    if meta.get("itunes_collection_id") is not None
                    else None,
                    str(meta["itunes_collection_name"])
                    if meta.get("itunes_collection_name") is not None
                    else None,
                    str(meta["storefront"]) if meta.get("storefront") is not None else None,
                    int(meta.get("matched_tracks") or len(tracks)),
                    int(meta.get("total_tracks") or 0),
                    1 if meta.get("manual") else 0,
                    ext_url,
                    ext_label,
                    now,
                ),
            )

    def delete_release_track_previews(self, release_id: int) -> None:
        rid = int(release_id)
        with self.connect() as conn:
            conn.execute("DELETE FROM track_previews WHERE release_id = ?", (rid,))
            conn.execute("DELETE FROM release_preview_meta WHERE release_id = ?", (rid,))

    # ── Plex ─────────────────────────────────────────────────────────────────
    def get_plex_connection(self) -> dict[str, Any]:
        """The single Plex connection row, created with a stable client id on first use."""
        with self.connect() as conn:
            conn.execute(
                "INSERT OR IGNORE INTO plex_connection (id, client_identifier) VALUES (1, ?)",
                (str(uuid.uuid4()),),
            )
            row = conn.execute("SELECT * FROM plex_connection WHERE id = 1").fetchone()
        data = dict(row)
        data["public_links"] = bool(data["public_links"])
        return data

    def update_plex_connection(self, **fields: Any) -> dict[str, Any]:
        allowed = {"account_token", "server_id", "server_name", "public_links", "matched_at"}
        updates = {k: v for k, v in fields.items() if k in allowed}
        self.get_plex_connection()
        if updates:
            assignments = ", ".join(f"{k} = ?" for k in updates)
            values = [int(v) if k == "public_links" else v for k, v in updates.items()]
            with self.connect() as conn:
                conn.execute(f"UPDATE plex_connection SET {assignments} WHERE id = 1", values)
        return self.get_plex_connection()

    def clear_plex_connection(self) -> None:
        """Forget the Plex account, server and links; the client id is kept."""
        with self.connect() as conn:
            conn.execute(
                "UPDATE plex_connection SET account_token = NULL, server_id = NULL, "
                "server_name = NULL, public_links = 0, matched_at = NULL WHERE id = 1"
            )
            conn.execute("DELETE FROM release_plex_links")
            conn.execute("DELETE FROM release_plex_tracks")

    def replace_plex_links(self, links: list[dict[str, Any]]) -> None:
        """Replace every album link, plus the per-track audio files listed in link["tracks"]."""
        now = utc_now_iso()
        with self.connect() as conn:
            conn.execute("DELETE FROM release_plex_links")
            conn.execute("DELETE FROM release_plex_tracks")
            conn.executemany(
                "INSERT INTO release_plex_tracks (release_id, track_index, part_key) "
                "VALUES (?, ?, ?)",
                [
                    (int(link["release_id"]), int(track["track_index"]), str(track["part_key"]))
                    for link in links
                    for track in link.get("tracks") or []
                ],
            )
            conn.executemany(
                "INSERT INTO release_plex_links "
                "(release_id, rating_key, plex_title, plex_artist, score, matched_at) "
                "VALUES (?, ?, ?, ?, ?, ?)",
                [
                    (
                        int(link["release_id"]),
                        str(link["rating_key"]),
                        str(link.get("plex_title") or ""),
                        str(link.get("plex_artist") or ""),
                        float(link.get("score") or 0.0),
                        now,
                    )
                    for link in links
                ],
            )

    def list_plex_links(self) -> dict[int, dict[str, Any]]:
        with self.connect() as conn:
            rows = conn.execute("SELECT * FROM release_plex_links").fetchall()
        return {int(r["release_id"]): dict(r) for r in rows}

    def list_plex_tracks(self, release_id: int) -> dict[int, str]:
        """Plex audio file (part key) for each matched track index of one release."""
        with self.connect() as conn:
            rows = conn.execute(
                "SELECT track_index, part_key FROM release_plex_tracks WHERE release_id = ?",
                (int(release_id),),
            ).fetchall()
        return {int(r["track_index"]): str(r["part_key"]) for r in rows}

    def list_track_previews_missing_artist(self) -> list[dict[str, Any]]:
        with self.connect() as conn:
            rows = conn.execute(
                """
                SELECT tp.release_id, tp.track_index, tp.itunes_track_id, rpm.storefront
                FROM track_previews tp
                LEFT JOIN release_preview_meta rpm
                    ON rpm.release_id = tp.release_id
                WHERE tp.matched_artist IS NULL OR TRIM(tp.matched_artist) = ''
                ORDER BY tp.release_id ASC, tp.track_index ASC
                """
            ).fetchall()
        return [dict(row) for row in rows]

    def update_missing_matched_artists(self, updates: list[tuple[str, int, int]]) -> int:
        if not updates:
            return 0
        updated = 0
        with self.connect() as conn:
            for artist, release_id, track_index in updates:
                cleaned = str(artist or "").strip()[:240]
                if not cleaned:
                    continue
                cur = conn.execute(
                    """
                    UPDATE track_previews
                    SET matched_artist = ?
                    WHERE release_id = ?
                      AND track_index = ?
                      AND (matched_artist IS NULL OR matched_artist = '')
                    """,
                    (cleaned, int(release_id), int(track_index)),
                )
                updated += int(cur.rowcount or 0)
        return updated

    def list_track_previews_for_upgrade(
        self,
        release_id: int | None = None,
    ) -> list[dict[str, Any]]:
        params: tuple[Any, ...] = ()
        where_clause = "WHERE tp.itunes_track_id IS NOT NULL"
        if release_id is not None:
            where_clause += " AND tp.release_id = ?"
            params = (int(release_id),)
        with self.connect() as conn:
            rows = conn.execute(
                f"""
                SELECT tp.release_id, tp.track_index, tp.itunes_track_id,
                       tp.preview_url, rpm.itunes_collection_id, rpm.storefront
                FROM track_previews tp
                LEFT JOIN release_preview_meta rpm
                    ON rpm.release_id = tp.release_id
                {where_clause}
                ORDER BY tp.release_id ASC, tp.track_index ASC
                """,
                params,
            ).fetchall()
        return [dict(row) for row in rows]

    def update_track_preview_urls(
        self,
        updates: list[tuple[str, str, int, int]],
    ) -> int:
        if not updates:
            return 0
        updated = 0
        with self.connect() as conn:
            for preview_url, updated_at, release_id, track_index in updates:
                cleaned = str(preview_url or "").strip()
                if not cleaned:
                    continue
                cur = conn.execute(
                    """
                    UPDATE track_previews
                    SET preview_url = ?,
                        updated_at = ?
                    WHERE release_id = ?
                      AND track_index = ?
                    """,
                    (cleaned, str(updated_at), int(release_id), int(track_index)),
                )
                updated += int(cur.rowcount or 0)
        return updated

    # ── Year in Vinyl Narratives ─────────────────────────────────────────────
    @staticmethod
    def _row_to_year_narrative(row: sqlite3.Row) -> dict[str, Any]:
        raw_highlights = _loads(row["highlights_json"], [])
        highlights = (
            [str(h).strip() for h in raw_highlights if str(h).strip()]
            if isinstance(raw_highlights, list)
            else []
        )
        return {
            "year": int(row["year"]),
            "date_mode": str(row["date_mode"]),
            "fingerprint": str(row["fingerprint"]),
            "headline": str(row["headline"]),
            "summary": str(row["summary"]),
            "highlights": highlights[:3],
            "model": str(row["model"]) if row["model"] is not None else None,
            "created_at": str(row["created_at"]),
        }

    def get_year_narrative(self, year: int, date_mode: str) -> dict[str, Any] | None:
        with self.connect() as conn:
            row = conn.execute(
                """
                SELECT * FROM year_in_vinyl_narratives
                WHERE year = ? AND date_mode = ?
                """,
                (int(year), str(date_mode)),
            ).fetchone()
        return self._row_to_year_narrative(row) if row else None

    def upsert_year_narrative(
        self,
        year: int,
        date_mode: str,
        *,
        fingerprint: str,
        headline: str,
        summary: str,
        highlights: list[str],
        model: str | None,
    ) -> dict[str, Any]:
        now = utc_now_iso()
        clean_highlights = [str(h).strip()[:240] for h in highlights if str(h).strip()][:3]
        with self.connect() as conn:
            conn.execute(
                """
                INSERT INTO year_in_vinyl_narratives (
                    year, date_mode, fingerprint, headline, summary,
                    highlights_json, model, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(year, date_mode) DO UPDATE SET
                    fingerprint = excluded.fingerprint,
                    headline = excluded.headline,
                    summary = excluded.summary,
                    highlights_json = excluded.highlights_json,
                    model = excluded.model,
                    created_at = excluded.created_at
                """,
                (
                    int(year),
                    str(date_mode),
                    str(fingerprint),
                    str(headline).strip()[:160],
                    str(summary).strip()[:1200],
                    json.dumps(clean_highlights, ensure_ascii=False),
                    str(model).strip()[:120] if model else None,
                    now,
                ),
            )
            row = conn.execute(
                """
                SELECT * FROM year_in_vinyl_narratives
                WHERE year = ? AND date_mode = ?
                """,
                (int(year), str(date_mode)),
            ).fetchone()
        assert row is not None
        return self._row_to_year_narrative(row)

    def delete_year_narrative(self, year: int, date_mode: str) -> None:
        with self.connect() as conn:
            conn.execute(
                """
                DELETE FROM year_in_vinyl_narratives
                WHERE year = ? AND date_mode = ?
                """,
                (int(year), str(date_mode)),
            )
