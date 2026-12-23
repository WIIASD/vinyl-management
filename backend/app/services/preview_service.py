from __future__ import annotations

import asyncio
import difflib
import logging
import re
import time
import unicodedata
from dataclasses import dataclass
from typing import Any, Callable
from urllib.parse import urlparse

import httpx

from app.db import VinylStore, utc_now_iso
from app.services.cover_service import (
    _HAN_ONLY_RE,
    _KANA_RE,
    _clean_title_for_search,
    _tokens,
    clean_artist_name,
)

logger = logging.getLogger(__name__)

ITUNES_SEARCH_URL = "https://itunes.apple.com/search"
ITUNES_LOOKUP_URL = "https://itunes.apple.com/lookup"

_CJK_RE = re.compile(r"[\u3040-\u30ff\u4e00-\u9fff\uac00-\ud7af]")
_LATIN_RE = re.compile(r"[A-Za-z]")
_JP_STYLE_CJK_KEYWORDS = ("anime", "j-pop", "j-rock", "anison", "city pop")
_JP_STYLE_FALLBACK_KEYWORDS = ("anime", "j-pop", "j-rock", "anison")
_LEAD_NUM_RE = re.compile(r"^(?:[A-P]\d{1,2}|\d{1,3})\s*[.\-:)\]]\s*", re.I)
_PAREN_SUFFIX_RE = re.compile(r"\s*[\(\[][^)\]]*[\)\]]\s*")
_EDITION_TAIL_RE = re.compile(
    r"\s*[-–—]\s*(?:remaster(?:ed)?|live|acoustic|instrumental|radio edit|"
    r"english ver(?:sion)?|japanese ver(?:sion)?|short ver(?:sion)?|tv size).*$",
    re.I,
)
_NOISE_KEYWORDS = (
    "karaoke",
    "カラオケ",
    "ガイド",
    "カバー",
    "cover version",
    "piano collection",
    "piano collections",
    "netflix",
    "8-bit",
    "8bit",
    "lullaby",
    "music box",
    "tribute",
    "originally performed by",
    "ringtone",
    "in the style of",
)
_BACKOFF_DELAYS = (12.0, 25.0, 45.0)
_ALBUM_TRACK_THRESHOLD = 0.62
_MANUAL_SMART_THRESHOLD = 0.55
_SONG_FALLBACK_THRESHOLD = 0.75
_MAX_ALBUM_CANDIDATES_PER_STOREFRONT = 2
_MAX_ALBUM_EVAL_CANDIDATES = 4
_AUTO_MERGE_MIN_TRACKS = 3
_AUTO_MERGE_MIN_SCORE = 0.72
_MAX_COLLECTION_NAME_LEN = 240
_MAX_FALLBACK_TRACKS = 15
_FALLBACK_MAX_PLAYABLE = 25
_VALID_STOREFRONTS = ("us", "jp", "hk", "tw", "gb")
_APPLE_URL_RE = re.compile(
    r"https?://(?:music|itunes)\.apple\.com/(?:([a-z]{2})/)?album/(?:[^/?#]+/)?(?:id)?(\d{6,13})",
    re.I,
)
_BARE_COLLECTION_ID_RE = re.compile(r"^(?:id)?(\d{6,13})$", re.I)
_STATUS_RANK = {"unmatched": 0, "partial": 1, "unchecked": 2, "matched": 3}


def _normalize_storefront(storefront: str | None) -> str:
    sf = str(storefront or "us").strip().lower()
    return sf if sf in _VALID_STOREFRONTS else "us"


def _is_https_url(url: str | None) -> bool:
    if not url or not isinstance(url, str):
        return False
    return url.strip().startswith("https://")


def _extract_itunes_collection_id(raw: str) -> tuple[int | None, str | None]:
    text = (raw or "").strip()
    if not text:
        return None, None
    bare = _BARE_COLLECTION_ID_RE.match(text)
    if bare:
        return int(bare.group(1)), None
    url_match = _APPLE_URL_RE.search(text)
    if url_match:
        sf_raw = (url_match.group(1) or "").lower()
        sf = sf_raw if sf_raw in _VALID_STOREFRONTS else None
        return int(url_match.group(2)), sf
    return None, None


def _sort_itunes_tracks(itunes_tracks: list[dict[str, Any]]) -> list[dict[str, Any]]:
    valid = [t for t in itunes_tracks if is_valid_preview_url(t.get("previewUrl"))]
    if all(t.get("trackNumber") is not None for t in valid):
        valid.sort(
            key=lambda t: (
                int(t.get("discNumber") or 1),
                int(t.get("trackNumber") or 0),
            )
        )
    return valid


def is_valid_preview_url(url: str | None) -> bool:
    if not url or not isinstance(url, str):
        return False
    cleaned = url.strip()
    if not cleaned.startswith("https://"):
        return False
    try:
        parsed = urlparse(cleaned)
    except ValueError:
        return False
    host = (parsed.hostname or "").strip().lower()
    if not host:
        return False
    return (
        host == "audio-ssl.itunes.apple.com"
        or host.endswith(".itunes.apple.com")
        or host.endswith(".phobos.apple.com")
        or host.endswith(".mzstatic.com")
    )


def _normalize_text(text: str) -> str:
    norm = unicodedata.normalize("NFKC", text or "").strip().lower()
    norm = _LEAD_NUM_RE.sub("", norm)
    norm = norm.replace("’", "'").replace("‘", "'").replace("“", '"').replace("”", '"')
    norm = re.sub(r"\s+", " ", norm).strip(" -–—:·")
    return norm


def _strip_variant_suffix(text: str) -> str:
    base = _PAREN_SUFFIX_RE.sub(" ", text)
    base = _EDITION_TAIL_RE.sub("", base)
    return re.sub(r"\s+", " ", base).strip(" -–—:·")


def _title_forms(text: str) -> list[str]:
    forms: list[str] = []
    raw = text or ""
    parts = [raw]
    if " = " in raw:
        parts.extend(p.strip() for p in raw.split(" = ", 1) if p.strip())
    if " - " in raw:
        left, right = raw.split(" - ", 1)
        left = left.strip()
        right = right.strip()
        if left and right and _CJK_RE.search(left) and _LATIN_RE.search(right):
            parts.extend([left, right])
    for part in parts:
        norm = _normalize_text(part)
        if norm and norm not in forms:
            forms.append(norm)
        stripped = _strip_variant_suffix(norm)
        if stripped and stripped not in forms:
            forms.append(stripped)
    return forms


def _normalize_preview_row(row: dict[str, Any]) -> dict[str, Any]:
    tid_raw = row.get("itunes_track_id")
    matched_raw = row.get("matched_title")
    matched_title = str(matched_raw).strip() or None if matched_raw is not None else None
    return {
        "track_index": int(row["track_index"]),
        "position": str(row.get("position") or "").strip(),
        "track_title": str(row.get("track_title") or "").strip(),
        "preview_url": str(row["preview_url"]).strip(),
        "itunes_track_id": int(tid_raw) if tid_raw is not None else None,
        "matched_title": matched_title,
        "match_score": round(float(row.get("match_score") or 0.0), 3),
    }


def _combine_collection_names(existing: str | None, addition: str | None) -> str | None:
    parts: list[str] = []
    seen_low: set[str] = set()
    for raw in (existing, addition):
        if not raw:
            continue
        for segment in str(raw).split(" + "):
            cleaned = segment.strip()
            low = cleaned.casefold()
            if cleaned and low not in seen_low:
                parts.append(cleaned)
                seen_low.add(low)
    if not parts:
        return None
    return " + ".join(parts)[:_MAX_COLLECTION_NAME_LEN]


def _has_noise_mismatch(cand_text: str, ref_text: str) -> bool:
    cand_low = unicodedata.normalize("NFKC", cand_text or "").lower()
    ref_low = unicodedata.normalize("NFKC", ref_text or "").lower()
    for kw in _NOISE_KEYWORDS:
        if kw in cand_low and kw not in ref_low:
            return True
    return False


def _parse_duration_ms(raw: str | None) -> int | None:
    if not raw:
        return None
    parts = str(raw).strip().split(":")
    try:
        if len(parts) == 2:
            return (int(parts[0]) * 60 + int(parts[1])) * 1000
        if len(parts) == 3:
            return (int(parts[0]) * 3600 + int(parts[1]) * 60 + int(parts[2])) * 1000
    except ValueError:
        return None
    return None


def _text_similarity(a_forms: list[str], b_forms: list[str]) -> float:
    best = 0.0
    for a in a_forms:
        ta = _tokens(a)
        for b in b_forms:
            seq = difflib.SequenceMatcher(None, a, b).ratio()
            tb = _tokens(b)
            if ta and tb:
                overlap = len(ta & tb) / max(len(ta), len(tb))
                recall = len(ta & tb) / len(ta)
                # Boost high token recall slightly without letting single short words dominate
                tok_score = max(overlap, recall * 0.88 if len(ta) >= 2 else overlap)
            else:
                tok_score = 0.0
            score = max(seq, tok_score * 0.96)
            if score > best:
                best = score
    return best


def _score_album_candidate(rel: dict[str, Any], album: dict[str, Any]) -> float:
    raw_title = str(rel.get("title") or "")
    rel_forms = _title_forms(_clean_title_for_search(raw_title))
    if " = " in raw_title:
        right = raw_title.split(" = ", 1)[1].strip()
        rel_forms.extend(_title_forms(_clean_title_for_search(right)))
    cand_title = str(album.get("collectionName") or "")
    if _has_noise_mismatch(cand_title, raw_title):
        return 0.0
    cand_forms = _title_forms(cand_title)
    title_score = _text_similarity(rel_forms, cand_forms)

    rel_artists = [clean_artist_name(str(a)).lower() for a in (rel.get("artists") or [])]
    rel_artists = [a for a in rel_artists if a]
    cand_artist = unicodedata.normalize("NFKC", str(album.get("artistName") or "")).lower()
    if rel_artists and cand_artist:
        artist_score = max(
            difflib.SequenceMatcher(None, ra, cand_artist).ratio() for ra in rel_artists
        )
        if any(ra in cand_artist or cand_artist in ra for ra in rel_artists):
            artist_score = max(artist_score, 0.92)
    else:
        artist_score = 0.6

    return round(min(1.0, (title_score * 0.72) + (artist_score * 0.28)), 4)


def _playable_tracks(rel: dict[str, Any]) -> list[tuple[int, dict[str, Any]]]:
    tracklist = rel.get("tracklist") or []
    out: list[tuple[int, dict[str, Any]]] = []
    for idx, tr in enumerate(tracklist):
        if not isinstance(tr, dict):
            continue
        if str(tr.get("type") or "track") == "heading":
            continue
        title = str(tr.get("title") or "").strip()
        if not title:
            continue
        out.append((idx, tr))
    return out


def _build_storefronts(rel: dict[str, Any]) -> list[str]:
    playable_titles = " ".join(str(tr.get("title") or "") for _, tr in _playable_tracks(rel))
    text_hay = " ".join(
        [
            str(rel.get("title") or ""),
            " ".join(str(a) for a in (rel.get("artists") or [])),
            playable_titles,
        ]
    )
    styles_low = " ".join(str(s) for s in (rel.get("styles") or [])).lower()
    if _KANA_RE.search(text_hay) or (
        any(kw in styles_low for kw in _JP_STYLE_CJK_KEYWORDS)
        and _CJK_RE.search(playable_titles)
    ):
        return ["jp", "us"]
    if _HAN_ONLY_RE.search(text_hay):
        return ["tw", "hk", "us"]
    storefronts = ["us"]
    if any(kw in styles_low for kw in _JP_STYLE_FALLBACK_KEYWORDS):
        storefronts.append("jp")
    return storefronts


def _build_album_queries(rel: dict[str, Any]) -> list[str]:
    raw_title = str(rel.get("title") or "").strip()
    artists = [clean_artist_name(str(a)) for a in (rel.get("artists") or [])]
    first_artist = next((a for a in artists if a), "")
    primary_clean = _clean_title_for_search(raw_title)

    queries: list[str] = []

    def _add(q: str) -> None:
        cleaned = re.sub(r"\s+", " ", q).strip()
        if cleaned and cleaned not in queries:
            queries.append(cleaned)

    if primary_clean and first_artist:
        _add(f"{primary_clean} {first_artist}")
    if " = " in raw_title:
        right_clean = _clean_title_for_search(raw_title.split(" = ", 1)[1].strip())
        if right_clean and first_artist:
            _add(f"{right_clean} {first_artist}")
        if right_clean:
            _add(right_clean)
    if primary_clean:
        _add(primary_clean)
    return queries[:3]


def match_tracks_to_itunes(
    rel: dict[str, Any],
    itunes_tracks: list[dict[str, Any]],
    *,
    threshold: float = _ALBUM_TRACK_THRESHOLD,
    target_playable: list[tuple[int, dict[str, Any]]] | None = None,
    excluded_track_ids: set[int] | None = None,
) -> list[dict[str, Any]]:
    playable = target_playable if target_playable is not None else _playable_tracks(rel)
    if not playable or not itunes_tracks:
        return []

    rel_title_ctx = str(rel.get("title") or "")
    candidates = [t for t in itunes_tracks if is_valid_preview_url(t.get("previewUrl"))]
    if not candidates:
        return []

    total_playable = max(1, len(playable))
    total_cand = max(1, len(candidates))
    used_track_ids: set[int] = set(excluded_track_ids) if excluded_track_ids else set()
    matches: list[dict[str, Any]] = []

    for order_idx, (track_index, tr) in enumerate(playable):
        d_title = str(tr.get("title") or "").strip()
        d_forms = _title_forms(d_title)
        d_dur_ms = _parse_duration_ms(tr.get("duration"))
        ref_ctx = f"{rel_title_ctx} {d_title}"

        best_score = 0.0
        best_cand: dict[str, Any] | None = None
        for cand_idx, cand in enumerate(candidates):
            tid_raw = cand.get("trackId")
            tid = int(tid_raw) if tid_raw is not None else None
            if tid is not None and tid in used_track_ids:
                continue
            c_title = str(cand.get("trackName") or "").strip()
            if not c_title or _has_noise_mismatch(c_title, ref_ctx):
                continue
            c_forms = _title_forms(c_title)
            score = _text_similarity(d_forms, c_forms)

            # Duration match bonus (within ±8s)
            c_dur_raw = cand.get("trackTimeMillis")
            if d_dur_ms and isinstance(c_dur_raw, (int, float)) and c_dur_raw > 0:
                if abs(d_dur_ms - c_dur_raw) <= 8000:
                    score += 0.08
                elif abs(d_dur_ms - c_dur_raw) > 90000:
                    score -= 0.12

            # Slight ordering proximity bonus within album lookup
            if total_cand > 1 and total_playable > 1:
                rel_pos = order_idx / (total_playable - 1)
                cand_pos = cand_idx / (total_cand - 1)
                if abs(rel_pos - cand_pos) <= 0.12:
                    score += 0.04

            if score > best_score:
                best_score = score
                best_cand = cand

        if best_cand is not None and best_score >= threshold:
            tid_raw = best_cand.get("trackId")
            if tid_raw is not None:
                used_track_ids.add(int(tid_raw))
            matches.append(
                {
                    "track_index": track_index,
                    "position": str(tr.get("position") or "").strip(),
                    "track_title": d_title,
                    "preview_url": str(best_cand["previewUrl"]).strip(),
                    "itunes_track_id": int(tid_raw) if tid_raw is not None else None,
                    "matched_title": str(best_cand.get("trackName") or "").strip() or None,
                    "match_score": round(min(1.0, max(0.0, best_score)), 3),
                }
            )
    return matches


def match_tracks_by_order(
    rel: dict[str, Any],
    itunes_tracks: list[dict[str, Any]],
    *,
    target_playable: list[tuple[int, dict[str, Any]]] | None = None,
) -> list[dict[str, Any]]:
    playable = target_playable if target_playable is not None else _playable_tracks(rel)
    candidates = _sort_itunes_tracks(itunes_tracks)
    if not playable or not candidates:
        return []
    matches: list[dict[str, Any]] = []
    for (track_index, tr), cand in zip(playable, candidates):
        tid_raw = cand.get("trackId")
        matches.append(
            {
                "track_index": track_index,
                "position": str(tr.get("position") or "").strip(),
                "track_title": str(tr.get("title") or "").strip(),
                "preview_url": str(cand["previewUrl"]).strip(),
                "itunes_track_id": int(tid_raw) if tid_raw is not None else None,
                "matched_title": str(cand.get("trackName") or "").strip() or None,
                "match_score": 0.85,
            }
        )
    return matches


def match_tracks_smart_manual(
    rel: dict[str, Any],
    itunes_tracks: list[dict[str, Any]],
    *,
    target_playable: list[tuple[int, dict[str, Any]]] | None = None,
    excluded_track_ids: set[int] | None = None,
) -> list[dict[str, Any]]:
    sorted_tracks = _sort_itunes_tracks(itunes_tracks)
    if not sorted_tracks:
        return []

    playable = target_playable if target_playable is not None else _playable_tracks(rel)
    if not playable:
        return []

    matches = match_tracks_to_itunes(
        rel,
        sorted_tracks,
        threshold=_MANUAL_SMART_THRESHOLD,
        target_playable=playable,
        excluded_track_ids=excluded_track_ids,
    )
    matched_indices = {int(m["track_index"]) for m in matches}
    used_track_ids = set(excluded_track_ids) if excluded_track_ids else set()
    used_track_ids.update(
        int(m["itunes_track_id"]) for m in matches if m.get("itunes_track_id") is not None
    )
    used_cand_positions = {
        idx
        for idx, cand in enumerate(sorted_tracks)
        if cand.get("trackId") is not None and int(cand["trackId"]) in used_track_ids
    }

    total_playable = max(1, len(playable))
    total_cand = max(1, len(sorted_tracks))
    rel_title_ctx = str(rel.get("title") or "")

    for order_idx, (track_index, tr) in enumerate(playable):
        if track_index in matched_indices:
            continue
        d_dur_ms = _parse_duration_ms(tr.get("duration"))
        if not d_dur_ms:
            continue
        d_title = str(tr.get("title") or "").strip()
        ref_ctx = f"{rel_title_ctx} {d_title}"
        rel_pos = order_idx / max(1, total_playable - 1) if total_playable > 1 else 0.0

        best_cand: tuple[int, dict[str, Any]] | None = None
        best_rank: tuple[float, float] | None = None
        for cand_idx, cand in enumerate(sorted_tracks):
            if cand_idx in used_cand_positions:
                continue
            tid_raw = cand.get("trackId")
            if tid_raw is not None and int(tid_raw) in used_track_ids:
                continue
            c_title = str(cand.get("trackName") or "").strip()
            if _has_noise_mismatch(c_title, ref_ctx):
                continue
            c_dur_raw = cand.get("trackTimeMillis")
            if not isinstance(c_dur_raw, (int, float)) or c_dur_raw <= 0:
                continue
            dur_diff = abs(d_dur_ms - c_dur_raw)
            if dur_diff > 5000:
                continue
            cand_pos = cand_idx / max(1, total_cand - 1) if total_cand > 1 else 0.0
            pos_diff = abs(rel_pos - cand_pos)
            rank = (round(pos_diff, 4), float(dur_diff))
            if best_rank is None or rank < best_rank:
                best_rank = rank
                best_cand = (cand_idx, cand)

        if best_cand is not None:
            cand_idx, cand = best_cand
            used_cand_positions.add(cand_idx)
            tid_raw = cand.get("trackId")
            if tid_raw is not None:
                used_track_ids.add(int(tid_raw))
            matches.append(
                {
                    "track_index": track_index,
                    "position": str(tr.get("position") or "").strip(),
                    "track_title": d_title,
                    "preview_url": str(cand["previewUrl"]).strip(),
                    "itunes_track_id": int(tid_raw) if tid_raw is not None else None,
                    "matched_title": str(cand.get("trackName") or "").strip() or None,
                    "match_score": 0.72,
                }
            )
            matched_indices.add(track_index)

    matches.sort(key=lambda m: int(m["track_index"]))
    return matches


def _match_single_song_candidate(
    rel: dict[str, Any],
    track_index: int,
    tr: dict[str, Any],
    candidates: list[dict[str, Any]],
) -> dict[str, Any] | None:
    d_title = str(tr.get("title") or "").strip()
    d_forms = _title_forms(d_title)
    d_dur_ms = _parse_duration_ms(tr.get("duration"))
    rel_artists = [clean_artist_name(str(a)).lower() for a in (rel.get("artists") or [])]
    rel_artists = [a for a in rel_artists if a]
    ref_ctx = f"{rel.get('title') or ''} {d_title}"

    best_score = 0.0
    best_cand: dict[str, Any] | None = None
    for cand in candidates:
        if not is_valid_preview_url(cand.get("previewUrl")):
            continue
        c_title = str(cand.get("trackName") or "").strip()
        c_artist = unicodedata.normalize("NFKC", str(cand.get("artistName") or "")).lower()
        if not c_title or _has_noise_mismatch(f"{c_title} {c_artist}", ref_ctx):
            continue
        t_score = _text_similarity(d_forms, _title_forms(c_title))
        if rel_artists and c_artist:
            a_score = max(
                difflib.SequenceMatcher(None, ra, c_artist).ratio() for ra in rel_artists
            )
            if any(ra in c_artist or c_artist in ra for ra in rel_artists):
                a_score = max(a_score, 0.92)
            score = (t_score * 0.72) + (a_score * 0.28)
        else:
            score = t_score * 0.95
        c_dur_raw = cand.get("trackTimeMillis")
        if d_dur_ms and isinstance(c_dur_raw, (int, float)) and c_dur_raw > 0:
            if abs(d_dur_ms - c_dur_raw) <= 8000:
                score += 0.07
        if score > best_score:
            best_score = score
            best_cand = cand

    if best_cand is None or best_score < _SONG_FALLBACK_THRESHOLD:
        return None
    tid_raw = best_cand.get("trackId")
    return {
        "track_index": track_index,
        "position": str(tr.get("position") or "").strip(),
        "track_title": d_title,
        "preview_url": str(best_cand["previewUrl"]).strip(),
        "itunes_track_id": int(tid_raw) if tid_raw is not None else None,
        "matched_title": str(best_cand.get("trackName") or "").strip() or None,
        "match_score": round(min(1.0, max(0.0, best_score)), 3),
    }


@dataclass
class BackfillProgress:
    running: bool = False
    processed: int = 0
    total: int = 0
    matched_releases: int = 0
    partial_releases: int = 0
    unmatched_releases: int = 0
    current_title: str | None = None
    last_error: str | None = None
    started_at: str | None = None
    finished_at: str | None = None

    def to_dict(self) -> dict[str, Any]:
        return {
            "running": self.running,
            "processed": self.processed,
            "total": self.total,
            "matched_releases": self.matched_releases,
            "partial_releases": self.partial_releases,
            "unmatched_releases": self.unmatched_releases,
            "current_title": self.current_title,
            "last_error": self.last_error,
            "started_at": self.started_at,
            "finished_at": self.finished_at,
        }


def attach_previews_to_tracklist(
    tracklist: list[dict[str, Any]],
    previews_by_index: dict[int, dict[str, Any]],
) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for idx, tr in enumerate(tracklist):
        if not isinstance(tr, dict):
            continue
        item = dict(tr)
        pv = previews_by_index.get(idx)
        url = pv.get("preview_url") if pv else None
        item["preview_url"] = str(url) if is_valid_preview_url(url) else None
        out.append(item)
    return out


class PreviewService:
    """Resolves official 30-second iTunes preview URLs and caches them in SQLite."""

    def __init__(
        self,
        store: VinylStore,
        *,
        transport: httpx.AsyncBaseTransport | None = None,
        min_interval_seconds: float = 2.6,
        backoff_delays: tuple[float, ...] = _BACKOFF_DELAYS,
        timeout_seconds: float = 15.0,
        on_previews_changed: Callable[[], None] | None = None,
    ) -> None:
        self.store = store
        self._transport = transport
        self._min_interval = max(0.0, float(min_interval_seconds))
        self._backoff_delays = backoff_delays
        self._timeout = timeout_seconds
        self._on_previews_changed = on_previews_changed
        self._rate_lock = asyncio.Lock()
        self._last_request_at = 0.0
        self._backfill_task: asyncio.Task[None] | None = None
        self.progress = BackfillProgress()

    def _notify_changed(self) -> None:
        if self._on_previews_changed is None:
            return
        try:
            self._on_previews_changed()
        except Exception:
            logger.exception("on_previews_changed callback failed")

    async def _itunes_get_json(
        self,
        client: httpx.AsyncClient,
        url: str,
        params: dict[str, Any],
    ) -> dict[str, Any]:
        attempt = 0
        while True:
            async with self._rate_lock:
                if self._min_interval > 0:
                    elapsed = time.monotonic() - self._last_request_at
                    wait_for = self._min_interval - elapsed
                    if wait_for > 0:
                        await asyncio.sleep(wait_for)
                self._last_request_at = time.monotonic()
            resp = await client.get(url, params=params)
            if resp.status_code in (403, 429) and attempt < len(self._backoff_delays):
                delay = self._backoff_delays[attempt]
                attempt += 1
                logger.warning(
                    "iTunes API throttled (%d); backing off %.1fs (attempt %d)",
                    resp.status_code,
                    delay,
                    attempt,
                )
                await asyncio.sleep(delay)
                continue
            resp.raise_for_status()
            data = resp.json()
            return data if isinstance(data, dict) else {}

    async def _find_best_previews(
        self,
        client: httpx.AsyncClient,
        rel: dict[str, Any],
    ) -> tuple[dict[str, Any], list[dict[str, Any]]]:
        playable = _playable_tracks(rel)
        total_tracks = len(playable)
        now = utc_now_iso()
        if total_tracks == 0:
            return (
                {
                    "release_id": int(rel["release_id"]),
                    "status": "unmatched",
                    "provider": "itunes",
                    "itunes_collection_id": None,
                    "itunes_collection_name": None,
                    "storefront": None,
                    "matched_tracks": 0,
                    "total_tracks": 0,
                    "checked_at": now,
                },
                [],
            )

        storefronts = _build_storefronts(rel)
        queries = _build_album_queries(rel)
        seen_cids: set[int] = set()
        candidates_by_sf: dict[str, list[tuple[float, str, dict[str, Any]]]] = {}

        for sf in storefronts:
            sf_high_conf = False
            for q in queries:
                data = await self._itunes_get_json(
                    client,
                    ITUNES_SEARCH_URL,
                    {"term": q, "media": "music", "entity": "album", "country": sf, "limit": 5},
                )
                for alb in data.get("results") or []:
                    cid_raw = alb.get("collectionId")
                    if cid_raw is None:
                        continue
                    cid = int(cid_raw)
                    if cid in seen_cids:
                        continue
                    score = _score_album_candidate(rel, alb)
                    if score < 0.45:
                        continue
                    seen_cids.add(cid)
                    candidates_by_sf.setdefault(sf, []).append((score, sf, alb))
                    if score >= 0.88:
                        sf_high_conf = True
                if sf_high_conf:
                    break

        eval_queue: list[tuple[float, str, dict[str, Any]]] = []
        per_sf_lists = [
            sorted(items, key=lambda item: item[0], reverse=True)[
                :_MAX_ALBUM_CANDIDATES_PER_STOREFRONT
            ]
            for items in candidates_by_sf.values()
        ]
        for slot in range(_MAX_ALBUM_CANDIDATES_PER_STOREFRONT):
            for items in per_sf_lists:
                if slot < len(items):
                    eval_queue.append(items[slot])
        eval_queue = eval_queue[:_MAX_ALBUM_EVAL_CANDIDATES]

        evaluated: list[tuple[float, str, dict[str, Any], list[dict[str, Any]]]] = []
        best_entry: tuple[float, str, dict[str, Any], list[dict[str, Any]]] | None = None

        for score, sf, alb in eval_queue:
            cid = int(alb["collectionId"])
            data = await self._itunes_get_json(
                client,
                ITUNES_LOOKUP_URL,
                {"id": cid, "entity": "song", "country": sf, "limit": 200},
            )
            tracks = [
                r
                for r in (data.get("results") or [])
                if r.get("wrapperType") == "track" or r.get("kind") == "song"
            ]
            matched = match_tracks_to_itunes(rel, tracks)
            entry = (score, sf, alb, matched)
            evaluated.append(entry)
            if (
                best_entry is None
                or len(matched) > len(best_entry[3])
                or (
                    len(matched) == len(best_entry[3])
                    and matched
                    and score > best_entry[0]
                )
            ):
                best_entry = entry
            if len(matched) >= total_tracks:
                break

        best_matches = list(best_entry[3]) if best_entry and best_entry[3] else []
        best_meta = (
            (best_entry[0], best_entry[1], best_entry[2])
            if best_entry and best_entry[3]
            else None
        )
        combined_collection_name = (
            str(best_meta[2].get("collectionName") or "").strip() or None
            if best_meta
            else None
        )
        matched_indices = {int(m["track_index"]) for m in best_matches}
        used_track_ids = {
            int(m["itunes_track_id"]) for m in best_matches if m.get("itunes_track_id") is not None
        }

        if best_meta is not None and len(best_matches) < total_tracks:
            primary_cid = int(best_meta[2]["collectionId"])
            other_entries = sorted(
                (e for e in evaluated if int(e[2]["collectionId"]) != primary_cid and e[3]),
                key=lambda e: (len(e[3]), e[0]),
                reverse=True,
            )
            for _score, _sf, alb, matched in other_entries:
                additions = [
                    m
                    for m in matched
                    if int(m["track_index"]) not in matched_indices
                    and float(m.get("match_score") or 0.0) >= _AUTO_MERGE_MIN_SCORE
                    and (
                        m.get("itunes_track_id") is None
                        or int(m["itunes_track_id"]) not in used_track_ids
                    )
                ]
                if len(additions) >= _AUTO_MERGE_MIN_TRACKS:
                    best_matches.extend(additions)
                    for m in additions:
                        matched_indices.add(int(m["track_index"]))
                        if m.get("itunes_track_id") is not None:
                            used_track_ids.add(int(m["itunes_track_id"]))
                    combined_collection_name = _combine_collection_names(
                        combined_collection_name,
                        str(alb.get("collectionName") or "").strip() or None,
                    )
                    if len(matched_indices) >= total_tracks:
                        break

        # Per-track fallback for compilations / Best-Ofs / unmatched singles
        if (
            len(best_matches) / max(1, total_tracks) < 0.40
            and total_tracks <= _FALLBACK_MAX_PLAYABLE
        ):
            artists = [clean_artist_name(str(a)) for a in (rel.get("artists") or [])]
            first_artist = next((a for a in artists if a), "")
            sf_primary = storefronts[0] if storefronts else "us"
            unmatched_playable = [(idx, tr) for idx, tr in playable if idx not in matched_indices]
            for track_index, tr in unmatched_playable[:_MAX_FALLBACK_TRACKS]:
                t_title = str(tr.get("title") or "").strip()
                q_term = f"{t_title} {first_artist}".strip() if first_artist else t_title
                data = await self._itunes_get_json(
                    client,
                    ITUNES_SEARCH_URL,
                    {
                        "term": q_term,
                        "media": "music",
                        "entity": "song",
                        "country": sf_primary,
                        "limit": 5,
                    },
                )
                song_match = _match_single_song_candidate(
                    rel, track_index, tr, data.get("results") or []
                )
                if song_match is not None:
                    best_matches.append(song_match)
                    matched_indices.add(track_index)

        best_matches.sort(key=lambda m: int(m["track_index"]))
        matched_count = len(best_matches)
        status = self._preview_status_for_counts(matched_count, total_tracks)

        meta = {
            "release_id": int(rel["release_id"]),
            "status": status,
            "provider": "itunes",
            "itunes_collection_id": int(best_meta[2]["collectionId"]) if best_meta else None,
            "itunes_collection_name": combined_collection_name,
            "storefront": best_meta[1] if best_meta else (storefronts[0] if storefronts else "us"),
            "matched_tracks": matched_count,
            "total_tracks": total_tracks,
            "manual": False,
            "checked_at": now,
        }
        return meta, best_matches

    def _preview_status_for_counts(self, matched_count: int, total_tracks: int) -> str:
        if matched_count == 0:
            return "unmatched"
        if matched_count >= max(1, int(total_tracks * 0.8)):
            return "matched"
        return "partial"

    async def resolve_release(self, release_id: int) -> dict[str, Any]:
        rel = self.store.get_release_by_id(release_id)
        if not rel:
            raise KeyError(f"Release {release_id} not found")
        async with httpx.AsyncClient(
            transport=self._transport,
            timeout=self._timeout,
            headers={"User-Agent": "VinylManagement/1.0"},
        ) as client:
            meta, matches = await self._find_best_previews(client, rel)
        meta["manual"] = False
        self.store.replace_release_track_previews(release_id, meta, matches)
        self._notify_changed()
        previews = self.store.get_release_track_previews(release_id)
        return {
            "release_id": release_id,
            "meta": meta,
            "tracklist": attach_previews_to_tracklist(rel.get("tracklist") or [], previews),
        }

    async def search_albums(
        self,
        query: str,
        storefront: str = "us",
        limit: int = 8,
    ) -> dict[str, Any]:
        clean_query = (query or "").strip()
        sf = _normalize_storefront(storefront)
        safe_limit = max(1, min(15, int(limit)))
        if not clean_query:
            return {"query": "", "storefront": sf, "candidates": []}

        cid, url_sf = _extract_itunes_collection_id(clean_query)
        effective_sf = url_sf or sf

        async with httpx.AsyncClient(
            transport=self._transport,
            timeout=self._timeout,
            headers={"User-Agent": "VinylManagement/1.0"},
        ) as client:
            if cid is not None:
                data = await self._itunes_get_json(
                    client,
                    ITUNES_LOOKUP_URL,
                    {"id": cid, "entity": "album", "country": effective_sf},
                )
            else:
                data = await self._itunes_get_json(
                    client,
                    ITUNES_SEARCH_URL,
                    {
                        "term": clean_query,
                        "media": "music",
                        "entity": "album",
                        "country": effective_sf,
                        "limit": safe_limit,
                    },
                )

        seen: set[int] = set()
        candidates: list[dict[str, Any]] = []
        for row in data.get("results") or []:
            if not isinstance(row, dict):
                continue
            wrapper = str(row.get("wrapperType") or "")
            if wrapper and wrapper != "collection":
                continue
            cid_raw = row.get("collectionId")
            name = str(row.get("collectionName") or "").strip()
            if cid_raw is None or not name:
                continue
            row_cid = int(cid_raw)
            if row_cid in seen:
                continue
            seen.add(row_cid)
            art = str(row.get("artworkUrl100") or row.get("artworkUrl60") or "").strip()
            view_url = str(row.get("collectionViewUrl") or "").strip()
            candidates.append(
                {
                    "collection_id": row_cid,
                    "collection_name": name,
                    "artist_name": str(row.get("artistName") or "").strip(),
                    "track_count": int(row.get("trackCount") or 0),
                    "artwork_url": art if _is_https_url(art) else None,
                    "release_date": str(row.get("releaseDate") or "").strip() or None,
                    "storefront": effective_sf,
                    "collection_view_url": view_url if _is_https_url(view_url) else None,
                }
            )
            if len(candidates) >= safe_limit:
                break

        return {
            "query": clean_query,
            "storefront": effective_sf,
            "candidates": candidates,
        }

    async def search_songs(
        self,
        query: str,
        storefront: str = "us",
        limit: int = 8,
    ) -> dict[str, Any]:
        clean_query = (query or "").strip()
        sf = _normalize_storefront(storefront)
        safe_limit = max(1, min(15, int(limit)))
        if not clean_query:
            return {"query": "", "storefront": sf, "candidates": []}

        async with httpx.AsyncClient(
            transport=self._transport,
            timeout=self._timeout,
            headers={"User-Agent": "VinylManagement/1.0"},
        ) as client:
            data = await self._itunes_get_json(
                client,
                ITUNES_SEARCH_URL,
                {
                    "term": clean_query,
                    "media": "music",
                    "entity": "song",
                    "country": sf,
                    "limit": safe_limit,
                },
            )

        seen: set[int] = set()
        candidates: list[dict[str, Any]] = []
        for row in data.get("results") or []:
            if not isinstance(row, dict):
                continue
            tid_raw = row.get("trackId")
            track_name = str(row.get("trackName") or "").strip()
            preview_url = str(row.get("previewUrl") or "").strip()
            if tid_raw is None or not track_name or not is_valid_preview_url(preview_url):
                continue
            tid = int(tid_raw)
            if tid in seen:
                continue
            seen.add(tid)
            art = str(row.get("artworkUrl100") or row.get("artworkUrl60") or "").strip()
            dur_raw = row.get("trackTimeMillis")
            duration_ms = (
                int(dur_raw) if isinstance(dur_raw, (int, float)) and dur_raw > 0 else None
            )
            candidates.append(
                {
                    "track_id": tid,
                    "track_name": track_name,
                    "artist_name": str(row.get("artistName") or "").strip(),
                    "collection_name": str(row.get("collectionName") or "").strip() or None,
                    "duration_ms": duration_ms,
                    "artwork_url": art if _is_https_url(art) else None,
                    "preview_url": preview_url,
                    "storefront": sf,
                }
            )
            if len(candidates) >= safe_limit:
                break

        return {
            "query": clean_query,
            "storefront": sf,
            "candidates": candidates,
        }

    async def apply_album(
        self,
        release_id: int,
        itunes_collection_id: int,
        storefront: str = "us",
        match_mode: str = "smart",
        merge: bool = False,
    ) -> dict[str, Any]:
        rel = self.store.get_release_by_id(release_id)
        if not rel:
            raise KeyError(f"Release {release_id} not found")
        sf = _normalize_storefront(storefront)
        mode = "order" if match_mode == "order" else "smart"

        async with httpx.AsyncClient(
            transport=self._transport,
            timeout=self._timeout,
            headers={"User-Agent": "VinylManagement/1.0"},
        ) as client:
            data = await self._itunes_get_json(
                client,
                ITUNES_LOOKUP_URL,
                {
                    "id": int(itunes_collection_id),
                    "entity": "song",
                    "country": sf,
                    "limit": 200,
                },
            )

        results = [r for r in (data.get("results") or []) if isinstance(r, dict)]
        album_row = next(
            (r for r in results if r.get("wrapperType") == "collection"),
            None,
        )
        tracks = [
            r
            for r in results
            if r.get("wrapperType") == "track" or r.get("kind") == "song"
        ]
        if album_row is None and not tracks:
            raise ValueError(
                f"iTunes album {itunes_collection_id} not found in storefront '{sf}'"
            )

        playable = _playable_tracks(rel)
        total_tracks = len(playable)
        coll_name = str((album_row or {}).get("collectionName") or "").strip() or None

        if merge:
            existing_previews = self.store.get_release_track_previews(release_id)
            existing_meta = self.store.get_release_preview_meta(release_id)
            unmatched = [(idx, tr) for idx, tr in playable if idx not in existing_previews]
            excluded_track_ids = {
                int(row["itunes_track_id"])
                for row in existing_previews.values()
                if row.get("itunes_track_id") is not None
            }
            new_matches = (
                match_tracks_by_order(rel, tracks, target_playable=unmatched)
                if mode == "order"
                else match_tracks_smart_manual(
                    rel,
                    tracks,
                    target_playable=unmatched,
                    excluded_track_ids=excluded_track_ids,
                )
            )
            merged_by_index = {
                idx: _normalize_preview_row(row) for idx, row in existing_previews.items()
            }
            for item in new_matches:
                merged_by_index[int(item["track_index"])] = _normalize_preview_row(item)
            matches = [merged_by_index[idx] for idx in sorted(merged_by_index)]
            prev_name = existing_meta.get("itunes_collection_name") if existing_meta else None
            coll_name = _combine_collection_names(prev_name, coll_name)
        else:
            matches = (
                match_tracks_by_order(rel, tracks)
                if mode == "order"
                else match_tracks_smart_manual(rel, tracks)
            )

        matched_count = len(matches)
        status = self._preview_status_for_counts(matched_count, total_tracks)
        meta = {
            "release_id": int(release_id),
            "status": status,
            "provider": "itunes",
            "itunes_collection_id": int(itunes_collection_id),
            "itunes_collection_name": coll_name,
            "storefront": sf,
            "matched_tracks": matched_count,
            "total_tracks": total_tracks,
            "manual": True,
            "checked_at": utc_now_iso(),
        }
        self.store.replace_release_track_previews(release_id, meta, matches)
        self._notify_changed()
        previews = self.store.get_release_track_previews(release_id)
        return {
            "release_id": release_id,
            "meta": meta,
            "tracklist": attach_previews_to_tracklist(rel.get("tracklist") or [], previews),
        }

    def set_track_preview(
        self,
        release_id: int,
        track_index: int,
        preview_url: str,
        *,
        itunes_track_id: int | None = None,
        matched_title: str | None = None,
    ) -> dict[str, Any]:
        rel = self.store.get_release_by_id(release_id)
        if not rel:
            raise KeyError(f"Release {release_id} not found")
        tracklist = rel.get("tracklist") or []
        if track_index < 0 or track_index >= len(tracklist):
            raise ValueError(f"Invalid track index {track_index}")
        tr = tracklist[track_index]
        if (
            not isinstance(tr, dict)
            or str(tr.get("type") or "track") == "heading"
            or not str(tr.get("title") or "").strip()
        ):
            raise ValueError(f"Track index {track_index} is not a playable track")
        cleaned_url = (preview_url or "").strip()
        if not is_valid_preview_url(cleaned_url):
            raise ValueError("Invalid preview URL: must be an HTTPS Apple audio URL")

        existing_previews = self.store.get_release_track_previews(release_id)
        existing_meta = self.store.get_release_preview_meta(release_id)
        merged_by_index = {
            idx: _normalize_preview_row(row) for idx, row in existing_previews.items()
        }
        merged_by_index[int(track_index)] = {
            "track_index": int(track_index),
            "position": str(tr.get("position") or "").strip(),
            "track_title": str(tr.get("title") or "").strip(),
            "preview_url": cleaned_url,
            "itunes_track_id": int(itunes_track_id) if itunes_track_id is not None else None,
            "matched_title": (matched_title.strip() or None) if matched_title else None,
            "match_score": 1.0,
        }
        rows = [merged_by_index[idx] for idx in sorted(merged_by_index)]
        total_tracks = len(_playable_tracks(rel))
        matched_count = len(rows)
        meta = {
            "release_id": int(release_id),
            "status": self._preview_status_for_counts(matched_count, total_tracks),
            "provider": "itunes",
            "itunes_collection_id": (
                existing_meta.get("itunes_collection_id") if existing_meta else None
            ),
            "itunes_collection_name": (
                existing_meta.get("itunes_collection_name") if existing_meta else None
            ),
            "storefront": existing_meta.get("storefront") if existing_meta else None,
            "matched_tracks": matched_count,
            "total_tracks": total_tracks,
            "manual": True,
            "checked_at": utc_now_iso(),
        }
        self.store.replace_release_track_previews(release_id, meta, rows)
        self._notify_changed()
        previews = self.store.get_release_track_previews(release_id)
        return {
            "release_id": int(release_id),
            "meta": meta,
            "tracklist": attach_previews_to_tracklist(tracklist, previews),
        }

    def clear_track_preview(self, release_id: int, track_index: int) -> dict[str, Any]:
        rel = self.store.get_release_by_id(release_id)
        if not rel:
            raise KeyError(f"Release {release_id} not found")
        existing_previews = self.store.get_release_track_previews(release_id)
        existing_meta = self.store.get_release_preview_meta(release_id)
        rows = [
            _normalize_preview_row(existing_previews[idx])
            for idx in sorted(existing_previews)
            if int(idx) != int(track_index)
        ]
        total_tracks = len(_playable_tracks(rel))
        matched_count = len(rows)
        meta = {
            "release_id": int(release_id),
            "status": self._preview_status_for_counts(matched_count, total_tracks),
            "provider": "itunes",
            "itunes_collection_id": (
                existing_meta.get("itunes_collection_id") if existing_meta else None
            ),
            "itunes_collection_name": (
                existing_meta.get("itunes_collection_name") if existing_meta else None
            ),
            "storefront": existing_meta.get("storefront") if existing_meta else None,
            "matched_tracks": matched_count,
            "total_tracks": total_tracks,
            "manual": True,
            "checked_at": utc_now_iso(),
        }
        self.store.replace_release_track_previews(release_id, meta, rows)
        self._notify_changed()
        previews = self.store.get_release_track_previews(release_id)
        return {
            "release_id": int(release_id),
            "meta": meta,
            "tracklist": attach_previews_to_tracklist(rel.get("tracklist") or [], previews),
        }

    def get_release_tracks(self, release_id: int) -> dict[str, Any]:
        rel = self.store.get_release_by_id(release_id)
        if not rel:
            raise KeyError(f"Release {release_id} not found")
        meta = self.store.get_release_preview_meta(release_id)
        if meta is None:
            meta = {
                "release_id": int(release_id),
                "status": "unchecked",
                "provider": "itunes",
                "itunes_collection_id": None,
                "itunes_collection_name": None,
                "storefront": None,
                "matched_tracks": 0,
                "total_tracks": len(_playable_tracks(rel)),
                "manual": False,
                "checked_at": utc_now_iso(),
            }
        previews = self.store.get_release_track_previews(release_id)
        return {
            "release_id": int(release_id),
            "meta": meta,
            "tracklist": attach_previews_to_tracklist(rel.get("tracklist") or [], previews),
        }

    def clear_release_previews(self, release_id: int) -> dict[str, Any]:
        rel = self.store.get_release_by_id(release_id)
        if not rel:
            raise KeyError(f"Release {release_id} not found")
        total_tracks = len(_playable_tracks(rel))
        meta = {
            "release_id": int(release_id),
            "status": "unmatched",
            "provider": "itunes",
            "itunes_collection_id": None,
            "itunes_collection_name": None,
            "storefront": None,
            "matched_tracks": 0,
            "total_tracks": total_tracks,
            "manual": True,
            "checked_at": utc_now_iso(),
        }
        self.store.replace_release_track_previews(release_id, meta, [])
        self._notify_changed()
        return {
            "release_id": int(release_id),
            "meta": meta,
            "tracklist": attach_previews_to_tracklist(rel.get("tracklist") or [], {}),
        }

    def get_status(self) -> dict[str, Any]:
        releases = self.store.list_releases()
        meta_map = self.store.list_release_preview_meta()
        seen: set[int] = set()
        matched_rel = 0
        partial_rel = 0
        unmatched_rel = 0
        unchecked_rel = 0
        total_tracks = 0
        matched_tracks = 0
        unmatched_list: list[dict[str, Any]] = []
        releases_list: list[dict[str, Any]] = []

        for rel in releases:
            rid = int(rel["release_id"])
            if rid in seen:
                continue
            seen.add(rid)
            t_cnt = len(_playable_tracks(rel))
            total_tracks += t_cnt
            meta = meta_map.get(rid)
            videos = rel.get("videos") or []
            has_yt = any(
                "youtu" in str(v.get("url") or "").lower()
                for v in videos
                if isinstance(v, dict)
            )
            title = str(rel.get("title") or "")
            artists = [str(a) for a in (rel.get("artists") or [])]

            if meta is None:
                unchecked_rel += 1
                unmatched_list.append(
                    {
                        "release_id": rid,
                        "title": title,
                        "artists": artists,
                        "track_count": t_cnt,
                        "matched_tracks": 0,
                        "status": "unchecked",
                        "has_youtube_videos": has_yt,
                    }
                )
                releases_list.append(
                    {
                        "release_id": rid,
                        "title": title,
                        "artists": artists,
                        "track_count": t_cnt,
                        "matched_tracks": 0,
                        "status": "unchecked",
                        "itunes_collection_id": None,
                        "itunes_collection_name": None,
                        "storefront": None,
                        "manual": False,
                        "has_youtube_videos": has_yt,
                        "checked_at": None,
                    }
                )
                continue

            status = str(meta.get("status") or "unmatched")
            m_cnt = int(meta.get("matched_tracks") or 0)
            matched_tracks += m_cnt
            if status == "matched":
                matched_rel += 1
            elif status == "partial":
                partial_rel += 1
            else:
                unmatched_rel += 1
                unmatched_list.append(
                    {
                        "release_id": rid,
                        "title": title,
                        "artists": artists,
                        "track_count": t_cnt,
                        "matched_tracks": m_cnt,
                        "status": "unmatched",
                        "has_youtube_videos": has_yt,
                    }
                )
            releases_list.append(
                {
                    "release_id": rid,
                    "title": title,
                    "artists": artists,
                    "track_count": t_cnt,
                    "matched_tracks": m_cnt,
                    "status": status,
                    "itunes_collection_id": meta.get("itunes_collection_id"),
                    "itunes_collection_name": meta.get("itunes_collection_name"),
                    "storefront": meta.get("storefront"),
                    "manual": bool(meta.get("manual")),
                    "has_youtube_videos": has_yt,
                    "checked_at": meta.get("checked_at"),
                }
            )

        unmatched_list.sort(key=lambda r: (r["status"] != "unmatched", r["title"].casefold()))
        releases_list.sort(
            key=lambda r: (
                _STATUS_RANK.get(r["status"], 9),
                (r["matched_tracks"] / r["track_count"]) if r["track_count"] > 0 else 0.0,
                r["title"].casefold(),
            )
        )
        return {
            "total_releases": len(seen),
            "matched_releases": matched_rel,
            "partial_releases": partial_rel,
            "unmatched_releases": unmatched_rel,
            "unchecked_releases": unchecked_rel,
            "total_tracks": total_tracks,
            "matched_tracks": matched_tracks,
            "progress": self.progress.to_dict(),
            "unmatched": unmatched_list,
            "releases": releases_list,
        }

    def _collect_backfill_targets(self, *, force: bool = False) -> list[dict[str, Any]]:
        releases = self.store.list_releases()
        meta_map = self.store.list_release_preview_meta()
        seen: set[int] = set()
        targets: list[dict[str, Any]] = []
        for rel in releases:
            rid = int(rel["release_id"])
            if rid in seen:
                continue
            seen.add(rid)
            existing = meta_map.get(rid)
            if existing and existing.get("manual"):
                continue
            if not force and existing is not None and existing.get("status") == "matched":
                continue
            targets.append(rel)
        return targets

    async def _run_backfill(
        self,
        *,
        force: bool = False,
        targets: list[dict[str, Any]] | None = None,
    ) -> None:
        if targets is None:
            targets = self._collect_backfill_targets(force=force)
            self.progress = BackfillProgress(
                running=True,
                processed=0,
                total=len(targets),
                started_at=utc_now_iso(),
            )
        if not targets:
            self.progress.running = False
            self.progress.finished_at = utc_now_iso()
            return

        changed_any = False
        try:
            async with httpx.AsyncClient(
                transport=self._transport,
                timeout=self._timeout,
                headers={"User-Agent": "VinylManagement/1.0"},
            ) as client:
                for idx, rel in enumerate(targets, start=1):
                    rid = int(rel["release_id"])
                    self.progress.current_title = str(rel.get("title") or "")
                    try:
                        meta, matches = await self._find_best_previews(client, rel)
                        self.store.replace_release_track_previews(rid, meta, matches)
                        changed_any = True
                        status = meta["status"]
                        if status == "matched":
                            self.progress.matched_releases += 1
                        elif status == "partial":
                            self.progress.partial_releases += 1
                        else:
                            self.progress.unmatched_releases += 1
                    except asyncio.CancelledError:
                        raise
                    except Exception as exc:
                        self.progress.last_error = f"{rel.get('title')}: {str(exc)[:180]}"
                        logger.warning("Preview resolve failed for %s: %s", rid, exc)
                    self.progress.processed = idx
                    if idx % 10 == 0 and changed_any:
                        self._notify_changed()
        except asyncio.CancelledError:
            self.progress.last_error = "Cancelled"
            raise
        finally:
            self.progress.running = False
            self.progress.current_title = None
            self.progress.finished_at = utc_now_iso()
            if changed_any:
                self._notify_changed()

    def start_backfill(self, *, force: bool = False) -> dict[str, Any]:
        if self._backfill_task is not None and not self._backfill_task.done():
            return self.get_status()
        targets = self._collect_backfill_targets(force=force)
        now = utc_now_iso()
        if not targets:
            self.progress = BackfillProgress(
                running=False,
                processed=0,
                total=0,
                started_at=now,
                finished_at=now,
            )
            return self.get_status()
        self.progress = BackfillProgress(
            running=True,
            processed=0,
            total=len(targets),
            started_at=now,
        )
        loop = asyncio.get_running_loop()
        self._backfill_task = loop.create_task(self._run_backfill(force=force, targets=targets))
        return self.get_status()

    async def stop(self) -> None:
        if self._backfill_task is not None and not self._backfill_task.done():
            self._backfill_task.cancel()
            try:
                await self._backfill_task
            except asyncio.CancelledError:
                pass
        self._backfill_task = None
