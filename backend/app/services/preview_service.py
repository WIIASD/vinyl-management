from __future__ import annotations

import asyncio
import difflib
import json
import logging
import re
import time
import unicodedata
from dataclasses import dataclass, field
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
from app.services.llm_client import (
    LLM_NOT_CONFIGURED_DETAIL,
    LLMClient,
    LLMError,
    LLMNotConfiguredError,
    get_effective_default_llm_model,
)

logger = logging.getLogger(__name__)

ITUNES_SEARCH_URL = "https://itunes.apple.com/search"
ITUNES_LOOKUP_URL = "https://itunes.apple.com/lookup"
APPLE_MUSIC_WEB_BASE_URL = "https://music.apple.com"

_SERIALIZED_SERVER_DATA_RE = re.compile(
    r"""<script\b[^>]*\bid=["']serialized-server-data["'][^>]*>(.*?)</script>""",
    re.DOTALL | re.IGNORECASE,
)
_TRAILING_INT_RE = re.compile(r"(\d+)\s*$")
_TRACK_LOCKUP_ID_RE = re.compile(r"^track-lockup\s*-\s*(\d+)\s*-\s*(\d+)\s*$", re.I)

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
    "covers",
    "vgm covers",
    "piano collection",
    "piano collections",
    "piano sessions",
    "piano arrangement",
    "chill-synth",
    "lofi",
    "lo-fi",
    "synthwave",
    "orchestral tribute",
    "netflix",
    "8-bit",
    "8bit",
    "lullaby",
    "music box",
    "tribute",
    "originally performed by",
    "ringtone",
    "in the style of",
    "オルゴール",
    "metal version",
    "rock version",
    "classic mode",
    "remix",
    "live recording",
    "film concert",
)
_GENERIC_ALBUM_STOPWORDS = frozenset(
    {
        "original",
        "soundtrack",
        "music",
        "album",
        "vinyl",
        "edition",
        "collection",
        "single",
        "score",
        "series",
        "volume",
        "vol",
        "disc",
        "complete",
        "definitive",
        "selected",
        "selection",
        "the",
        "and",
        "from",
        "for",
        "of",
        "with",
        "ost",
        "ep",
        "lp",
        "best",
    }
)
_VARIOUS_ARTISTS = frozenset({"various", "various artists"})
_ALLOWED_LLM_MATCH_TYPES = frozenset({"translation", "romanization", "title_variant"})
_LATIN_WORD_RE = re.compile(r"[A-Za-z]{3,}")
_BILINGUAL_SPLIT_RE = re.compile(r"\s+(?:=|-)\s+")
_DURATION_EXEMPT_RE = re.compile(
    r"(?<![a-z])(?:tv|short|movie|full|extended|mix|medley)(?![a-z])|tvサイズ|ショート",
    re.I,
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
_AI_MAX_PLAN_TRACKS = 80
_AI_MAX_PLAN_ANCHORS = 10
_AI_MAX_PLAN_QUERIES = 12
_AI_ALIGN_CHUNK_SIZE = 40
_AI_MAX_SEED_ALBUMS = 3
_AI_MAX_EXPAND_SEEDS = 2
_AI_MAX_ANCHOR_CANDIDATES = 6
_AI_ANCHOR_AUTO_SCORE = 0.78
_AI_MAX_LOGS = 40
_AI_CONFIDENCE_SCORES = {"high": 0.92, "medium": 0.80}
# Calls kept back from anchoring so the discography pass can run: one lookup to
# learn the matched tracks' artistId, then the artist's albums and their songs.
_AI_DISCOGRAPHY_RESERVE = 3
_AI_MAX_DISCOGRAPHY_ARTISTS = 2
_AI_MAX_ARTIST_ID_TRACKS = 50
_AI_MAX_DISCOGRAPHY_COLLECTIONS = 40
_AI_DISCOGRAPHY_SINGLE_MAX_TRACKS = 6
_EXTERNAL_LISTEN_HOST_LABELS = {
    "open.spotify.com": "Spotify",
    "music.youtube.com": "YouTube Music",
    "youtube.com": "YouTube",
    "www.youtube.com": "YouTube",
    "m.youtube.com": "YouTube",
    "youtu.be": "YouTube",
    "bandcamp.com": "Bandcamp",
    "music.apple.com": "Apple Music",
    "soundcloud.com": "SoundCloud",
    "www.soundcloud.com": "SoundCloud",
}
_GENERIC_TRACK_TITLES = frozenset(
    {
        "intro",
        "introduction",
        "outro",
        "prologue",
        "epilogue",
        "interlude",
        "overture",
        "main theme",
        "opening",
        "opening theme",
        "ending",
        "ending theme",
        "credits",
        "end credits",
        "theme",
        "title",
        "title theme",
        "menu",
        "finale",
        "bonus track",
        "secret track",
        "hidden track",
        "untitled",
        "skit",
        "prelude",
        "postlude",
        "reprise",
        "instrumental",
        "game over",
        "foreboding",
        "fear",
        "プロローグ",
        "エピローグ",
        "オープニング",
        "エンディング",
        "イントロ",
        "アウトロ",
        "メインテーマ",
        "スタッフロール",
        "緊張",
        "ゲームオーバー",
        "間奏",
        "序曲",
    }
)
_GENERIC_TRACK_RE = re.compile(
    r"^(?:intro|outro|prologue|epilogue|interlude|overture|opening|ending|"
    r"credits|end credits|main theme|theme|title|title theme|menu|finale|"
    r"game over|foreboding|fear|"
    r"skit|prelude|postlude|reprise|untitled|bonus track|hidden track)"
    r"(?:\s*(?:i{1,3}|iv|v|vi{0,3}|\d+))?$",
    re.I,
)
_NUMERIC_TITLE_RE = re.compile(r"^(?:\d+|[ivxlcdm]+)$", re.I)
_APPLE_URL_RE = re.compile(
    r"https?://(?:music|itunes)\.apple\.com/(?:([a-z]{2})/)?album/(?:[^/?#]+/)?(?:id)?(\d{6,13})",
    re.I,
)
_APPLE_SONG_URL_RE = re.compile(
    r"https?://(?:music|itunes)\.apple\.com/(?:([a-z]{2})/)?song/(?:[^/?#]+/)?(?:id)?(\d{6,13})",
    re.I,
)
_APPLE_ALBUM_SONG_URL_RE = re.compile(
    r"https?://(?:music|itunes)\.apple\.com/(?:([a-z]{2})/)?album/[^?#]*[?&]i=(\d{6,13})",
    re.I,
)
_BARE_COLLECTION_ID_RE = re.compile(r"^(?:id)?(\d{6,13})$", re.I)
_VARIANT_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    (
        "instrumental",
        re.compile(
            r"(?<![a-z])(?:instrumental|off[\s_-]?vocal|karaoke)(?![a-z])"
            r"|(?<![a-z])inst\.?(?=\s*[\)\]\-–—]|$)"
            r"|オフボーカル|インストゥルメンタル",
            re.I,
        ),
    ),
    ("stripped", re.compile(r"(?<![a-z])stripped(?![a-z])", re.I)),
    (
        "acoustic",
        re.compile(r"(?<![a-z])acoustic(?![a-z])|アコースティック", re.I),
    ),
    (
        "remix",
        re.compile(r"(?<![a-z])(?:remix|rmx)(?![a-z])|リミックス", re.I),
    ),
    (
        "live",
        re.compile(
            r"[\(\[\-–—]\s*live\b|(?<![a-z])live\s+(?:ver(?:sion)?|recording|at)(?![a-z])",
            re.I,
        ),
    ),
    (
        "edit",
        re.compile(
            r"(?<![a-z])(?:tv\s*size|short\s*ver(?:sion)?|movie\s*edit|radio\s*edit)(?![a-z])"
            r"|tvサイズ|ショート",
            re.I,
        ),
    ),
    ("demo", re.compile(r"(?<![a-z])demo(?![a-z])", re.I)),
)
_STATUS_RANK = {
    "unmatched": 0,
    "partial": 1,
    "unchecked": 2,
    "matched": 3,
    "unavailable": 4,
}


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


def _extract_itunes_song_id(raw: str) -> tuple[int | None, str | None]:
    text = (raw or "").strip()
    if not text:
        return None, None
    bare = _BARE_COLLECTION_ID_RE.match(text)
    if bare:
        return int(bare.group(1)), None
    song_match = _APPLE_SONG_URL_RE.search(text)
    if song_match:
        sf_raw = (song_match.group(1) or "").lower()
        sf = sf_raw if sf_raw in _VALID_STOREFRONTS else None
        return int(song_match.group(2)), sf
    album_song_match = _APPLE_ALBUM_SONG_URL_RE.search(text)
    if album_song_match:
        sf_raw = (album_song_match.group(1) or "").lower()
        sf = sf_raw if sf_raw in _VALID_STOREFRONTS else None
        return int(album_song_match.group(2)), sf
    return None, None


def _is_extended_preview_url(url: str | None) -> bool:
    if not is_valid_preview_url(url):
        return False
    assert isinstance(url, str)
    try:
        parsed = urlparse(url.strip())
    except ValueError:
        return False
    return parsed.path.lower().endswith(".ep.m4a")


def _merge_itunes_and_web_tracks(
    itunes_tracks: list[dict[str, Any]],
    web_tracks: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    merged: list[dict[str, Any]] = [dict(t) for t in itunes_tracks if isinstance(t, dict)]
    if not web_tracks:
        return merged

    by_tid: dict[int, int] = {}
    by_pos: dict[tuple[int, int], int] = {}
    for idx, row in enumerate(merged):
        tid = _parse_positive_int(row.get("trackId"))
        if tid is not None and tid not in by_tid:
            by_tid[tid] = idx
        t_num = _parse_positive_int(row.get("trackNumber"))
        if t_num is not None:
            d_num = _parse_positive_int(row.get("discNumber")) or 1
            by_pos.setdefault((d_num, t_num), idx)

    for w in web_tracks:
        if not isinstance(w, dict):
            continue
        w_tid = _parse_positive_int(w.get("trackId"))
        w_disc = _parse_positive_int(w.get("discNumber")) or 1
        w_num = _parse_positive_int(w.get("trackNumber"))
        w_url = str(w.get("previewUrl") or "").strip()

        target_idx: int | None = None
        if w_tid is not None and w_tid in by_tid:
            target_idx = by_tid[w_tid]
        elif w_num is not None and (w_disc, w_num) in by_pos:
            target_idx = by_pos[(w_disc, w_num)]

        if target_idx is not None:
            existing = merged[target_idx]
            e_url = str(existing.get("previewUrl") or "").strip()
            if _is_extended_preview_url(w_url) and not _is_extended_preview_url(e_url):
                existing["previewUrl"] = w_url
            elif is_valid_preview_url(w_url) and not is_valid_preview_url(e_url):
                existing["previewUrl"] = w_url
        else:
            new_idx = len(merged)
            merged.append(dict(w))
            if w_tid is not None and w_tid not in by_tid:
                by_tid[w_tid] = new_idx
            if w_num is not None:
                by_pos.setdefault((w_disc, w_num), new_idx)

    return merged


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


def _external_listen_host(url: str | None) -> str | None:
    if not url or not isinstance(url, str):
        return None
    cleaned = url.strip()
    if not cleaned.startswith("https://") or any(ch.isspace() for ch in cleaned):
        return None
    try:
        parsed = urlparse(cleaned)
    except ValueError:
        return None
    if (
        parsed.scheme.lower() != "https"
        or parsed.username is not None
        or parsed.password is not None
    ):
        return None
    host = (parsed.hostname or "").strip().lower()
    if not host:
        return None
    if host in _EXTERNAL_LISTEN_HOST_LABELS:
        return host
    if host.endswith(".bandcamp.com") and len(host) > len(".bandcamp.com"):
        return host
    return None


def is_valid_external_listen_url(url: str | None) -> bool:
    return _external_listen_host(url) is not None


def infer_external_listen_label(url: str) -> str:
    host = _external_listen_host(url)
    if not host:
        return "External"
    if host in _EXTERNAL_LISTEN_HOST_LABELS:
        return _EXTERNAL_LISTEN_HOST_LABELS[host]
    if host.endswith(".bandcamp.com"):
        return "Bandcamp"
    return "External"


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


def _variant_tags(title: str) -> set[str]:
    norm = _normalize_text(title)
    if not norm:
        return set()
    return {tag for tag, pattern in _VARIANT_PATTERNS if pattern.search(norm)}


def _variant_penalty(discogs_title: str, candidate_title: str) -> float:
    d_tags = _variant_tags(discogs_title)
    c_tags = _variant_tags(candidate_title)
    if d_tags == c_tags:
        d_norm = _normalize_text(discogs_title)
        c_norm = _normalize_text(candidate_title)
        if _PAREN_SUFFIX_RE.search(c_norm) and not _PAREN_SUFFIX_RE.search(d_norm):
            return -0.02
        return 0.0
    penalty = 0.0
    added = c_tags - d_tags
    missing = d_tags - c_tags
    if "instrumental" in added:
        penalty -= 0.28
    if added - {"instrumental"}:
        penalty -= 0.18
    if missing:
        penalty -= 0.14
    return penalty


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


def _clean_matched_artist(raw: Any) -> str | None:
    if raw is None:
        return None
    cleaned = str(raw).strip()[:240]
    return cleaned or None


def _normalize_preview_row(row: dict[str, Any]) -> dict[str, Any]:
    tid_raw = row.get("itunes_track_id")
    matched_raw = row.get("matched_title")
    matched_title = str(matched_raw).strip() or None if matched_raw is not None else None
    matched_artist = _clean_matched_artist(row.get("matched_artist"))
    return {
        "track_index": int(row["track_index"]),
        "position": str(row.get("position") or "").strip(),
        "track_title": str(row.get("track_title") or "").strip(),
        "preview_url": str(row["preview_url"]).strip(),
        "itunes_track_id": int(tid_raw) if tid_raw is not None else None,
        "matched_title": matched_title,
        "matched_artist": matched_artist,
        "match_score": round(float(row.get("match_score") or 0.0), 3),
    }


def _build_proposal_item(
    row: dict[str, Any],
    *,
    source_album_id: int | None,
    source_album_name: str | None,
    source_artist_name: str | None,
    storefront: str,
    match_source: str = "deterministic",
) -> dict[str, Any]:
    base = _normalize_preview_row(row)
    return {
        **base,
        "source_album_id": int(source_album_id) if source_album_id is not None else None,
        "source_album_name": (
            str(source_album_name).strip() or None if source_album_name else None
        ),
        "source_artist_name": (
            str(source_artist_name).strip() or None if source_artist_name else None
        ),
        "storefront": _normalize_storefront(storefront),
        "match_source": "ai" if match_source == "ai" else "deterministic",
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


def _has_latin_words(text: str) -> bool:
    return bool(_LATIN_WORD_RE.search(text or ""))


def _has_cjk(text: str) -> bool:
    return bool(_CJK_RE.search(text or ""))


def _is_various_artist(name: str) -> bool:
    return clean_artist_name(name).lower() in _VARIOUS_ARTISTS


def _non_various_artists(artists: list[Any] | None) -> list[str]:
    out: list[str] = []
    for raw in artists or []:
        cleaned = clean_artist_name(str(raw)).strip()
        if cleaned and cleaned.lower() not in _VARIOUS_ARTISTS:
            out.append(cleaned)
    return out


def _is_various_release(rel: dict[str, Any]) -> bool:
    raw_artists = [str(a).strip() for a in (rel.get("artists") or []) if str(a).strip()]
    return bool(raw_artists) and all(_is_various_artist(a) for a in raw_artists)


def _meaningful_tokens(tokens: set[str]) -> set[str]:
    sig = {t for t in tokens if len(t) >= 2}
    return sig if sig else tokens


def _has_token_typo_match(ta: set[str], tb: set[str], *, min_ratio: float = 0.78) -> bool:
    if not ta or not tb or len(ta) != len(tb):
        return False
    matched_b: set[str] = set()
    for a_tok in ta:
        best_tok: str | None = None
        best_ratio = 0.0
        for b_tok in tb:
            if b_tok in matched_b:
                continue
            r = difflib.SequenceMatcher(None, a_tok, b_tok).ratio()
            if r > best_ratio:
                best_ratio = r
                best_tok = b_tok
        if best_tok is None or best_ratio < min_ratio:
            return False
        matched_b.add(best_tok)
    return True


def _distinctive_tokens(text: str) -> set[str]:
    out: set[str] = set()
    for tok in _tokens(unicodedata.normalize("NFKC", text or "")):
        if tok in _GENERIC_ALBUM_STOPWORDS or tok in _VARIOUS_ARTISTS:
            continue
        if _CJK_RE.search(tok):
            if len(tok) >= 2:
                out.add(tok)
        elif len(tok) >= 4:
            out.add(tok)
    return out


def _strip_album_stopwords(text: str) -> str:
    norm = unicodedata.normalize("NFKC", text or "").lower()
    raw_tokens = re.findall(r"[\w\u3040-\u30ff\u4e00-\u9fff\uac00-\ud7af]+", norm, re.U)
    kept = [
        tok
        for tok in raw_tokens
        if tok not in _GENERIC_ALBUM_STOPWORDS and tok not in _VARIOUS_ARTISTS
    ]
    return " ".join(kept)


def _text_similarity(a_forms: list[str], b_forms: list[str]) -> float:
    best = 0.0
    for a in a_forms:
        ta = _tokens(a)
        a_cjk = _has_cjk(a)
        ta_sig = _meaningful_tokens(ta)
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
            if (
                not a_cjk
                and not _has_cjk(b)
                and ta_sig
                and tb
            ):
                tb_sig = _meaningful_tokens(tb)
                if tb_sig and len(ta_sig & tb_sig) == 0:
                    if not _has_token_typo_match(ta_sig, tb_sig) and seq < 0.82:
                        score = min(score, 0.45)
            if score > best:
                best = score
    return best


def _is_album_relevant_to_release(
    rel: dict[str, Any],
    album_row: dict[str, Any],
    seed_queries: list[str] | tuple[str, ...] = (),
) -> bool:
    rel_title = str(rel.get("title") or "")
    coll_name = str(album_row.get("collectionName") or "")
    coll_artist = str(album_row.get("artistName") or "")
    if _has_noise_mismatch(coll_name, rel_title) or _has_noise_mismatch(coll_artist, rel_title):
        return False

    non_various_rel_artists = _non_various_artists(rel.get("artists"))
    clean_coll_artist = "" if _is_various_artist(coll_artist) else coll_artist
    cand_tokens = _distinctive_tokens(coll_name) | _distinctive_tokens(clean_coll_artist)
    ref_texts = [rel_title, *non_various_rel_artists, *(seed_queries or ())]
    ref_tokens: set[str] = set()
    for text in ref_texts:
        ref_tokens.update(_distinctive_tokens(text))
    if cand_tokens and ref_tokens and (cand_tokens & ref_tokens):
        return True

    stripped_rel_title = _strip_album_stopwords(rel_title)
    stripped_coll_name = _strip_album_stopwords(coll_name)
    if not stripped_rel_title or not stripped_coll_name:
        return False
    if not non_various_rel_artists:
        return (
            _text_similarity(
                _title_forms(stripped_rel_title),
                _title_forms(stripped_coll_name),
            )
            >= 0.62
        )
    rel_for_score = {
        **rel,
        "title": stripped_rel_title,
        "artists": non_various_rel_artists,
    }
    alb_for_score = {
        **album_row,
        "collectionName": stripped_coll_name,
        "artistName": clean_coll_artist,
    }
    return _score_album_candidate(rel_for_score, alb_for_score) >= 0.45


def _is_single_song_artist_or_album_plausible(
    rel: dict[str, Any],
    cand: dict[str, Any],
    seed_queries: list[str] | tuple[str, ...] = (),
) -> bool:
    rel_title = str(rel.get("title") or "").strip()
    c_coll = str(cand.get("collectionName") or "").strip()
    c_artist = str(cand.get("artistName") or "").strip()
    if _has_noise_mismatch(c_coll, rel_title) or _has_noise_mismatch(c_artist, rel_title):
        return False

    concrete_artists = [
        cleaned
        for raw in (rel.get("artists") or [])
        if str(raw) and not _is_various_artist(str(raw))
        for cleaned in (clean_artist_name(str(raw)).lower(),)
        if cleaned
    ]
    album_relevant = _is_album_relevant_to_release(
        rel,
        {"collectionName": c_coll, "artistName": c_artist},
        seed_queries,
    ) or bool(_distinctive_tokens(rel_title) & _distinctive_tokens(c_coll))

    if concrete_artists:
        if album_relevant:
            return True
        c_artist_clean = clean_artist_name(c_artist).lower()
        if not c_artist_clean or _is_various_artist(c_artist_clean):
            return False
        c_art_tokens = _distinctive_tokens(c_artist_clean)
        for ra in concrete_artists:
            if ra in c_artist_clean or c_artist_clean in ra:
                return True
            if difflib.SequenceMatcher(None, ra, c_artist_clean).ratio() >= 0.55:
                return True
            ra_tokens = _distinctive_tokens(ra)
            if ra_tokens and c_art_tokens and (ra_tokens & c_art_tokens):
                return True
        return False

    return album_relevant


def _aggregate_song_collections(
    results: list[Any],
    storefront: str,
) -> dict[int, dict[str, Any]]:
    buckets: dict[int, dict[str, Any]] = {}
    for row in results:
        if not isinstance(row, dict):
            continue
        wrapper = str(row.get("wrapperType") or "")
        kind = str(row.get("kind") or "")
        if wrapper and wrapper != "track" and kind != "song":
            continue
        cid_raw = row.get("collectionId")
        cname = str(row.get("collectionName") or "").strip()
        if cid_raw is None or isinstance(cid_raw, bool) or not cname:
            continue
        cid = int(cid_raw)
        bucket = buckets.get(cid)
        if bucket is None:
            bucket = {
                "collection_id": cid,
                "collection_name": cname,
                "artists": [],
                "artists_low": set(),
                "track_ids": set(),
                "song_hits": 0,
                "track_count": 0,
                "artwork_url": None,
                "release_date": None,
                "storefront": storefront,
                "collection_view_url": None,
            }
            buckets[cid] = bucket
        artist = str(row.get("artistName") or "").strip()
        if artist and artist.lower() not in bucket["artists_low"]:
            bucket["artists_low"].add(artist.lower())
            bucket["artists"].append(artist)
        tid_raw = row.get("trackId")
        if tid_raw is not None and not isinstance(tid_raw, bool):
            tid = int(tid_raw)
            if tid not in bucket["track_ids"]:
                bucket["track_ids"].add(tid)
                bucket["song_hits"] += 1
        else:
            bucket["song_hits"] += 1
        tc = int(row.get("trackCount") or 0)
        if tc > bucket["track_count"]:
            bucket["track_count"] = tc
        if bucket["artwork_url"] is None:
            art = str(row.get("artworkUrl100") or row.get("artworkUrl60") or "").strip()
            if _is_https_url(art):
                bucket["artwork_url"] = art
        if bucket["release_date"] is None:
            rd = str(row.get("releaseDate") or "").strip()
            if rd:
                bucket["release_date"] = rd
        if bucket["collection_view_url"] is None:
            vu = str(row.get("collectionViewUrl") or "").strip()
            if _is_https_url(vu):
                bucket["collection_view_url"] = vu

    out: dict[int, dict[str, Any]] = {}
    for cid, bucket in buckets.items():
        artists = bucket["artists"]
        artist_name = "Various Artists" if len(artists) > 1 else (artists[0] if artists else "")
        out[cid] = {
            "collection_id": cid,
            "collection_name": bucket["collection_name"],
            "artist_name": artist_name,
            "track_count": max(bucket["track_count"], bucket["song_hits"]),
            "song_hits": bucket["song_hits"],
            "artwork_url": bucket["artwork_url"],
            "release_date": bucket["release_date"],
            "storefront": storefront,
            "collection_view_url": bucket["collection_view_url"],
        }
    return out


def _parse_positive_int(raw: Any) -> int | None:
    if isinstance(raw, bool) or raw is None:
        return None
    if isinstance(raw, int):
        return raw if raw > 0 else None
    if isinstance(raw, str):
        cleaned = raw.strip()
        if cleaned.isdigit():
            val = int(cleaned)
            return val if val > 0 else None
    return None


def _resolve_apple_artwork_url(artwork: Any) -> str | None:
    raw: Any = None
    if isinstance(artwork, dict):
        raw = artwork.get("url") or artwork.get("template")
        if not raw and isinstance(artwork.get("dictionary"), dict):
            inner = artwork["dictionary"]
            raw = inner.get("url") or inner.get("template")
    elif isinstance(artwork, str):
        raw = artwork
    if not isinstance(raw, str):
        return None
    url = raw.strip()
    if not url:
        return None
    url = (
        url.replace("{w}", "100")
        .replace("{h}", "100")
        .replace("{c}", "bb")
        .replace("{f}", "jpg")
    )
    if url.endswith("100x100bb"):
        url = f"{url}.jpg"
    return url if _is_https_url(url) else None


def _extract_apple_title(node: dict[str, Any]) -> str:
    raw = node.get("title")
    if isinstance(raw, str) and raw.strip():
        return raw.strip()
    title_links = node.get("titleLinks")
    if isinstance(title_links, list) and title_links:
        first = title_links[0]
        if isinstance(first, dict):
            link_title = first.get("title")
            if isinstance(link_title, str) and link_title.strip():
                return link_title.strip()
    return ""


def _extract_apple_artist(node: dict[str, Any]) -> str:
    subtitle_links = node.get("subtitleLinks")
    if isinstance(subtitle_links, list) and subtitle_links:
        first = subtitle_links[0]
        if isinstance(first, dict):
            link_title = first.get("title")
            if isinstance(link_title, str) and link_title.strip():
                return link_title.strip()
    raw_artist = node.get("artistName")
    if isinstance(raw_artist, str) and raw_artist.strip():
        return raw_artist.strip()
    return ""


def _extract_apple_track_id(node: dict[str, Any]) -> int | None:
    raw_id = node.get("id")
    if isinstance(raw_id, int) and not isinstance(raw_id, bool) and raw_id > 0:
        return raw_id
    if isinstance(raw_id, str):
        m = _TRAILING_INT_RE.search(raw_id)
        if m:
            val = int(m.group(1))
            if val > 0:
                return val
    cd = node.get("contentDescriptor")
    if isinstance(cd, dict):
        idents = cd.get("identifiers")
        if isinstance(idents, dict):
            adam = _parse_positive_int(idents.get("storeAdamID"))
            if adam is not None:
                return adam
    return None


def _parse_apple_music_serialized_data(html: str) -> Any | None:
    if not html or not isinstance(html, str):
        return None
    match = _SERIALIZED_SERVER_DATA_RE.search(html)
    if not match:
        return None
    raw_json = match.group(1).strip()
    if not raw_json:
        return None
    try:
        return json.loads(raw_json)
    except (ValueError, TypeError):
        return None


def _extract_apple_music_album_tracks(
    data: Any,
    collection_id: int,
    storefront: str,
) -> tuple[dict[str, Any] | None, list[dict[str, Any]]]:
    if data is None:
        return None, []
    target_cid = int(collection_id)
    sf = _normalize_storefront(storefront)
    album_name = ""
    artist_name = ""
    artwork_url: str | None = None
    view_url: str | None = None
    header_track_count = 0
    saw_album_header = False

    raw_tracks: list[dict[str, Any]] = []
    seen_track_keys: set[tuple[Any, ...]] = set()

    stack: list[Any] = [data]
    while stack:
        node = stack.pop()
        if isinstance(node, dict):
            cd = node.get("contentDescriptor")
            if isinstance(cd, dict) and str(cd.get("kind") or "").strip().lower() == "album":
                idents = cd.get("identifiers")
                adam_id = (
                    _parse_positive_int(idents.get("storeAdamID"))
                    if isinstance(idents, dict)
                    else None
                )
                if adam_id == target_cid:
                    cand_title = _extract_apple_title(node)
                    cand_artist = _extract_apple_artist(node)
                    cand_art = _resolve_apple_artwork_url(node.get("artwork"))
                    raw_url = cd.get("url") or node.get("url")
                    cand_url = raw_url.strip() if _is_https_url(raw_url) else None
                    cand_tc = _parse_positive_int(node.get("trackCount")) or 0
                    if cand_title or cand_artist or cand_art or cand_url or cand_tc:
                        saw_album_header = True
                        if not album_name and cand_title:
                            album_name = cand_title
                        if not artist_name and cand_artist:
                            artist_name = cand_artist
                        if artwork_url is None and cand_art is not None:
                            artwork_url = cand_art
                        if view_url is None and cand_url is not None:
                            view_url = cand_url
                        if cand_tc > header_track_count:
                            header_track_count = cand_tc

            preview_url = node.get("previewUrl")
            if isinstance(preview_url, str) and is_valid_preview_url(preview_url):
                raw_id = node.get("id")
                lockup_match = (
                    _TRACK_LOCKUP_ID_RE.match(raw_id.strip())
                    if isinstance(raw_id, str)
                    else None
                )
                if lockup_match is None or int(lockup_match.group(1)) == target_cid:
                    track_name = str(node.get("title") or node.get("trackName") or "").strip()
                    if track_name:
                        track_id = _extract_apple_track_id(node)
                        disc_num = _parse_positive_int(node.get("discNumber")) or 1
                        track_num = _parse_positive_int(node.get("trackNumber"))
                        dur_raw = node.get("duration")
                        if dur_raw is None:
                            dur_raw = node.get("trackTimeMillis")
                        duration_ms = (
                            int(dur_raw)
                            if isinstance(dur_raw, (int, float))
                            and not isinstance(dur_raw, bool)
                            and dur_raw > 0
                            else None
                        )
                        t_artist = str(node.get("artistName") or "").strip()
                        if not t_artist:
                            t_artist = _extract_apple_artist(node)
                        t_coll = str(
                            node.get("collectionName") or node.get("albumName") or ""
                        ).strip()
                        dedup_key: tuple[Any, ...] = (
                            ("id", track_id)
                            if track_id is not None
                            else ("pos", disc_num, track_num, track_name.casefold())
                        )
                        if dedup_key not in seen_track_keys:
                            seen_track_keys.add(dedup_key)
                            raw_tracks.append(
                                {
                                    "track_id": track_id,
                                    "collection_name": t_coll,
                                    "artist_name": t_artist,
                                    "track_name": track_name,
                                    "track_number": track_num,
                                    "disc_number": disc_num,
                                    "duration_ms": duration_ms,
                                    "preview_url": preview_url.strip(),
                                }
                            )

            values = list(node.values())
            for item in reversed(values):
                if isinstance(item, (dict, list)):
                    stack.append(item)
        elif isinstance(node, list):
            for item in reversed(node):
                if isinstance(item, (dict, list)):
                    stack.append(item)

    if not saw_album_header and not raw_tracks:
        return None, []

    if not album_name:
        album_name = next((t["collection_name"] for t in raw_tracks if t["collection_name"]), "")
    if not artist_name:
        distinct_artists: list[str] = []
        seen_artists_low: set[str] = set()
        for t in raw_tracks:
            art = t["artist_name"]
            low = art.casefold()
            if art and low not in seen_artists_low:
                seen_artists_low.add(low)
                distinct_artists.append(art)
        if len(distinct_artists) > 1:
            artist_name = "Various Artists"
        elif distinct_artists:
            artist_name = distinct_artists[0]

    tracks = [
        {
            "wrapperType": "track",
            "kind": "song",
            "trackId": t["track_id"],
            "collectionId": target_cid,
            "collectionName": album_name or t["collection_name"],
            "artistName": t["artist_name"] or artist_name,
            "trackName": t["track_name"],
            "trackNumber": t["track_number"],
            "discNumber": t["disc_number"],
            "trackTimeMillis": t["duration_ms"],
            "previewUrl": t["preview_url"],
        }
        for t in raw_tracks
    ]
    tracks = _sort_itunes_tracks(tracks)

    album_meta = {
        "wrapperType": "collection",
        "collectionId": target_cid,
        "collectionName": album_name,
        "artistName": artist_name,
        "trackCount": max(header_track_count, len(tracks)),
        "artworkUrl100": artwork_url,
        "collectionViewUrl": view_url or f"{APPLE_MUSIC_WEB_BASE_URL}/{sf}/album/_/{target_cid}",
    }
    return album_meta, tracks


def _extract_apple_music_search_albums(
    data: Any,
    storefront: str,
    limit: int = 8,
) -> list[dict[str, Any]]:
    if data is None:
        return []
    sf = _normalize_storefront(storefront)
    safe_limit = max(1, int(limit))
    by_cid: dict[int, dict[str, Any]] = {}
    explicit_urls: set[int] = set()
    order: list[int] = []

    stack: list[Any] = [data]
    while stack:
        node = stack.pop()
        if isinstance(node, dict):
            cd = node.get("contentDescriptor")
            if isinstance(cd, dict) and str(cd.get("kind") or "").strip().lower() == "album":
                idents = cd.get("identifiers")
                row_cid = (
                    _parse_positive_int(idents.get("storeAdamID"))
                    if isinstance(idents, dict)
                    else None
                )
                if row_cid is not None:
                    title = _extract_apple_title(node)
                    if title:
                        artist = _extract_apple_artist(node)
                        artwork_url = _resolve_apple_artwork_url(node.get("artwork"))
                        raw_url = cd.get("url") or node.get("url")
                        has_explicit_url = _is_https_url(raw_url)
                        view_url = (
                            raw_url.strip()
                            if has_explicit_url
                            else f"{APPLE_MUSIC_WEB_BASE_URL}/{sf}/album/_/{row_cid}"
                        )
                        track_count = _parse_positive_int(node.get("trackCount")) or 0
                        existing = by_cid.get(row_cid)
                        if existing is None:
                            by_cid[row_cid] = {
                                "collection_id": row_cid,
                                "collection_name": title,
                                "artist_name": artist,
                                "track_count": track_count,
                                "artwork_url": artwork_url,
                                "release_date": None,
                                "storefront": sf,
                                "collection_view_url": view_url,
                            }
                            if has_explicit_url:
                                explicit_urls.add(row_cid)
                            order.append(row_cid)
                        else:
                            if not existing["artist_name"] and artist:
                                existing["artist_name"] = artist
                            if existing["artwork_url"] is None and artwork_url is not None:
                                existing["artwork_url"] = artwork_url
                            if track_count > existing["track_count"]:
                                existing["track_count"] = track_count
                            if row_cid not in explicit_urls and has_explicit_url:
                                existing["collection_view_url"] = view_url
                                explicit_urls.add(row_cid)

            values = list(node.values())
            for item in reversed(values):
                if isinstance(item, (dict, list)):
                    stack.append(item)
        elif isinstance(node, list):
            for item in reversed(node):
                if isinstance(item, (dict, list)):
                    stack.append(item)

    return [by_cid[cid] for cid in order[:safe_limit]]


def _search_album_rank_key(
    query: str,
    cand: dict[str, Any],
    song_hits: int,
    orig_idx: int,
) -> tuple[int, float, int, int, int, int, int]:
    q_clean = _clean_title_for_search(query) or query
    q_tokens = _distinctive_tokens(q_clean)
    cand_name = str(cand.get("collection_name") or "")
    cand_text = f"{cand_name} {cand.get('artist_name') or ''}"
    if q_tokens:
        c_tokens = _distinctive_tokens(cand_text)
    else:
        q_tokens = _tokens(unicodedata.normalize("NFKC", q_clean))
        c_tokens = _tokens(unicodedata.normalize("NFKC", cand_text))
    tok_overlap = (len(q_tokens & c_tokens) / max(1, len(q_tokens))) if q_tokens else 0.0
    title_sim = _text_similarity(
        _title_forms(q_clean),
        _title_forms(cand_name),
    )
    track_count = int(cand.get("track_count") or 0)
    cand_name_low = cand_name.strip().lower()
    is_multi_album = 1 if (track_count >= 4 or song_hits >= 2) else 0
    is_unknown_non_single = (
        track_count == 0
        and not cand_name_low.endswith(" - single")
        and not cand_name_low.endswith(" (single)")
    )
    is_not_single = 1 if (track_count >= 2 or song_hits >= 2 or is_unknown_non_single) else 0
    strong_match = 1 if (tok_overlap >= 0.5 or title_sim >= 0.65) else 0
    return (
        1 if (strong_match and (is_multi_album or is_unknown_non_single)) else 0,
        round(max(tok_overlap, title_sim), 3),
        is_multi_album,
        is_not_single,
        min(int(song_hits), 20),
        min(track_count, 50),
        -orig_idx,
    )


def _is_plausible_llm_track_pair(
    discogs_title: str,
    itunes_title: str,
    d_dur_ms: int | None,
    c_dur_ms: int | None,
    match_type: str,
) -> bool:
    mt = str(match_type or "").strip().lower()
    if mt not in _ALLOWED_LLM_MATCH_TYPES:
        return False
    if _has_noise_mismatch(itunes_title, discogs_title):
        return False
    if (
        d_dur_ms
        and c_dur_ms
        and d_dur_ms > 0
        and c_dur_ms > 0
        and abs(d_dur_ms - c_dur_ms) > 90000
    ):
        combined_titles = f"{discogs_title} {itunes_title}"
        if not _DURATION_EXEMPT_RE.search(combined_titles):
            return False

    d_parts = [discogs_title, *(p.strip() for p in _BILINGUAL_SPLIT_RE.split(discogs_title or ""))]
    d_latin_parts = [
        _strip_variant_suffix(p) or p
        for p in d_parts
        if p and _has_latin_words(_strip_variant_suffix(p))
    ]
    c_stripped = _strip_variant_suffix(itunes_title)
    c_has_latin = _has_latin_words(c_stripped)

    if d_latin_parts and c_has_latin:
        c_forms = _title_forms(itunes_title)
        c_toks: set[str] = set()
        for form in c_forms:
            c_toks.update(_tokens(form))
        c_sig = _meaningful_tokens(c_toks)
        c_dist = _distinctive_tokens(" ".join(c_forms))
        for part in d_latin_parts:
            d_forms = _title_forms(part)
            # Use strict > 0.45 so capped zero-overlap pairs (0.45) cannot pass
            if _text_similarity(d_forms, c_forms) > 0.45:
                return True
            d_toks: set[str] = set()
            for form in d_forms:
                d_toks.update(_tokens(form))
            d_dist = _distinctive_tokens(" ".join(d_forms))
            if d_dist & c_dist:
                return True
            if any(
                len(tok) >= 2
                and any(ch.isdigit() for ch in tok)
                and any(ch.isalpha() for ch in tok)
                for tok in (d_toks & c_toks)
            ):
                return True
            d_sig = _meaningful_tokens(d_toks)
            if _has_token_typo_match(d_sig, c_sig):
                return True
        return False

    if not d_latin_parts and not c_has_latin and _has_cjk(discogs_title) and _has_cjk(itunes_title):
        d_forms = _title_forms(discogs_title)
        c_forms = _title_forms(itunes_title)
        if _text_similarity(d_forms, c_forms) >= 0.40:
            return True
        d_cjk = set(_CJK_RE.findall(unicodedata.normalize("NFKC", discogs_title or "")))
        c_cjk = set(_CJK_RE.findall(unicodedata.normalize("NFKC", itunes_title or "")))
        min_needed = 1 if min(len(d_cjk), len(c_cjk)) <= 2 else 2
        return len(d_cjk & c_cjk) >= min_needed

    return True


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
        d_norm = _normalize_text(d_title)
        d_segs = [seg.strip() for seg in d_norm.split(" - ") if seg.strip()]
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
            c_norm = _normalize_text(c_title)
            c_segs = [seg.strip() for seg in c_norm.split(" - ") if seg.strip()]
            if (
                len(c_segs) >= 2
                and len(d_norm) >= 5
                and not _is_generic_track_title(d_norm)
                and d_norm in c_segs
            ) or (
                len(d_segs) >= 2
                and len(c_norm) >= 5
                and not _is_generic_track_title(c_norm)
                and c_norm in d_segs
            ):
                score = max(score, 0.86)

            # Duration match bonus (within ±8s); only boost non-capped pairs
            if score > 0.45:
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

            score = min(1.0, score) + _variant_penalty(d_title, c_title)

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
                    "matched_artist": _clean_matched_artist(best_cand.get("artistName")),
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
                "matched_artist": _clean_matched_artist(cand.get("artistName")),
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
                    "matched_artist": _clean_matched_artist(cand.get("artistName")),
                    "match_score": 0.72,
                }
            )
            matched_indices.add(track_index)

    matches.sort(key=lambda m: int(m["track_index"]))
    return matches


def _is_generic_track_title(title: str) -> bool:
    raw = title or ""
    if not _normalize_text(raw):
        return True
    parts = [raw, *(p.strip() for p in _BILINGUAL_SPLIT_RE.split(raw) if p.strip())]
    for part in parts:
        norm = _normalize_text(part)
        if not norm:
            continue
        stripped = _strip_variant_suffix(norm)
        for form in (norm, stripped):
            if not form:
                continue
            if form in _GENERIC_TRACK_TITLES:
                return True
            if _GENERIC_TRACK_RE.match(form) or _NUMERIC_TITLE_RE.match(form):
                return True
    return False


def _spread_bucket_indices(items: list[tuple[int, dict[str, Any]]]) -> list[int]:
    n = len(items)
    if n <= 2:
        return [idx for idx, _ in items]
    bucket_count = min(4, n)
    buckets: list[list[int]] = [[] for _ in range(bucket_count)]
    for pos, (track_index, _tr) in enumerate(items):
        buckets[(pos * bucket_count) // n].append(track_index)
    ordered: list[int] = []
    max_len = max(len(b) for b in buckets)
    for slot in range(max_len):
        for bucket in buckets:
            if slot < len(bucket):
                ordered.append(bucket[slot])
    return ordered


def _build_spread_anchor_order(playable: list[tuple[int, dict[str, Any]]]) -> list[int]:
    distinctive: list[tuple[int, dict[str, Any]]] = []
    generic: list[tuple[int, dict[str, Any]]] = []
    for item in playable:
        if _is_generic_track_title(str(item[1].get("title") or "")):
            generic.append(item)
        else:
            distinctive.append(item)
    return _spread_bucket_indices(distinctive) + _spread_bucket_indices(generic)


def _match_single_song_candidate_with_item(
    rel: dict[str, Any],
    track_index: int,
    tr: dict[str, Any],
    candidates: list[dict[str, Any]],
    *,
    min_score: float = _SONG_FALLBACK_THRESHOLD,
    seed_queries: list[str] | tuple[str, ...] = (),
) -> tuple[dict[str, Any], dict[str, Any]] | None:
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
        if not _is_single_song_artist_or_album_plausible(rel, cand, seed_queries):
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
        score = min(1.0, score) + _variant_penalty(d_title, c_title)
        if score > best_score:
            best_score = score
            best_cand = cand

    if best_cand is None or best_score < min_score:
        return None
    tid_raw = best_cand.get("trackId")
    row = {
        "track_index": track_index,
        "position": str(tr.get("position") or "").strip(),
        "track_title": d_title,
        "preview_url": str(best_cand["previewUrl"]).strip(),
        "itunes_track_id": int(tid_raw) if tid_raw is not None else None,
        "matched_title": str(best_cand.get("trackName") or "").strip() or None,
        "matched_artist": _clean_matched_artist(best_cand.get("artistName")),
        "match_score": round(min(1.0, max(0.0, best_score)), 3),
    }
    return best_cand, row


def _match_single_song_candidate(
    rel: dict[str, Any],
    track_index: int,
    tr: dict[str, Any],
    candidates: list[dict[str, Any]],
) -> dict[str, Any] | None:
    hit = _match_single_song_candidate_with_item(rel, track_index, tr, candidates)
    return hit[1] if hit is not None else None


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


@dataclass
class AIAssistProgressData:
    running: bool = False
    release_id: int | None = None
    release_title: str | None = None
    phase: str = "idle"
    step_message: str | None = None
    merge: bool = True
    matched_before: int = 0
    matched_now: int = 0
    total_tracks: int = 0
    itunes_calls: int = 0
    max_itunes_calls: int = 28
    llm_calls: int = 0
    cost_usd: float = 0.0
    discovered_albums: list[str] = field(default_factory=list)
    proposed_matches: list[dict[str, Any]] = field(default_factory=list)
    logs: list[str] = field(default_factory=list)
    last_error: str | None = None
    started_at: str | None = None
    finished_at: str | None = None

    def to_dict(self) -> dict[str, Any]:
        return {
            "running": self.running,
            "release_id": self.release_id,
            "release_title": self.release_title,
            "phase": self.phase,
            "step_message": self.step_message,
            "merge": self.merge,
            "matched_before": self.matched_before,
            "matched_now": self.matched_now,
            "total_tracks": self.total_tracks,
            "itunes_calls": self.itunes_calls,
            "max_itunes_calls": self.max_itunes_calls,
            "llm_calls": self.llm_calls,
            "cost_usd": round(self.cost_usd, 6),
            "discovered_albums": list(self.discovered_albums),
            "proposed_matches": list(self.proposed_matches),
            "logs": list(self.logs),
            "last_error": self.last_error,
            "started_at": self.started_at,
            "finished_at": self.finished_at,
        }


def attach_previews_to_tracklist(
    tracklist: list[dict[str, Any]],
    previews_by_index: dict[int, dict[str, Any]],
    *,
    include_match_meta: bool = False,
) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for idx, tr in enumerate(tracklist):
        if not isinstance(tr, dict):
            continue
        item = dict(tr)
        pv = previews_by_index.get(idx)
        url = pv.get("preview_url") if pv else None
        valid_url = is_valid_preview_url(url)
        item["preview_url"] = str(url) if valid_url else None
        if include_match_meta:
            if valid_url and pv:
                mt_raw = pv.get("matched_title")
                item["matched_title"] = (
                    str(mt_raw).strip() or None if mt_raw is not None else None
                )
                item["matched_artist"] = _clean_matched_artist(pv.get("matched_artist"))
                ms_raw = pv.get("match_score")
                item["match_score"] = (
                    round(float(ms_raw), 3) if isinstance(ms_raw, (int, float)) else None
                )
            else:
                item["matched_title"] = None
                item["matched_artist"] = None
                item["match_score"] = None
        out.append(item)
    return out


class PreviewService:
    """Resolves official Apple Music/iTunes preview URLs and caches them in SQLite."""

    def __init__(
        self,
        store: VinylStore,
        *,
        llm_client: LLMClient | None = None,
        transport: httpx.AsyncBaseTransport | None = None,
        min_interval_seconds: float = 2.6,
        backoff_delays: tuple[float, ...] = _BACKOFF_DELAYS,
        timeout_seconds: float = 15.0,
        on_previews_changed: Callable[[], None] | None = None,
    ) -> None:
        self.store = store
        self.llm_client = llm_client
        self._transport = transport
        self._min_interval = max(0.0, float(min_interval_seconds))
        self._backoff_delays = backoff_delays
        self._timeout = timeout_seconds
        self._on_previews_changed = on_previews_changed
        self._rate_lock = asyncio.Lock()
        self._last_request_at = 0.0
        self._web_rate_lock = asyncio.Lock()
        self._last_web_request_at = 0.0
        self._backfill_task: asyncio.Task[None] | None = None
        self.progress = BackfillProgress()
        self._ai_assist_task: asyncio.Task[None] | None = None
        self.ai_assist = AIAssistProgressData()

    @property
    def _llm_configured(self) -> bool:
        return bool(self.llm_client is not None and self.llm_client.is_configured)

    def _effective_llm_model(self) -> str | None:
        if self.llm_client is None:
            return None
        return get_effective_default_llm_model(self.store, self.llm_client)

    def _append_ai_log(self, message: str) -> None:
        cleaned = str(message or "").strip()[:240]
        if not cleaned:
            return
        self.ai_assist.logs.append(cleaned)
        if len(self.ai_assist.logs) > _AI_MAX_LOGS:
            self.ai_assist.logs = self.ai_assist.logs[-_AI_MAX_LOGS:]

    def _record_llm_usage(self, usage: dict[str, Any] | None) -> None:
        self.ai_assist.llm_calls += 1
        if not usage:
            return
        raw_cost = usage.get("cost_usd")
        if isinstance(raw_cost, (int, float)) and raw_cost > 0:
            self.ai_assist.cost_usd = round(self.ai_assist.cost_usd + float(raw_cost), 6)

    async def _llm_plan_release(
        self,
        rel: dict[str, Any],
        remaining: list[tuple[int, dict[str, Any]]],
    ) -> tuple[list[dict[str, str]], list[int], dict[int, dict[str, Any]]]:
        if not self._llm_configured or self.llm_client is None or not remaining:
            return [], [], {}

        headings = [
            str(tr.get("title") or "").strip()
            for tr in (rel.get("tracklist") or [])
            if isinstance(tr, dict)
            and str(tr.get("type") or "track") == "heading"
            and str(tr.get("title") or "").strip()
        ][:16]
        tracks_payload = [
            {
                "i": idx,
                "p": str(tr.get("position") or "").strip(),
                "t": str(tr.get("title") or "").strip(),
                "d": str(tr.get("duration") or "").strip(),
            }
            for idx, tr in remaining[:_AI_MAX_PLAN_TRACKS]
        ]
        user_payload = {
            "title": str(rel.get("title") or "").strip(),
            "artists": [clean_artist_name(str(a)) for a in (rel.get("artists") or []) if str(a)],
            "year": rel.get("year"),
            "styles": [str(s) for s in (rel.get("styles") or [])][:10],
            "headings": headings,
            "tracks": tracks_payload,
        }
        messages = [
            {
                "role": "system",
                "content": (
                    "You plan iTunes/Apple Music catalog searches for a vinyl release. "
                    "NEVER invent URLs. Return strict JSON with keys:\n"
                    '- "seed_albums": up to 3 objects {"query": str, '
                    '"storefront": "us"|"jp"|"hk"|"tw"|"gb"} for the best matching digital '
                    "album(s) (especially when a vinyl boxset combines multiple OSTs).\n"
                    '- "anchor_order": up to 10 track indices "i" to search first '
                    "(pick distinctive non-generic titles spread across sides/discs).\n"
                    '- "track_queries": ONLY for those anchor indices (max 12), array of '
                    '{"i": int, "query": str, "alt_query": str|null, '
                    '"storefront": "us"|"jp"|"hk"|"tw"|"gb"} with clean song search terms.'
                ),
            },
            {"role": "user", "content": json.dumps(user_payload, ensure_ascii=False)},
        ]
        try:
            parsed, usage = await self.llm_client.chat_json(
                messages,
                max_tokens=2200,
                temperature=0.0,
                model=self._effective_llm_model(),
            )
            self._record_llm_usage(usage)
        except LLMError as exc:
            logger.warning("AI release planner failed for %s: %s", rel.get("release_id"), exc)
            self._append_ai_log(f"Planner skipped: {str(exc)[:100]}")
            return [], [], {}

        valid_indices = {idx for idx, _ in remaining}
        seed_albums: list[dict[str, str]] = []
        for raw_seed in (parsed.get("seed_albums") or [])[:_AI_MAX_SEED_ALBUMS]:
            if not isinstance(raw_seed, dict):
                continue
            query = str(raw_seed.get("query") or "").strip()[:180]
            if not query:
                continue
            seed_albums.append(
                {
                    "query": query,
                    "storefront": _normalize_storefront(raw_seed.get("storefront")),
                }
            )

        anchor_order: list[int] = []
        seen_anchors: set[int] = set()
        for raw_idx in parsed.get("anchor_order") or []:
            if isinstance(raw_idx, bool) or not isinstance(raw_idx, int):
                continue
            if raw_idx in valid_indices and raw_idx not in seen_anchors:
                seen_anchors.add(raw_idx)
                anchor_order.append(raw_idx)
                if len(anchor_order) >= _AI_MAX_PLAN_ANCHORS:
                    break

        anchor_set = set(anchor_order)
        raw_tqs = parsed.get("track_queries") or []
        prioritized_tqs = sorted(
            (item for item in raw_tqs if isinstance(item, dict)),
            key=lambda item: (0 if item.get("i") in anchor_set else 1),
        )
        track_queries: dict[int, dict[str, Any]] = {}
        for raw_tq in prioritized_tqs:
            if len(track_queries) >= _AI_MAX_PLAN_QUERIES:
                break
            raw_idx = raw_tq.get("i")
            if isinstance(raw_idx, bool) or not isinstance(raw_idx, int):
                continue
            if raw_idx not in valid_indices or raw_idx in track_queries:
                continue
            query = str(raw_tq.get("query") or "").strip()[:180]
            if not query:
                continue
            alt_raw = raw_tq.get("alt_query")
            alt_query = str(alt_raw).strip()[:180] if isinstance(alt_raw, str) else ""
            track_queries[raw_idx] = {
                "query": query,
                "alt_query": alt_query or None,
                "storefront": _normalize_storefront(raw_tq.get("storefront")),
            }

        return seed_albums, anchor_order, track_queries

    async def _llm_pick_anchor_song(
        self,
        rel: dict[str, Any],
        track: dict[str, Any],
        candidates: list[dict[str, Any]],
        *,
        seed_queries: list[str] | tuple[str, ...] = (),
    ) -> dict[str, Any] | None:
        if not self._llm_configured or self.llm_client is None or not candidates:
            return None

        valid_by_tid: dict[int, dict[str, Any]] = {}
        compact_cands: list[dict[str, Any]] = []
        for cand in candidates:
            tid_raw = cand.get("trackId")
            if tid_raw is None or isinstance(tid_raw, bool):
                continue
            if not is_valid_preview_url(cand.get("previewUrl")):
                continue
            tid = int(tid_raw)
            if tid in valid_by_tid:
                continue
            valid_by_tid[tid] = cand
            compact_cands.append(
                {
                    "track_id": tid,
                    "track_name": str(cand.get("trackName") or "").strip(),
                    "artist_name": str(cand.get("artistName") or "").strip(),
                    "collection_name": str(cand.get("collectionName") or "").strip(),
                    "duration_ms": int(cand.get("trackTimeMillis") or 0),
                }
            )
            if len(compact_cands) >= _AI_MAX_ANCHOR_CANDIDATES:
                break

        if not compact_cands:
            return None

        user_payload = {
            "release_title": str(rel.get("title") or "").strip(),
            "release_artists": [
                clean_artist_name(str(a)) for a in (rel.get("artists") or []) if str(a)
            ],
            "track": {
                "position": str(track.get("position") or "").strip(),
                "title": str(track.get("title") or "").strip(),
                "duration": str(track.get("duration") or "").strip(),
            },
            "candidates": compact_cands,
        }
        messages = [
            {
                "role": "system",
                "content": (
                    "Select the real original recording matching the vinyl track. "
                    "Require EITHER a matching artist/composer OR a matching soundtrack/album "
                    "title from the release; REJECT songs from unrelated artists and unrelated "
                    "albums even if the track title and duration match. "
                    "Handle Japanese/English/romaji cross-script titles and duration clues. "
                    "Reject karaoke, covers, tributes, piano/8-bit/lullaby arrangements. "
                    "NEVER invent IDs or URLs. Return strict JSON: "
                    '{"track_id": <int from candidates or null>}.'
                ),
            },
            {"role": "user", "content": json.dumps(user_payload, ensure_ascii=False)},
        ]
        try:
            parsed, usage = await self.llm_client.chat_json(
                messages,
                max_tokens=300,
                temperature=0.0,
                model=self._effective_llm_model(),
            )
            self._record_llm_usage(usage)
        except LLMError as exc:
            logger.warning("AI anchor pick failed for %s: %s", rel.get("release_id"), exc)
            return None

        picked_tid = parsed.get("track_id")
        if isinstance(picked_tid, bool) or not isinstance(picked_tid, int):
            return None
        picked = valid_by_tid.get(picked_tid)
        if picked is None:
            return None
        if not _is_single_song_artist_or_album_plausible(rel, picked, seed_queries):
            self._append_ai_log(
                f"Rejected implausible AI anchor '{picked.get('trackName')}' "
                f"({picked.get('artistName')} / {picked.get('collectionName')})"
            )
            return None
        return picked

    async def _llm_align_album_tracks(
        self,
        rel: dict[str, Any],
        remaining: list[tuple[int, dict[str, Any]]],
        itunes_tracks: list[dict[str, Any]],
        *,
        excluded_track_ids: set[int] | None = None,
        raise_on_llm_error: bool = False,
    ) -> list[dict[str, Any]]:
        if not self._llm_configured or self.llm_client is None or not remaining:
            return []

        excluded = set(excluded_track_ids) if excluded_track_ids else set()
        sorted_cands = _sort_itunes_tracks(itunes_tracks)
        cand_by_tid: dict[int, dict[str, Any]] = {}
        for cand in sorted_cands:
            tid_raw = cand.get("trackId")
            if tid_raw is None or isinstance(tid_raw, bool):
                continue
            tid = int(tid_raw)
            if tid in excluded or tid in cand_by_tid:
                continue
            if not is_valid_preview_url(cand.get("previewUrl")):
                continue
            cand_by_tid[tid] = cand

        if not cand_by_tid:
            return []

        used_indices: set[int] = set()
        used_tids: set[int] = set(excluded)
        aligned: list[dict[str, Any]] = []
        rel_title = str(rel.get("title") or "").strip()
        rel_artists = [clean_artist_name(str(a)) for a in (rel.get("artists") or []) if str(a)]

        for offset in range(0, len(remaining), _AI_ALIGN_CHUNK_SIZE):
            chunk = remaining[offset : offset + _AI_ALIGN_CHUNK_SIZE]
            chunk_map = {idx: tr for idx, tr in chunk}
            available_itunes = [
                {
                    "tid": tid,
                    "n": int(c.get("trackNumber") or 0),
                    "t": str(c.get("trackName") or "").strip(),
                    "a": str(c.get("artistName") or "").strip(),
                    "d": int(c.get("trackTimeMillis") or 0),
                }
                for tid, c in cand_by_tid.items()
                if tid not in used_tids
            ]
            if not available_itunes:
                break
            discogs_payload = [
                {
                    "i": idx,
                    "p": str(tr.get("position") or "").strip(),
                    "t": str(tr.get("title") or "").strip(),
                    "d": str(tr.get("duration") or "").strip(),
                }
                for idx, tr in chunk
            ]
            user_payload = {
                "release_title": rel_title,
                "artists": rel_artists,
                "discogs": discogs_payload,
                "itunes": available_itunes,
            }
            messages = [
                {
                    "role": "system",
                    "content": (
                        "Align Discogs vinyl tracks to real iTunes album tracks. "
                        "Only pair exact translations, romanizations, or title variants. "
                        "Use duration (ms vs mm:ss) as a sanity check, NOT sole proof. "
                        "Bad examples to NEVER pair: "
                        "Snow in Summer != Significance, Cats On Mars != Farewell Blues, "
                        "Sexy Magic != Wake Up, Theme of Gebel != Found You, "
                        "Kaine / Salvation != Birth of a Wish. "
                        "NEVER pair by mood, theme, or list order; "
                        'return {"matches": []} if none truly match. '
                        "NEVER invent track IDs or URLs. Return strict JSON: "
                        '{"matches": [{"i": int, "tid": int, '
                        '"mt": "translation"|"romanization"|"title_variant", '
                        '"c": "high"|"medium"}]}.'
                    ),
                },
                {"role": "user", "content": json.dumps(user_payload, ensure_ascii=False)},
            ]
            try:
                parsed, usage = await self.llm_client.chat_json(
                    messages,
                    max_tokens=2400,
                    temperature=0.0,
                    model=self._effective_llm_model(),
                )
                self._record_llm_usage(usage)
            except LLMError as exc:
                if raise_on_llm_error:
                    raise
                logger.warning("AI album alignment failed for %s: %s", rel.get("release_id"), exc)
                self._append_ai_log(f"AI alignment skipped: {str(exc)[:100]}")
                continue

            rejected_hallucinations = 0
            for item in parsed.get("matches") or []:
                if not isinstance(item, dict):
                    continue
                idx = item.get("i")
                tid = item.get("tid")
                conf = str(item.get("c") or "").strip().lower()
                match_type = str(item.get("mt") or "").strip().lower()
                if isinstance(idx, bool) or not isinstance(idx, int):
                    continue
                if isinstance(tid, bool) or not isinstance(tid, int):
                    continue
                if conf != "high":
                    continue
                if idx not in chunk_map or idx in used_indices:
                    continue
                if tid not in cand_by_tid or tid in used_tids:
                    continue
                cand = cand_by_tid[tid]
                preview_url = str(cand.get("previewUrl") or "").strip()
                if not is_valid_preview_url(preview_url):
                    continue
                tr = chunk_map[idx]
                d_title = str(tr.get("title") or "").strip()
                c_title = str(cand.get("trackName") or "").strip()
                d_dur_ms = _parse_duration_ms(tr.get("duration"))
                c_dur_raw = cand.get("trackTimeMillis")
                c_dur_ms = (
                    int(c_dur_raw)
                    if isinstance(c_dur_raw, (int, float)) and c_dur_raw > 0
                    else None
                )
                if not _is_plausible_llm_track_pair(
                    d_title, c_title, d_dur_ms, c_dur_ms, match_type
                ):
                    rejected_hallucinations += 1
                    continue
                used_indices.add(idx)
                used_tids.add(tid)
                aligned.append(
                    {
                        "track_index": idx,
                        "position": str(tr.get("position") or "").strip(),
                        "track_title": d_title,
                        "preview_url": preview_url,
                        "itunes_track_id": tid,
                        "matched_title": c_title or None,
                        "matched_artist": _clean_matched_artist(cand.get("artistName")),
                        "match_score": _AI_CONFIDENCE_SCORES[conf],
                        "match_source": "ai",
                    }
                )
            if rejected_hallucinations > 0:
                self._append_ai_log(
                    f"Filtered {rejected_hallucinations} implausible AI pair(s)"
                )

        aligned.sort(key=lambda m: int(m["track_index"]))
        return aligned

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

    async def _matched_artist_ids(
        self,
        client: httpx.AsyncClient,
        track_ids: list[int],
        storefront: str,
    ) -> list[int]:
        """Artist ids behind already-matched tracks, most frequent first."""
        self.ai_assist.itunes_calls += 1
        data = await self._itunes_get_json(
            client,
            ITUNES_LOOKUP_URL,
            {
                "id": ",".join(str(t) for t in track_ids[:_AI_MAX_ARTIST_ID_TRACKS]),
                "country": storefront,
            },
        )
        counts: dict[int, int] = {}
        for row in data.get("results") or []:
            if not isinstance(row, dict) or row.get("wrapperType") != "track":
                continue
            artist_id = _parse_positive_int(row.get("artistId"))
            if artist_id is not None:
                counts[artist_id] = counts.get(artist_id, 0) + 1
        ranked = sorted(counts, key=lambda a: -counts[a])
        return ranked[:_AI_MAX_DISCOGRAPHY_ARTISTS]

    async def _discography_single_tracks(
        self,
        client: httpx.AsyncClient,
        rel: dict[str, Any],
        artist_id: int,
        storefront: str,
        skip_collections: set[int],
        max_itunes_calls: int,
    ) -> list[dict[str, Any]]:
        """Songs from an artist's singles and EPs, whatever script their titles use."""
        self.ai_assist.itunes_calls += 1
        albums = await self._itunes_get_json(
            client,
            ITUNES_LOOKUP_URL,
            {"id": artist_id, "entity": "album", "limit": 200, "country": storefront},
        )
        rel_title = str(rel.get("title") or "")
        collection_ids: list[int] = []
        for row in albums.get("results") or []:
            if not isinstance(row, dict) or row.get("wrapperType") != "collection":
                continue
            cid = _parse_positive_int(row.get("collectionId"))
            track_count = _parse_positive_int(row.get("trackCount")) or 0
            if cid is None or cid in skip_collections or cid in collection_ids:
                continue
            if not 0 < track_count <= _AI_DISCOGRAPHY_SINGLE_MAX_TRACKS:
                continue
            if _has_noise_mismatch(str(row.get("collectionName") or ""), rel_title):
                continue
            collection_ids.append(cid)
            if len(collection_ids) >= _AI_MAX_DISCOGRAPHY_COLLECTIONS:
                break
        if not collection_ids or self.ai_assist.itunes_calls >= max_itunes_calls:
            return []

        self.ai_assist.itunes_calls += 1
        songs = await self._itunes_get_json(
            client,
            ITUNES_LOOKUP_URL,
            {
                "id": ",".join(str(c) for c in collection_ids),
                "entity": "song",
                "limit": 200,
                "country": storefront,
            },
        )
        tracks: list[dict[str, Any]] = []
        for row in songs.get("results") or []:
            if not isinstance(row, dict) or row.get("wrapperType") != "track":
                continue
            if _parse_positive_int(row.get("trackId")) is None:
                continue
            if not is_valid_preview_url(row.get("previewUrl")):
                continue
            tracks.append(row)
        return tracks

    async def _apple_music_web_get_html(
        self,
        client: httpx.AsyncClient,
        url: str,
        params: dict[str, Any] | None = None,
    ) -> str | None:
        web_interval = min(self._min_interval, 0.4) if self._min_interval > 0 else 0.0
        try:
            async with self._web_rate_lock:
                if web_interval > 0:
                    elapsed = time.monotonic() - self._last_web_request_at
                    wait_for = web_interval - elapsed
                    if wait_for > 0:
                        await asyncio.sleep(wait_for)
                self._last_web_request_at = time.monotonic()
            resp = await client.get(
                url,
                params=params,
                headers={"Accept": "text/html,application/xhtml+xml"},
                follow_redirects=True,
            )
            if resp.status_code != 200:
                logger.debug("Apple Music web returned %d for %s", resp.status_code, url)
                return None
            return resp.text
        except (httpx.HTTPError, ValueError) as exc:
            logger.debug("Apple Music web request failed for %s: %s", url, exc)
            return None

    async def _fetch_apple_music_album_tracks(
        self,
        client: httpx.AsyncClient,
        collection_id: int,
        storefront: str,
    ) -> tuple[dict[str, Any] | None, list[dict[str, Any]]]:
        sf = _normalize_storefront(storefront)
        url = f"{APPLE_MUSIC_WEB_BASE_URL}/{sf}/album/_/{int(collection_id)}"
        html = await self._apple_music_web_get_html(client, url)
        if not html:
            return None, []
        data = _parse_apple_music_serialized_data(html)
        if data is None:
            return None, []
        try:
            return _extract_apple_music_album_tracks(data, int(collection_id), sf)
        except (ValueError, TypeError, KeyError) as exc:
            logger.debug("Apple Music album parse failed for %s (%s): %s", collection_id, sf, exc)
            return None, []

    async def _lookup_album_tracks_with_web(
        self,
        client: httpx.AsyncClient,
        collection_id: int,
        storefront: str,
    ) -> tuple[dict[str, Any] | None, list[dict[str, Any]]]:
        sf = _normalize_storefront(storefront)
        cid = int(collection_id)
        data = await self._itunes_get_json(
            client,
            ITUNES_LOOKUP_URL,
            {"id": cid, "entity": "song", "country": sf, "limit": 200},
        )
        results = [r for r in (data.get("results") or []) if isinstance(r, dict)]
        album_row = next((r for r in results if r.get("wrapperType") == "collection"), None)
        tracks = [
            r for r in results if r.get("wrapperType") == "track" or r.get("kind") == "song"
        ]
        web_album, web_tracks = await self._fetch_apple_music_album_tracks(client, cid, sf)
        if web_tracks:
            tracks = _merge_itunes_and_web_tracks(tracks, web_tracks)
        if web_album is not None:
            if album_row is None:
                album_row = web_album
            else:
                updated = dict(album_row)
                if not str(updated.get("collectionName") or "").strip() and web_album.get(
                    "collectionName"
                ):
                    updated["collectionName"] = web_album.get("collectionName")
                if not str(updated.get("artistName") or "").strip() and web_album.get(
                    "artistName"
                ):
                    updated["artistName"] = web_album.get("artistName")
                web_tc = _parse_positive_int(web_album.get("trackCount")) or 0
                if web_tc > int(updated.get("trackCount") or 0):
                    updated["trackCount"] = web_tc
                album_row = updated
        return album_row, tracks

    async def _search_apple_music_web_albums(
        self,
        client: httpx.AsyncClient,
        query: str,
        storefront: str,
        limit: int = 8,
    ) -> list[dict[str, Any]]:
        clean_query = (query or "").strip()
        if not clean_query:
            return []
        sf = _normalize_storefront(storefront)
        url = f"{APPLE_MUSIC_WEB_BASE_URL}/{sf}/search"
        html = await self._apple_music_web_get_html(client, url, params={"term": clean_query})
        if not html:
            return []
        data = _parse_apple_music_serialized_data(html)
        if data is None:
            return []
        try:
            return _extract_apple_music_search_albums(data, sf, limit=limit)
        except (ValueError, TypeError, KeyError) as exc:
            logger.debug("Apple Music search parse failed for %r (%s): %s", clean_query, sf, exc)
            return []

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
            has_strong_multi = any(
                sc >= 0.72
                and (
                    (alb.get("trackCount") is None and sc >= 0.82)
                    or int(alb.get("trackCount") or 0) >= 4
                )
                for sc, _sf, alb in candidates_by_sf.get(sf, [])
            )
            if _is_various_release(rel) or not has_strong_multi:
                song_term = _clean_title_for_search(str(rel.get("title") or ""))
                if song_term:
                    song_data = await self._itunes_get_json(
                        client,
                        ITUNES_SEARCH_URL,
                        {
                            "term": song_term,
                            "media": "music",
                            "entity": "song",
                            "country": sf,
                            "limit": 25,
                        },
                    )
                    agg_colls = _aggregate_song_collections(
                        song_data.get("results") or [], sf
                    )
                    for cid, agg in agg_colls.items():
                        if cid in seen_cids:
                            continue
                        synth_alb = {
                            "collectionId": cid,
                            "collectionName": agg["collection_name"],
                            "artistName": agg["artist_name"],
                            "trackCount": agg["track_count"],
                        }
                        score = _score_album_candidate(rel, synth_alb)
                        if score < 0.45:
                            continue
                        seen_cids.add(cid)
                        candidates_by_sf.setdefault(sf, []).append((score, sf, synth_alb))

        eval_queue: list[tuple[float, str, dict[str, Any]]] = []
        per_sf_lists = [
            sorted(
                items,
                key=lambda item: (
                    round(item[0], 4),
                    1 if int(item[2].get("trackCount") or 0) >= 4 else 0,
                    int(item[2].get("trackCount") or 0),
                ),
                reverse=True,
            )[:_MAX_ALBUM_CANDIDATES_PER_STOREFRONT]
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
            web_album_row, tracks = await self._lookup_album_tracks_with_web(client, cid, sf)
            if web_album_row is not None and not str(alb.get("collectionName") or "").strip():
                alb = {
                    **alb,
                    "collectionName": web_album_row.get("collectionName"),
                    "artistName": alb.get("artistName") or web_album_row.get("artistName"),
                }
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
        existing_meta = self.store.get_release_preview_meta(release_id)
        if existing_meta and existing_meta.get("status") == "unavailable":
            raise ValueError(
                "Release is marked Not on Apple Music. Restore it first before searching previews."
            )
        async with httpx.AsyncClient(
            transport=self._transport,
            timeout=self._timeout,
            headers={"User-Agent": "VinylManagement/1.0"},
        ) as client:
            meta, matches = await self._find_best_previews(client, rel)
        meta["manual"] = False
        self.store.replace_release_track_previews(release_id, meta, matches)
        self._notify_changed()
        saved_meta = self.store.get_release_preview_meta(release_id) or meta
        previews = self.store.get_release_track_previews(release_id)
        return {
            "release_id": release_id,
            "meta": saved_meta,
            "tracklist": attach_previews_to_tracklist(
                rel.get("tracklist") or [], previews, include_match_meta=True
            ),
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
        web_albums: list[dict[str, Any]] = []
        web_lookup_meta: dict[str, Any] | None = None
        web_lookup_tracks: list[dict[str, Any]] = []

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
                song_results: list[Any] = []
                lookup_rows = [
                    r
                    for r in (data.get("results") or [])
                    if isinstance(r, dict)
                    and (not r.get("wrapperType") or r.get("wrapperType") == "collection")
                    and r.get("collectionId") is not None
                    and str(r.get("collectionName") or "").strip()
                ]
                if not lookup_rows or int(lookup_rows[0].get("trackCount") or 0) == 0:
                    web_lookup_meta, web_lookup_tracks = (
                        await self._fetch_apple_music_album_tracks(client, cid, effective_sf)
                    )
            else:
                search_limit = max(safe_limit * 3, 25)
                data = await self._itunes_get_json(
                    client,
                    ITUNES_SEARCH_URL,
                    {
                        "term": clean_query,
                        "media": "music",
                        "entity": "album",
                        "country": effective_sf,
                        "limit": search_limit,
                    },
                )
                song_data = await self._itunes_get_json(
                    client,
                    ITUNES_SEARCH_URL,
                    {
                        "term": clean_query,
                        "media": "music",
                        "entity": "song",
                        "country": effective_sf,
                        "limit": search_limit,
                    },
                )
                song_results = list(song_data.get("results") or [])
                web_albums = await self._search_apple_music_web_albums(
                    client,
                    clean_query,
                    effective_sf,
                    limit=max(safe_limit, 8),
                )

        agg_by_cid = (
            _aggregate_song_collections(song_results, effective_sf) if song_results else {}
        )
        seen: set[int] = set()
        cand_by_cid: dict[int, dict[str, Any]] = {}
        ranked_entries: list[tuple[tuple[int, float, int, int, int, int, int], dict[str, Any]]] = []
        orig_idx = 0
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
            agg = agg_by_cid.get(row_cid)
            song_hits = agg["song_hits"] if agg else 0
            track_count = int(row.get("trackCount") or 0)
            if agg and agg["track_count"] > track_count:
                track_count = agg["track_count"]
            art = str(row.get("artworkUrl100") or row.get("artworkUrl60") or "").strip()
            artist_name = str(row.get("artistName") or "").strip()
            view_url = str(row.get("collectionViewUrl") or "").strip()
            art_url = art if _is_https_url(art) else None
            cview_url = view_url if _is_https_url(view_url) else None
            if cid is not None and row_cid == cid and (web_lookup_meta or web_lookup_tracks):
                web_tc = max(
                    int((web_lookup_meta or {}).get("trackCount") or 0),
                    len(web_lookup_tracks),
                )
                if web_tc > track_count:
                    track_count = web_tc
                if web_lookup_meta is not None:
                    if not artist_name:
                        artist_name = str(web_lookup_meta.get("artistName") or "").strip()
                    if art_url is None and _is_https_url(web_lookup_meta.get("artworkUrl100")):
                        art_url = str(web_lookup_meta["artworkUrl100"]).strip()
                    if cview_url is None and _is_https_url(
                        web_lookup_meta.get("collectionViewUrl")
                    ):
                        cview_url = str(web_lookup_meta["collectionViewUrl"]).strip()
            cand = {
                "collection_id": row_cid,
                "collection_name": name,
                "artist_name": artist_name,
                "track_count": track_count,
                "artwork_url": art_url,
                "release_date": str(row.get("releaseDate") or "").strip() or None,
                "storefront": effective_sf,
                "collection_view_url": cview_url,
            }
            cand_by_cid[row_cid] = cand
            ranked_entries.append(
                (_search_album_rank_key(clean_query, cand, song_hits, orig_idx), cand)
            )
            orig_idx += 1

        if (
            cid is not None
            and cid not in seen
            and web_lookup_meta is not None
            and str(web_lookup_meta.get("collectionName") or "").strip()
        ):
            seen.add(cid)
            art_raw = web_lookup_meta.get("artworkUrl100")
            view_raw = web_lookup_meta.get("collectionViewUrl")
            cand = {
                "collection_id": cid,
                "collection_name": str(web_lookup_meta["collectionName"]).strip(),
                "artist_name": str(web_lookup_meta.get("artistName") or "").strip(),
                "track_count": max(
                    int(web_lookup_meta.get("trackCount") or 0),
                    len(web_lookup_tracks),
                ),
                "artwork_url": str(art_raw).strip() if _is_https_url(art_raw) else None,
                "release_date": None,
                "storefront": effective_sf,
                "collection_view_url": (
                    str(view_raw).strip() if _is_https_url(view_raw) else None
                ),
            }
            cand_by_cid[cid] = cand
            ranked_entries.append((_search_album_rank_key(clean_query, cand, 0, orig_idx), cand))
            orig_idx += 1

        for agg_cid, agg in agg_by_cid.items():
            if agg_cid in seen:
                continue
            seen.add(agg_cid)
            cand = {
                "collection_id": agg_cid,
                "collection_name": agg["collection_name"],
                "artist_name": agg["artist_name"],
                "track_count": agg["track_count"],
                "artwork_url": agg["artwork_url"],
                "release_date": agg["release_date"],
                "storefront": effective_sf,
                "collection_view_url": agg["collection_view_url"],
            }
            cand_by_cid[agg_cid] = cand
            ranked_entries.append(
                (_search_album_rank_key(clean_query, cand, agg["song_hits"], orig_idx), cand)
            )
            orig_idx += 1

        for web_alb in web_albums:
            web_cid = int(web_alb["collection_id"])
            existing = cand_by_cid.get(web_cid)
            if existing is not None:
                if not existing["artist_name"] and web_alb.get("artist_name"):
                    existing["artist_name"] = web_alb["artist_name"]
                if existing["artwork_url"] is None and web_alb.get("artwork_url"):
                    existing["artwork_url"] = web_alb["artwork_url"]
                if existing["collection_view_url"] is None and web_alb.get("collection_view_url"):
                    existing["collection_view_url"] = web_alb["collection_view_url"]
                if existing["track_count"] == 0 and int(web_alb.get("track_count") or 0) > 0:
                    existing["track_count"] = int(web_alb["track_count"])
                continue
            seen.add(web_cid)
            cand = dict(web_alb)
            cand_by_cid[web_cid] = cand
            ranked_entries.append((_search_album_rank_key(clean_query, cand, 0, orig_idx), cand))
            orig_idx += 1

        if cid is None:
            ranked_entries.sort(key=lambda item: item[0], reverse=True)
        candidates = [cand for _key, cand in ranked_entries[:safe_limit]]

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

        song_id, url_sf = _extract_itunes_song_id(clean_query)
        effective_sf = url_sf or sf

        async with httpx.AsyncClient(
            transport=self._transport,
            timeout=self._timeout,
            headers={"User-Agent": "VinylManagement/1.0"},
        ) as client:
            if song_id is not None:
                data = await self._itunes_get_json(
                    client,
                    ITUNES_LOOKUP_URL,
                    {"id": song_id, "country": effective_sf},
                )
                rows = [r for r in (data.get("results") or []) if isinstance(r, dict)]
                target_row = next(
                    (
                        r
                        for r in rows
                        if _parse_positive_int(r.get("trackId")) == song_id
                        and str(r.get("trackName") or "").strip()
                    ),
                    None,
                )
                if target_row is None:
                    target_row = next(
                        (
                            r
                            for r in rows
                            if (r.get("wrapperType") == "track" or r.get("kind") == "song")
                            and _parse_positive_int(r.get("trackId")) is not None
                            and str(r.get("trackName") or "").strip()
                        ),
                        None,
                    )
                if target_row is None:
                    return {
                        "query": clean_query,
                        "storefront": effective_sf,
                        "candidates": [],
                    }
                tid = int(target_row["trackId"])
                preview_url = str(target_row.get("previewUrl") or "").strip()
                coll_id = _parse_positive_int(target_row.get("collectionId"))
                if coll_id is not None:
                    _web_album, web_tracks = await self._fetch_apple_music_album_tracks(
                        client, coll_id, effective_sf
                    )
                    if web_tracks:
                        t_disc = _parse_positive_int(target_row.get("discNumber")) or 1
                        t_num = _parse_positive_int(target_row.get("trackNumber"))
                        matched_web = next(
                            (
                                wt
                                for wt in web_tracks
                                if _parse_positive_int(wt.get("trackId")) == tid
                            ),
                            None,
                        )
                        if matched_web is None and t_num is not None:
                            matched_web = next(
                                (
                                    wt
                                    for wt in web_tracks
                                    if (_parse_positive_int(wt.get("discNumber")) or 1) == t_disc
                                    and _parse_positive_int(wt.get("trackNumber")) == t_num
                                ),
                                None,
                            )
                        if matched_web is not None:
                            web_url = str(matched_web.get("previewUrl") or "").strip()
                            if _is_extended_preview_url(web_url) and not _is_extended_preview_url(
                                preview_url
                            ):
                                preview_url = web_url
                            elif is_valid_preview_url(web_url) and not is_valid_preview_url(
                                preview_url
                            ):
                                preview_url = web_url
                if not is_valid_preview_url(preview_url):
                    return {
                        "query": clean_query,
                        "storefront": effective_sf,
                        "candidates": [],
                    }
                art = str(
                    target_row.get("artworkUrl100") or target_row.get("artworkUrl60") or ""
                ).strip()
                dur_raw = target_row.get("trackTimeMillis")
                duration_ms = (
                    int(dur_raw) if isinstance(dur_raw, (int, float)) and dur_raw > 0 else None
                )
                return {
                    "query": clean_query,
                    "storefront": effective_sf,
                    "candidates": [
                        {
                            "track_id": tid,
                            "track_name": str(target_row.get("trackName") or "").strip(),
                            "artist_name": str(target_row.get("artistName") or "").strip(),
                            "collection_name": (
                                str(target_row.get("collectionName") or "").strip() or None
                            ),
                            "duration_ms": duration_ms,
                            "artwork_url": art if _is_https_url(art) else None,
                            "preview_url": preview_url,
                            "storefront": effective_sf,
                        }
                    ],
                }

            data = await self._itunes_get_json(
                client,
                ITUNES_SEARCH_URL,
                {
                    "term": clean_query,
                    "media": "music",
                    "entity": "song",
                    "country": effective_sf,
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
                    "storefront": effective_sf,
                }
            )
            if len(candidates) >= safe_limit:
                break

        return {
            "query": clean_query,
            "storefront": effective_sf,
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
        mode = match_mode if match_mode in ("smart", "order", "ai") else "smart"
        if mode == "ai" and not self._llm_configured:
            raise LLMNotConfiguredError(LLM_NOT_CONFIGURED_DETAIL)

        async with httpx.AsyncClient(
            transport=self._transport,
            timeout=self._timeout,
            headers={"User-Agent": "VinylManagement/1.0"},
        ) as client:
            album_row, tracks = await self._lookup_album_tracks_with_web(
                client, int(itunes_collection_id), sf
            )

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
            target_playable = [(idx, tr) for idx, tr in playable if idx not in existing_previews]
            excluded_track_ids = {
                int(row["itunes_track_id"])
                for row in existing_previews.values()
                if row.get("itunes_track_id") is not None
            }
        else:
            existing_previews = {}
            existing_meta = None
            target_playable = playable
            excluded_track_ids = set()

        if mode == "order":
            new_matches = match_tracks_by_order(rel, tracks, target_playable=target_playable)
        elif mode == "ai":
            new_matches = match_tracks_smart_manual(
                rel,
                tracks,
                target_playable=target_playable,
                excluded_track_ids=excluded_track_ids,
            )
            matched_new_indices = {int(m["track_index"]) for m in new_matches}
            used_tids = set(excluded_track_ids)
            used_tids.update(
                int(m["itunes_track_id"])
                for m in new_matches
                if m.get("itunes_track_id") is not None
            )
            still_unmatched = [
                (idx, tr) for idx, tr in target_playable if idx not in matched_new_indices
            ]
            if still_unmatched:
                ai_matches = await self._llm_align_album_tracks(
                    rel,
                    still_unmatched,
                    tracks,
                    excluded_track_ids=used_tids,
                    raise_on_llm_error=True,
                )
                new_matches.extend(ai_matches)
                new_matches.sort(key=lambda m: int(m["track_index"]))
        else:
            new_matches = match_tracks_smart_manual(
                rel,
                tracks,
                target_playable=target_playable,
                excluded_track_ids=excluded_track_ids,
            )

        if merge:
            merged_by_index = {
                idx: _normalize_preview_row(row) for idx, row in existing_previews.items()
            }
            for item in new_matches:
                merged_by_index[int(item["track_index"])] = _normalize_preview_row(item)
            matches = [merged_by_index[idx] for idx in sorted(merged_by_index)]
            prev_name = existing_meta.get("itunes_collection_name") if existing_meta else None
            coll_name = _combine_collection_names(prev_name, coll_name)
        else:
            matches = new_matches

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
        saved_meta = self.store.get_release_preview_meta(release_id) or meta
        previews = self.store.get_release_track_previews(release_id)
        return {
            "release_id": release_id,
            "meta": saved_meta,
            "tracklist": attach_previews_to_tracklist(
                rel.get("tracklist") or [], previews, include_match_meta=True
            ),
        }

    def set_track_preview(
        self,
        release_id: int,
        track_index: int,
        preview_url: str,
        *,
        itunes_track_id: int | None = None,
        matched_title: str | None = None,
        matched_artist: str | None = None,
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
            "matched_artist": _clean_matched_artist(matched_artist),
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
        saved_meta = self.store.get_release_preview_meta(release_id) or meta
        previews = self.store.get_release_track_previews(release_id)
        return {
            "release_id": int(release_id),
            "meta": saved_meta,
            "tracklist": attach_previews_to_tracklist(
                tracklist, previews, include_match_meta=True
            ),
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
        saved_meta = self.store.get_release_preview_meta(release_id) or meta
        previews = self.store.get_release_track_previews(release_id)
        return {
            "release_id": int(release_id),
            "meta": saved_meta,
            "tracklist": attach_previews_to_tracklist(
                rel.get("tracklist") or [], previews, include_match_meta=True
            ),
        }

    def set_unavailable(self, release_id: int, unavailable: bool = True) -> dict[str, Any]:
        rel = self.store.get_release_by_id(release_id)
        if not rel:
            raise KeyError(f"Release {release_id} not found")
        existing_previews = self.store.get_release_track_previews(release_id)
        existing_meta = self.store.get_release_preview_meta(release_id)
        rows = [
            _normalize_preview_row(existing_previews[idx])
            for idx in sorted(existing_previews)
        ]
        total_tracks = len(_playable_tracks(rel))
        matched_count = len(rows)
        status = (
            "unavailable"
            if unavailable
            else self._preview_status_for_counts(matched_count, total_tracks)
        )
        meta = {
            "release_id": int(release_id),
            "status": status,
            "provider": str(existing_meta.get("provider") or "itunes")
            if existing_meta
            else "itunes",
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
        saved_meta = self.store.get_release_preview_meta(release_id) or meta
        previews = self.store.get_release_track_previews(release_id)
        return {
            "release_id": int(release_id),
            "meta": saved_meta,
            "tracklist": attach_previews_to_tracklist(
                rel.get("tracklist") or [], previews, include_match_meta=True
            ),
        }

    def set_external_link(
        self,
        release_id: int,
        url: str | None,
        label: str | None = None,
    ) -> dict[str, Any]:
        rel = self.store.get_release_by_id(release_id)
        if not rel:
            raise KeyError(f"Release {release_id} not found")
        cleaned_url = (url or "").strip() or None
        if cleaned_url is not None:
            if not is_valid_external_listen_url(cleaned_url):
                raise ValueError(
                    "Invalid external listen URL: must be an HTTPS Spotify, YouTube, "
                    "Bandcamp, Apple Music, or SoundCloud link"
                )
            cleaned_label = (label or "").strip()[:60] or infer_external_listen_label(
                cleaned_url
            )
        else:
            cleaned_label = None

        existing_previews = self.store.get_release_track_previews(release_id)
        existing_meta = self.store.get_release_preview_meta(release_id)
        rows = [
            _normalize_preview_row(existing_previews[idx])
            for idx in sorted(existing_previews)
        ]
        total_tracks = len(_playable_tracks(rel))
        matched_count = len(rows)
        meta = {
            "release_id": int(release_id),
            "status": str(existing_meta.get("status") or "unchecked")
            if existing_meta
            else "unchecked",
            "provider": str(existing_meta.get("provider") or "itunes")
            if existing_meta
            else "itunes",
            "itunes_collection_id": (
                existing_meta.get("itunes_collection_id") if existing_meta else None
            ),
            "itunes_collection_name": (
                existing_meta.get("itunes_collection_name") if existing_meta else None
            ),
            "storefront": existing_meta.get("storefront") if existing_meta else None,
            "matched_tracks": (
                int(existing_meta.get("matched_tracks") or matched_count)
                if existing_meta
                else matched_count
            ),
            "total_tracks": (
                int(existing_meta.get("total_tracks") or total_tracks)
                if existing_meta
                else total_tracks
            ),
            "manual": bool(existing_meta.get("manual")) if existing_meta else False,
            "external_listen_url": cleaned_url,
            "external_listen_label": cleaned_label,
            "checked_at": (
                str(existing_meta.get("checked_at") or utc_now_iso())
                if existing_meta
                else utc_now_iso()
            ),
        }
        self.store.replace_release_track_previews(release_id, meta, rows)
        self._notify_changed()
        saved_meta = self.store.get_release_preview_meta(release_id) or meta
        previews = self.store.get_release_track_previews(release_id)
        return {
            "release_id": int(release_id),
            "meta": saved_meta,
            "tracklist": attach_previews_to_tracklist(
                rel.get("tracklist") or [], previews, include_match_meta=True
            ),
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
                "external_listen_url": None,
                "external_listen_label": None,
                "checked_at": utc_now_iso(),
            }
        previews = self.store.get_release_track_previews(release_id)
        return {
            "release_id": int(release_id),
            "meta": meta,
            "tracklist": attach_previews_to_tracklist(
                rel.get("tracklist") or [], previews, include_match_meta=True
            ),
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
        saved_meta = self.store.get_release_preview_meta(release_id) or meta
        return {
            "release_id": int(release_id),
            "meta": saved_meta,
            "tracklist": attach_previews_to_tracklist(
                rel.get("tracklist") or [], {}, include_match_meta=True
            ),
        }

    def get_status(self) -> dict[str, Any]:
        releases = self.store.list_releases()
        meta_map = self.store.list_release_preview_meta()
        seen: set[int] = set()
        matched_rel = 0
        partial_rel = 0
        unmatched_rel = 0
        unchecked_rel = 0
        unavailable_rel = 0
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
                        "external_listen_url": None,
                        "external_listen_label": None,
                        "has_youtube_videos": has_yt,
                        "checked_at": None,
                    }
                )
                continue

            status = str(meta.get("status") or "unmatched")
            m_cnt = int(meta.get("matched_tracks") or 0)
            matched_tracks += m_cnt
            raw_ext_url = meta.get("external_listen_url")
            ext_url = (
                str(raw_ext_url).strip()
                if is_valid_external_listen_url(raw_ext_url)
                else None
            )
            raw_ext_label = meta.get("external_listen_label")
            ext_label = (
                (str(raw_ext_label).strip() or infer_external_listen_label(ext_url))
                if ext_url
                else None
            )
            if status == "matched":
                matched_rel += 1
            elif status == "partial":
                partial_rel += 1
            elif status == "unavailable":
                unavailable_rel += 1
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
                    "external_listen_url": ext_url,
                    "external_listen_label": ext_label,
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
            "unavailable_releases": unavailable_rel,
            "total_tracks": total_tracks,
            "matched_tracks": matched_tracks,
            "progress": self.progress.to_dict(),
            "llm_configured": self._llm_configured,
            "llm_model": self._effective_llm_model(),
            "ai_assist": self.ai_assist.to_dict(),
            "unmatched": unmatched_list,
            "releases": releases_list,
        }

    def get_ai_assist_status(self) -> dict[str, Any]:
        return self.ai_assist.to_dict()

    def cancel_ai_assist(self) -> dict[str, Any]:
        if self._ai_assist_task is not None and not self._ai_assist_task.done():
            self._ai_assist_task.cancel()
            self.ai_assist.phase = "cancelled"
            self.ai_assist.step_message = "Cancelling..."
            self._append_ai_log("Cancellation requested")
        return self.ai_assist.to_dict()

    def discard_ai_assist_proposal(self) -> dict[str, Any]:
        if self._ai_assist_task is not None and not self._ai_assist_task.done():
            self._ai_assist_task.cancel()
        self.ai_assist = AIAssistProgressData()
        return self.ai_assist.to_dict()

    def apply_ai_assist_proposal(
        self,
        release_id: int,
        track_indices: list[int],
        *,
        merge: bool = True,
    ) -> dict[str, Any]:
        rel = self.store.get_release_by_id(release_id)
        if not rel:
            raise KeyError(f"Release {release_id} not found")
        if self.ai_assist.running:
            raise ValueError("AI assist is still running")
        if self.ai_assist.release_id != int(release_id):
            raise ValueError("No AI assist proposal available for this release")

        selected_indices = {int(idx) for idx in track_indices}
        selected = [
            item
            for item in self.ai_assist.proposed_matches
            if int(item["track_index"]) in selected_indices
            and is_valid_preview_url(item.get("preview_url"))
        ]
        if not selected:
            raise ValueError("No valid proposed matches selected")

        existing_meta = self.store.get_release_preview_meta(release_id)
        existing_previews = self.store.get_release_track_previews(release_id) if merge else {}
        merged_by_index = {
            idx: _normalize_preview_row(row) for idx, row in existing_previews.items()
        }
        for item in selected:
            merged_by_index[int(item["track_index"])] = _normalize_preview_row(item)
        rows = [merged_by_index[idx] for idx in sorted(merged_by_index)]

        combined_name = (
            existing_meta.get("itunes_collection_name") if merge and existing_meta else None
        )
        last_collection_id: int | None = (
            int(existing_meta["itunes_collection_id"])
            if merge and existing_meta and existing_meta.get("itunes_collection_id") is not None
            else None
        )
        last_storefront: str | None = (
            str(existing_meta.get("storefront"))
            if merge and existing_meta and existing_meta.get("storefront")
            else None
        )
        for item in selected:
            combined_name = _combine_collection_names(
                combined_name, item.get("source_album_name")
            )
            if item.get("source_album_id") is not None:
                last_collection_id = int(item["source_album_id"])
            if item.get("storefront"):
                last_storefront = _normalize_storefront(item["storefront"])

        total_tracks = len(_playable_tracks(rel))
        meta = {
            "release_id": int(release_id),
            "status": self._preview_status_for_counts(len(rows), total_tracks),
            "provider": "itunes",
            "itunes_collection_id": last_collection_id,
            "itunes_collection_name": combined_name,
            "storefront": last_storefront,
            "matched_tracks": len(rows),
            "total_tracks": total_tracks,
            "manual": True,
            "checked_at": utc_now_iso(),
        }
        self.store.replace_release_track_previews(release_id, meta, rows)
        self.ai_assist = AIAssistProgressData()
        self._notify_changed()
        saved_meta = self.store.get_release_preview_meta(release_id) or meta
        previews = self.store.get_release_track_previews(release_id)
        return {
            "release_id": int(release_id),
            "meta": saved_meta,
            "tracklist": attach_previews_to_tracklist(
                rel.get("tracklist") or [], previews, include_match_meta=True
            ),
        }

    async def _expand_collection(
        self,
        client: httpx.AsyncClient,
        rel: dict[str, Any],
        collection_id: int,
        storefront: str,
        remaining: list[tuple[int, dict[str, Any]]],
        excluded_track_ids: set[int],
        *,
        fallback_name: str | None = None,
        fallback_artist: str | None = None,
        allow_llm: bool = True,
        is_relevant: bool = True,
    ) -> tuple[str | None, str | None, list[dict[str, Any]]]:
        self.ai_assist.itunes_calls += 1
        album_row, tracks = await self._lookup_album_tracks_with_web(
            client, int(collection_id), storefront
        )
        album_name = (
            str((album_row or {}).get("collectionName") or "").strip()
            or (str(fallback_name).strip() if fallback_name else "")
            or None
        )
        album_artist = (
            str((album_row or {}).get("artistName") or "").strip()
            or (str(fallback_artist).strip() if fallback_artist else "")
            or None
        )
        if not tracks or not remaining:
            return album_name, album_artist, []

        det_matches = match_tracks_to_itunes(
            rel,
            tracks,
            threshold=_ALBUM_TRACK_THRESHOLD,
            target_playable=remaining,
            excluded_track_ids=excluded_track_ids,
        )
        for m in det_matches:
            m["match_source"] = "deterministic"
        matched_indices = {int(m["track_index"]) for m in det_matches}
        used_tids = set(excluded_track_ids)
        used_tids.update(
            int(m["itunes_track_id"]) for m in det_matches if m.get("itunes_track_id") is not None
        )
        still_remaining = [(idx, tr) for idx, tr in remaining if idx not in matched_indices]

        combined = list(det_matches)
        can_run_llm = (
            allow_llm
            and self._llm_configured
            and still_remaining
            and (not _is_various_release(rel) or is_relevant or len(det_matches) >= 2)
        )
        if can_run_llm:
            ai_matches = await self._llm_align_album_tracks(
                rel,
                still_remaining,
                tracks,
                excluded_track_ids=used_tids,
            )
            combined.extend(ai_matches)
        combined.sort(key=lambda m: int(m["track_index"]))
        return album_name, album_artist, combined

    async def _run_ai_assist(
        self,
        release_id: int,
        rel: dict[str, Any],
        *,
        merge: bool,
        max_itunes_calls: int,
    ) -> None:
        playable = _playable_tracks(rel)
        playable_map = dict(playable)
        total_tracks = len(playable)
        existing_previews = self.store.get_release_track_previews(release_id) if merge else {}
        matched_by_index: dict[int, dict[str, Any]] = {
            idx: _normalize_preview_row(row) for idx, row in existing_previews.items()
        }
        proposed_by_index: dict[int, dict[str, Any]] = {}
        default_sfs = _build_storefronts(rel)
        visited_collections: set[int] = set()
        skipped_collections: set[int] = set()
        discovered_albums: list[str] = []
        discovered_low: set[str] = set()

        def _remaining() -> list[tuple[int, dict[str, Any]]]:
            return [(idx, tr) for idx, tr in playable if idx not in matched_by_index]

        def _used_tids() -> set[int]:
            return {
                int(row["itunes_track_id"])
                for row in matched_by_index.values()
                if row.get("itunes_track_id") is not None
            }

        def _record_album_name(name: str | None) -> None:
            if not name:
                return
            cleaned = str(name).strip()
            if not cleaned or cleaned.casefold() in discovered_low:
                return
            discovered_low.add(cleaned.casefold())
            discovered_albums.append(cleaned)
            self.ai_assist.discovered_albums = list(discovered_albums)

        def _sync_proposals() -> None:
            self.ai_assist.proposed_matches = [
                proposed_by_index[idx] for idx in sorted(proposed_by_index)
            ]
            self.ai_assist.matched_now = self.ai_assist.matched_before + len(proposed_by_index)

        def _add_proposal(
            row: dict[str, Any],
            *,
            source_album_id: int | None,
            source_album_name: str | None,
            source_artist_name: str | None,
            storefront: str,
            match_source: str,
        ) -> None:
            t_idx = int(row["track_index"])
            matched_by_index[t_idx] = _normalize_preview_row(row)
            proposed_by_index[t_idx] = _build_proposal_item(
                row,
                source_album_id=source_album_id,
                source_album_name=source_album_name,
                source_artist_name=source_artist_name,
                storefront=storefront,
                match_source=match_source,
            )

        try:
            remaining = _remaining()
            if not remaining:
                self.ai_assist.phase = "done"
                self.ai_assist.step_message = f"All {total_tracks} tracks already matched"
                self._append_ai_log("No missing tracks to resolve")
                return

            # Phase A: planning
            self.ai_assist.phase = "planning"
            self.ai_assist.step_message = "Planning search strategy..."
            if self._llm_configured:
                seed_albums, planned_anchors, track_queries = await self._llm_plan_release(
                    rel, remaining
                )
                self._append_ai_log(
                    f"Planned {len(seed_albums)} seed album(s), "
                    f"{len(planned_anchors)} anchor(s), {len(track_queries)} track query(s)"
                )
            else:
                seed_albums, planned_anchors, track_queries = [], [], {}
                self._append_ai_log("LLM not configured; using deterministic anchor search")

            seed_queries = [s["query"] for s in seed_albums]
            artists = [clean_artist_name(str(a)) for a in (rel.get("artists") or [])]
            first_artist = next((a for a in artists if a), "")
            non_various_artists = _non_various_artists(rel.get("artists"))
            rel_title_ctx = str(rel.get("title") or "")

            def _anchor_call_limit() -> int:
                # Once something is matched, keep enough calls back for the
                # artist discography pass that runs after anchoring.
                if non_various_artists and matched_by_index:
                    return max_itunes_calls - _AI_DISCOGRAPHY_RESERVE
                return max_itunes_calls

            async with httpx.AsyncClient(
                transport=self._transport,
                timeout=self._timeout,
                headers={"User-Agent": "VinylManagement/1.0"},
            ) as client:
                # Phase B: seeding
                if seed_albums and _remaining() and self.ai_assist.itunes_calls < max_itunes_calls:
                    self.ai_assist.phase = "seeding"
                    for seed in seed_albums[:_AI_MAX_EXPAND_SEEDS]:
                        rem = _remaining()
                        if not rem or self.ai_assist.itunes_calls >= max_itunes_calls:
                            break
                        s_query = seed["query"]
                        s_sf = seed["storefront"]
                        self.ai_assist.step_message = f"Searching seed album: {s_query}"
                        self.ai_assist.itunes_calls += 1
                        try:
                            data = await self._itunes_get_json(
                                client,
                                ITUNES_SEARCH_URL,
                                {
                                    "term": s_query,
                                    "media": "music",
                                    "entity": "album",
                                    "country": s_sf,
                                    "limit": 5,
                                },
                            )
                        except httpx.HTTPError as exc:
                            self._append_ai_log(f"Seed search failed ({s_query}): {exc}")
                            continue

                        seed_ref = {"title": s_query, "artists": rel.get("artists") or []}
                        best_alb: dict[str, Any] | None = None
                        best_score = 0.0
                        for alb in data.get("results") or []:
                            if not isinstance(alb, dict):
                                continue
                            cid_raw = alb.get("collectionId")
                            if cid_raw is None:
                                continue
                            cid = int(cid_raw)
                            if cid in visited_collections:
                                continue
                            cand_name = str(alb.get("collectionName") or "")
                            if _has_noise_mismatch(cand_name, f"{rel_title_ctx} {s_query}"):
                                continue
                            score = _score_album_candidate(seed_ref, alb)
                            if score > best_score:
                                best_score = score
                                best_alb = alb

                        if best_alb is None or best_score < 0.45:
                            self._append_ai_log(f"Seed '{s_query}': no matching album")
                            continue
                        if self.ai_assist.itunes_calls >= max_itunes_calls:
                            break

                        cid = int(best_alb["collectionId"])
                        visited_collections.add(cid)
                        if not _is_album_relevant_to_release(rel, best_alb, seed_queries):
                            self._append_ai_log(
                                f"Skipped unrelated album '{best_alb.get('collectionName') or cid}'"
                            )
                            continue
                        self.ai_assist.step_message = (
                            f"Expanding seed album: {best_alb.get('collectionName') or cid}"
                        )
                        try:
                            album_name, album_artist, expanded = await self._expand_collection(
                                client,
                                rel,
                                cid,
                                s_sf,
                                rem,
                                _used_tids(),
                                fallback_name=best_alb.get("collectionName"),
                                fallback_artist=best_alb.get("artistName"),
                                allow_llm=self._llm_configured,
                                is_relevant=True,
                            )
                        except httpx.HTTPError as exc:
                            self._append_ai_log(f"Seed lookup failed ({cid}): {exc}")
                            continue

                        added = 0
                        for row in expanded:
                            t_idx = int(row["track_index"])
                            tid = row.get("itunes_track_id")
                            if t_idx in matched_by_index:
                                continue
                            if tid is not None and int(tid) in _used_tids():
                                continue
                            _add_proposal(
                                row,
                                source_album_id=cid,
                                source_album_name=album_name or best_alb.get("collectionName"),
                                source_artist_name=album_artist or best_alb.get("artistName"),
                                storefront=s_sf,
                                match_source=str(row.get("match_source") or "deterministic"),
                            )
                            added += 1

                        if added > 0:
                            _record_album_name(album_name)
                            _sync_proposals()
                        self._append_ai_log(
                            f"Seed '{album_name or s_query}': +{added} draft track(s) "
                            f"({len(matched_by_index)}/{total_tracks})"
                        )

                # Phase C: anchor-track -> album expansion
                self.ai_assist.phase = "anchoring"
                fallback_order = _build_spread_anchor_order(_remaining())
                anchor_queue: list[int] = []
                seen_queue: set[int] = set()
                for idx in [*planned_anchors, *fallback_order]:
                    if idx in playable_map and idx not in seen_queue:
                        seen_queue.add(idx)
                        anchor_queue.append(idx)

                for anchor_idx in anchor_queue:
                    if anchor_idx in matched_by_index:
                        continue
                    rem = _remaining()
                    if not rem or self.ai_assist.itunes_calls >= _anchor_call_limit():
                        break

                    tr = playable_map[anchor_idx]
                    d_title = str(tr.get("title") or "").strip()
                    tq = track_queries.get(anchor_idx)
                    if tq:
                        query = tq["query"]
                        sf = tq["storefront"]
                        alt_pair: tuple[str, str] | None = (
                            (tq["alt_query"], sf) if tq.get("alt_query") else None
                        )
                    else:
                        clean_track = _clean_title_for_search(d_title) or d_title
                        query = (
                            f"{clean_track} {first_artist}".strip()
                            if first_artist
                            else clean_track
                        )
                        sf = default_sfs[0] if default_sfs else "us"
                        alt_pair = (
                            (query, default_sfs[1])
                            if len(default_sfs) > 1 and default_sfs[1] != sf
                            else None
                        )

                    self.ai_assist.step_message = f"Searching anchor: {d_title}"
                    self.ai_assist.itunes_calls += 1
                    try:
                        song_data = await self._itunes_get_json(
                            client,
                            ITUNES_SEARCH_URL,
                            {
                                "term": query,
                                "media": "music",
                                "entity": "song",
                                "country": sf,
                                "limit": _AI_MAX_ANCHOR_CANDIDATES,
                            },
                        )
                    except httpx.HTTPError as exc:
                        self._append_ai_log(f"Anchor '{d_title}' search error: {exc}")
                        continue

                    used_now = _used_tids()
                    ref_ctx = f"{rel_title_ctx} {d_title}"

                    def _filter_songs(raw_results: list[Any]) -> list[dict[str, Any]]:
                        filtered: list[dict[str, Any]] = []
                        for row in raw_results:
                            if not isinstance(row, dict):
                                continue
                            tid_raw = row.get("trackId")
                            if tid_raw is None or isinstance(tid_raw, bool):
                                continue
                            if int(tid_raw) in used_now:
                                continue
                            if not is_valid_preview_url(row.get("previewUrl")):
                                continue
                            label = (
                                f"{row.get('trackName') or ''} "
                                f"{row.get('artistName') or ''} "
                                f"{row.get('collectionName') or ''}"
                            )
                            if _has_noise_mismatch(label, ref_ctx):
                                continue
                            filtered.append(row)
                        return filtered

                    valid_songs = _filter_songs(song_data.get("results") or [])
                    if (
                        not valid_songs
                        and alt_pair is not None
                        and self.ai_assist.itunes_calls < _anchor_call_limit()
                    ):
                        alt_q, alt_sf = alt_pair
                        self.ai_assist.itunes_calls += 1
                        try:
                            alt_data = await self._itunes_get_json(
                                client,
                                ITUNES_SEARCH_URL,
                                {
                                    "term": alt_q,
                                    "media": "music",
                                    "entity": "song",
                                    "country": alt_sf,
                                    "limit": _AI_MAX_ANCHOR_CANDIDATES,
                                },
                            )
                            valid_songs = _filter_songs(alt_data.get("results") or [])
                            if valid_songs:
                                sf = alt_sf
                        except httpx.HTTPError as exc:
                            self._append_ai_log(f"Anchor '{d_title}' alt error: {exc}")

                    if not valid_songs:
                        self._append_ai_log(f"Anchor '{d_title}': no valid songs")
                        continue

                    chosen_song: dict[str, Any] | None = None
                    chosen_score = 0.85
                    chosen_by_ai = False
                    det_hit = _match_single_song_candidate_with_item(
                        rel,
                        anchor_idx,
                        tr,
                        valid_songs,
                        min_score=_SONG_FALLBACK_THRESHOLD,
                        seed_queries=seed_queries,
                    )
                    if det_hit is not None and float(det_hit[1]["match_score"]) >= (
                        _AI_ANCHOR_AUTO_SCORE
                    ):
                        chosen_song = det_hit[0]
                        chosen_score = float(det_hit[1]["match_score"])
                    elif self._llm_configured:
                        chosen_song = await self._llm_pick_anchor_song(
                            rel,
                            tr,
                            valid_songs[:_AI_MAX_ANCHOR_CANDIDATES],
                            seed_queries=seed_queries,
                        )
                        chosen_by_ai = chosen_song is not None
                    elif det_hit is not None:
                        chosen_song = det_hit[0]
                        chosen_score = float(det_hit[1]["match_score"])

                    if chosen_song is None:
                        self._append_ai_log(f"Anchor '{d_title}': no confident match")
                        continue

                    chosen_tid_raw = chosen_song.get("trackId")
                    chosen_tid = int(chosen_tid_raw) if chosen_tid_raw is not None else None
                    anchor_source = "ai" if chosen_by_ai else "deterministic"
                    anchor_row = {
                        "track_index": anchor_idx,
                        "position": str(tr.get("position") or "").strip(),
                        "track_title": d_title,
                        "preview_url": str(chosen_song["previewUrl"]).strip(),
                        "itunes_track_id": chosen_tid,
                        "matched_title": str(chosen_song.get("trackName") or "").strip() or None,
                        "matched_artist": _clean_matched_artist(chosen_song.get("artistName")),
                        "match_score": round(chosen_score, 3),
                    }
                    cid_raw = chosen_song.get("collectionId")
                    cid = int(cid_raw) if cid_raw is not None else None
                    coll_name = str(chosen_song.get("collectionName") or "").strip()
                    coll_artist = str(chosen_song.get("artistName") or "").strip()
                    album_info = {"collectionName": coll_name, "artistName": coll_artist}
                    is_generic_anchor = _is_generic_track_title(d_title)

                    if (
                        cid is not None
                        and cid not in visited_collections
                        and len(_remaining()) > 1
                        and self.ai_assist.itunes_calls < _anchor_call_limit()
                    ):
                        visited_collections.add(cid)
                        is_relevant = _is_album_relevant_to_release(
                            rel, album_info, seed_queries
                        )
                        if not is_relevant:
                            skipped_collections.add(cid)
                            self._append_ai_log(
                                f"Skipped unrelated album '{coll_name or cid}'"
                            )
                            song_not_noise = not _has_noise_mismatch(
                                f"{coll_name} {coll_artist} {anchor_row['matched_title'] or ''}",
                                ref_ctx,
                            )
                            keep_anchor = False
                            if song_not_noise and not is_generic_anchor:
                                rel_title_toks = _distinctive_tokens(rel_title_ctx)
                                song_toks = _distinctive_tokens(
                                    f"{coll_name} {coll_artist} "
                                    f"{anchor_row['matched_title'] or ''}"
                                )
                                if rel_title_toks & song_toks:
                                    keep_anchor = True
                                elif (
                                    non_various_artists
                                    and coll_artist
                                    and not _is_various_artist(coll_artist)
                                ):
                                    c_art_low = clean_artist_name(coll_artist).lower()
                                    keep_anchor = any(
                                        ra.lower() in c_art_low
                                        or c_art_low in ra.lower()
                                        or difflib.SequenceMatcher(
                                            None, ra.lower(), c_art_low
                                        ).ratio()
                                        >= 0.82
                                        for ra in non_various_artists
                                    )
                            if keep_anchor and not _is_single_song_artist_or_album_plausible(
                                rel, chosen_song, seed_queries
                            ):
                                keep_anchor = False
                            if keep_anchor and (
                                chosen_tid is None or chosen_tid not in _used_tids()
                            ):
                                _add_proposal(
                                    anchor_row,
                                    source_album_id=cid,
                                    source_album_name=coll_name or None,
                                    source_artist_name=coll_artist or None,
                                    storefront=sf,
                                    match_source=anchor_source,
                                )
                                _sync_proposals()
                                self._append_ai_log(
                                    f"Anchor '{d_title}' -> single "
                                    f"'{anchor_row['matched_title']}' "
                                    f"({len(matched_by_index)}/{total_tracks})"
                                )
                            continue

                        self.ai_assist.step_message = f"Expanding album from '{d_title}'..."
                        try:
                            album_name, album_artist, expanded = await self._expand_collection(
                                client,
                                rel,
                                cid,
                                sf,
                                _remaining(),
                                _used_tids(),
                                fallback_name=coll_name or None,
                                fallback_artist=coll_artist or None,
                                allow_llm=self._llm_configured,
                                is_relevant=True,
                            )
                        except httpx.HTTPError as exc:
                            self._append_ai_log(f"Album lookup failed ({cid}): {exc}")
                            album_name, album_artist, expanded = None, None, []

                        added = 0
                        for row in expanded:
                            t_idx = int(row["track_index"])
                            tid = row.get("itunes_track_id")
                            if t_idx in matched_by_index:
                                continue
                            if tid is not None and int(tid) in _used_tids():
                                continue
                            _add_proposal(
                                row,
                                source_album_id=cid,
                                source_album_name=album_name or coll_name or None,
                                source_artist_name=album_artist or coll_artist or None,
                                storefront=sf,
                                match_source=str(row.get("match_source") or "deterministic"),
                            )
                            added += 1

                        if anchor_idx not in matched_by_index and (
                            chosen_tid is None or chosen_tid not in _used_tids()
                        ):
                            _add_proposal(
                                anchor_row,
                                source_album_id=cid,
                                source_album_name=album_name or coll_name or None,
                                source_artist_name=album_artist or coll_artist or None,
                                storefront=sf,
                                match_source=anchor_source,
                            )
                            added += 1

                        if added > 0:
                            _record_album_name(album_name or coll_name or None)
                            _sync_proposals()
                        self._append_ai_log(
                            f"Anchor '{d_title}' -> '{album_name or cid}': "
                            f"+{added} draft track(s) ({len(matched_by_index)}/{total_tracks})"
                        )
                    else:
                        if cid is not None and cid in skipped_collections:
                            continue
                        if not _is_single_song_artist_or_album_plausible(
                            rel, chosen_song, seed_queries
                        ):
                            self._append_ai_log(
                                f"Rejected implausible single '{anchor_row['matched_title']}' "
                                f"({coll_artist} / {coll_name})"
                            )
                            continue
                        if chosen_tid is None or chosen_tid not in _used_tids():
                            _add_proposal(
                                anchor_row,
                                source_album_id=cid,
                                source_album_name=coll_name or None,
                                source_artist_name=coll_artist or None,
                                storefront=sf,
                                match_source=anchor_source,
                            )
                            _sync_proposals()
                            self._append_ai_log(
                                f"Anchor '{d_title}' -> single "
                                f"'{anchor_row['matched_title']}' "
                                f"({len(matched_by_index)}/{total_tracks})"
                            )

                # Phase D: the matched artist's own singles and EPs, which often
                # carry titles in another script than the Discogs tracklist.
                if (
                    non_various_artists
                    and matched_by_index
                    and _remaining()
                    and self.ai_assist.itunes_calls < max_itunes_calls
                ):
                    self.ai_assist.phase = "discography"
                    self.ai_assist.step_message = "Checking the artist's singles and EPs..."
                    proposal_sfs = [str(p["storefront"]) for p in proposed_by_index.values()]
                    if proposal_sfs:
                        disco_sf = max(set(proposal_sfs), key=proposal_sfs.count)
                    else:
                        meta = self.store.get_release_preview_meta(release_id) or {}
                        disco_sf = _normalize_storefront(
                            meta.get("storefront") or (default_sfs[0] if default_sfs else "us")
                        )
                    try:
                        artist_ids = await self._matched_artist_ids(
                            client, sorted(_used_tids()), disco_sf
                        )
                    except httpx.HTTPError as exc:
                        self._append_ai_log(f"Artist lookup failed: {exc}")
                        artist_ids = []
                    for artist_id in artist_ids:
                        rem = _remaining()
                        if not rem or self.ai_assist.itunes_calls >= max_itunes_calls:
                            break
                        try:
                            tracks = await self._discography_single_tracks(
                                client,
                                rel,
                                artist_id,
                                disco_sf,
                                visited_collections,
                                max_itunes_calls,
                            )
                        except httpx.HTTPError as exc:
                            self._append_ai_log(f"Discography lookup failed ({artist_id}): {exc}")
                            continue
                        if not tracks:
                            self._append_ai_log(f"Discography {artist_id}: no singles or EPs")
                            continue

                        found = match_tracks_to_itunes(
                            rel,
                            tracks,
                            threshold=_SONG_FALLBACK_THRESHOLD,
                            target_playable=rem,
                            excluded_track_ids=_used_tids(),
                        )
                        for m in found:
                            m["match_source"] = "deterministic"
                        found_idx = {int(m["track_index"]) for m in found}
                        still_remaining = [(i, t) for i, t in rem if i not in found_idx]
                        if still_remaining and self._llm_configured:
                            found.extend(
                                await self._llm_align_album_tracks(
                                    rel,
                                    still_remaining,
                                    tracks,
                                    excluded_track_ids=_used_tids()
                                    | {int(m["itunes_track_id"]) for m in found},
                                )
                            )

                        by_tid = {int(t["trackId"]): t for t in tracks}
                        added = 0
                        for row in sorted(found, key=lambda m: int(m["track_index"])):
                            tid = row.get("itunes_track_id")
                            if int(row["track_index"]) in matched_by_index or tid is None:
                                continue
                            if int(tid) in _used_tids():
                                continue
                            cand = by_tid.get(int(tid), {})
                            single_name = str(cand.get("collectionName") or "").strip() or None
                            _add_proposal(
                                row,
                                source_album_id=_parse_positive_int(cand.get("collectionId")),
                                source_album_name=single_name,
                                source_artist_name=_clean_matched_artist(cand.get("artistName")),
                                storefront=disco_sf,
                                match_source=str(row.get("match_source") or "deterministic"),
                            )
                            _record_album_name(single_name)
                            added += 1
                        if added > 0:
                            _sync_proposals()
                        self._append_ai_log(
                            f"Discography {artist_id}: +{added} draft track(s) from "
                            f"{len(tracks)} single/EP track(s) "
                            f"({len(matched_by_index)}/{total_tracks})"
                        )

            draft_count = len(proposed_by_index)
            final_count = self.ai_assist.matched_before + draft_count
            self.ai_assist.matched_now = final_count
            self.ai_assist.phase = "done"
            self.ai_assist.step_message = (
                f"Ready to review: {draft_count} proposed match(es)"
                if draft_count > 0
                else f"Done: 0 new matches found ({final_count}/{total_tracks} matched)"
            )
            self._append_ai_log(
                f"Finished draft scan: +{draft_count} proposed "
                f"({self.ai_assist.itunes_calls} iTunes, {self.ai_assist.llm_calls} LLM)"
            )
        except asyncio.CancelledError:
            _sync_proposals()
            draft_count = len(proposed_by_index)
            self.ai_assist.phase = "cancelled"
            self.ai_assist.step_message = (
                f"Cancelled ({draft_count} draft match(es) ready to review)"
            )
            self._append_ai_log("Cancelled — kept draft proposals for review")
            raise
        except Exception as exc:
            self.ai_assist.phase = "error"
            self.ai_assist.last_error = str(exc)[:240]
            self.ai_assist.step_message = f"Error: {str(exc)[:120]}"
            self._append_ai_log(f"Error: {str(exc)[:160]}")
            logger.exception("AI preview assist failed for release %s", release_id)
        finally:
            self.ai_assist.running = False
            self.ai_assist.finished_at = utc_now_iso()

    def start_ai_assist(
        self,
        release_id: int,
        *,
        merge: bool = True,
        max_itunes_calls: int = 28,
    ) -> dict[str, Any]:
        if self._ai_assist_task is not None and not self._ai_assist_task.done():
            raise RuntimeError("AI preview assist is already running")
        rel = self.store.get_release_by_id(release_id)
        if not rel:
            raise KeyError(f"Release {release_id} not found")
        existing_meta = self.store.get_release_preview_meta(release_id)
        if existing_meta and existing_meta.get("status") == "unavailable":
            raise ValueError(
                "Release is marked Not on Apple Music. Restore it first before running AI assist."
            )

        safe_budget = max(4, min(50, int(max_itunes_calls)))
        total_tracks = len(_playable_tracks(rel))
        existing_previews = self.store.get_release_track_previews(release_id) if merge else {}
        matched_before = len(existing_previews)
        title = str(rel.get("title") or "").strip() or f"Release {release_id}"

        self.ai_assist = AIAssistProgressData(
            running=True,
            release_id=int(release_id),
            release_title=title,
            phase="planning",
            step_message="Planning search strategy...",
            merge=merge,
            matched_before=matched_before,
            matched_now=matched_before,
            total_tracks=total_tracks,
            itunes_calls=0,
            max_itunes_calls=safe_budget,
            llm_calls=0,
            cost_usd=0.0,
            discovered_albums=[],
            proposed_matches=[],
            logs=[],
            last_error=None,
            started_at=utc_now_iso(),
            finished_at=None,
        )
        self._append_ai_log(
            f"Started AI assist for {title} ({matched_before}/{total_tracks} matched, "
            f"budget {safe_budget})"
        )
        loop = asyncio.get_running_loop()
        self._ai_assist_task = loop.create_task(
            self._run_ai_assist(
                int(release_id),
                rel,
                merge=merge,
                max_itunes_calls=safe_budget,
            )
        )
        return self.ai_assist.to_dict()

    async def backfill_matched_artists(self) -> dict[str, int]:
        missing_rows = self.store.list_track_previews_missing_artist()
        if not missing_rows:
            return {
                "missing": 0,
                "checked": 0,
                "updated": 0,
                "skipped": 0,
                "unresolved": 0,
                "requests": 0,
            }

        skipped = 0
        by_storefront: dict[str, list[dict[str, Any]]] = {}
        for row in missing_rows:
            tid_raw = row.get("itunes_track_id")
            if tid_raw is None or isinstance(tid_raw, bool):
                skipped += 1
                continue
            sf = _normalize_storefront(row.get("storefront"))
            by_storefront.setdefault(sf, []).append(row)

        checked = sum(len(rows) for rows in by_storefront.values())
        updated = 0
        requests = 0
        unresolved_rows: list[dict[str, Any]] = []
        tried_sfs: dict[tuple[int, int], set[str]] = {}

        async def _lookup_batch(
            client: httpx.AsyncClient, sf: str, rows: list[dict[str, Any]]
        ) -> list[dict[str, Any]]:
            nonlocal updated, requests
            still_missing: list[dict[str, Any]] = []
            unique_ids: list[str] = []
            seen_ids: set[int] = set()
            for r in rows:
                tid = int(r["itunes_track_id"])
                if tid not in seen_ids:
                    seen_ids.add(tid)
                    unique_ids.append(str(tid))
            for offset in range(0, len(unique_ids), 100):
                chunk_ids = unique_ids[offset : offset + 100]
                chunk_id_set = {int(cid) for cid in chunk_ids}
                chunk_rows = [r for r in rows if int(r["itunes_track_id"]) in chunk_id_set]
                requests += 1
                try:
                    data = await self._itunes_get_json(
                        client,
                        ITUNES_LOOKUP_URL,
                        {"id": ",".join(chunk_ids), "country": sf},
                    )
                except httpx.HTTPError as exc:
                    logger.warning("matched_artist lookup failed (%s): %s", sf, exc)
                    still_missing.extend(chunk_rows)
                    continue

                artist_by_tid: dict[int, str] = {}
                for item in data.get("results") or []:
                    if not isinstance(item, dict):
                        continue
                    tid_val = item.get("trackId")
                    if tid_val is None or isinstance(tid_val, bool):
                        continue
                    cleaned = _clean_matched_artist(item.get("artistName"))
                    if cleaned:
                        artist_by_tid[int(tid_val)] = cleaned

                batch_updates: list[tuple[str, int, int]] = []
                for r in chunk_rows:
                    key = (int(r["release_id"]), int(r["track_index"]))
                    tried_sfs.setdefault(key, set()).add(sf)
                    artist = artist_by_tid.get(int(r["itunes_track_id"]))
                    if artist:
                        batch_updates.append((artist, key[0], key[1]))
                    else:
                        still_missing.append(r)
                if batch_updates:
                    updated += self.store.update_missing_matched_artists(batch_updates)
            return still_missing

        async with httpx.AsyncClient(
            transport=self._transport,
            timeout=self._timeout,
            headers={"User-Agent": "VinylManagement/1.0"},
        ) as client:
            for sf, rows in by_storefront.items():
                unresolved_rows.extend(await _lookup_batch(client, sf, rows))

            for fallback_sf in ("us", "jp"):
                if not unresolved_rows:
                    break
                retry_rows = [
                    r
                    for r in unresolved_rows
                    if fallback_sf
                    not in tried_sfs.get((int(r["release_id"]), int(r["track_index"])), set())
                ]
                kept_out = [
                    r
                    for r in unresolved_rows
                    if fallback_sf
                    in tried_sfs.get((int(r["release_id"]), int(r["track_index"])), set())
                ]
                if retry_rows:
                    unresolved_rows = kept_out + await _lookup_batch(
                        client, fallback_sf, retry_rows
                    )

        return {
            "missing": len(missing_rows),
            "checked": checked,
            "updated": updated,
            "skipped": skipped,
            "unresolved": len(unresolved_rows),
            "requests": requests,
        }

    async def upgrade_extended_previews(
        self,
        release_id: int | None = None,
    ) -> dict[str, int]:
        if release_id is not None and not self.store.get_release_by_id(release_id):
            raise KeyError(f"Release {release_id} not found")

        rows = self.store.list_track_previews_for_upgrade(release_id=release_id)
        checked = len(rows)
        already_extended = 0
        candidates: list[dict[str, Any]] = []
        for row in rows:
            if _is_extended_preview_url(row.get("preview_url")):
                already_extended += 1
            else:
                candidates.append(row)

        if not candidates:
            return {
                "checked": checked,
                "already_extended": already_extended,
                "upgraded": 0,
                "unchanged": 0,
                "albums_fetched": 0,
            }

        by_storefront: dict[str, list[dict[str, Any]]] = {}
        for row in candidates:
            sf = _normalize_storefront(row.get("storefront"))
            by_storefront.setdefault(sf, []).append(row)

        resolved_album: dict[tuple[int, int], tuple[int, str]] = {}
        tried_sfs: dict[tuple[int, int], set[str]] = {}
        unresolved_rows: list[dict[str, Any]] = []

        async def _resolve_batch(
            client: httpx.AsyncClient,
            sf: str,
            batch_rows: list[dict[str, Any]],
        ) -> list[dict[str, Any]]:
            still_missing: list[dict[str, Any]] = []
            unique_ids: list[str] = []
            seen_ids: set[int] = set()
            for r in batch_rows:
                tid = int(r["itunes_track_id"])
                if tid not in seen_ids:
                    seen_ids.add(tid)
                    unique_ids.append(str(tid))
            for offset in range(0, len(unique_ids), 100):
                chunk_ids = unique_ids[offset : offset + 100]
                chunk_id_set = {int(cid) for cid in chunk_ids}
                chunk_rows = [r for r in batch_rows if int(r["itunes_track_id"]) in chunk_id_set]
                try:
                    data = await self._itunes_get_json(
                        client,
                        ITUNES_LOOKUP_URL,
                        {"id": ",".join(chunk_ids), "country": sf},
                    )
                except httpx.HTTPError as exc:
                    logger.warning("extended preview lookup failed (%s): %s", sf, exc)
                    still_missing.extend(chunk_rows)
                    continue

                cid_by_tid: dict[int, int] = {}
                for item in data.get("results") or []:
                    if not isinstance(item, dict):
                        continue
                    tid_val = _parse_positive_int(item.get("trackId"))
                    cid_val = _parse_positive_int(item.get("collectionId"))
                    if tid_val is not None and cid_val is not None:
                        cid_by_tid[tid_val] = cid_val

                for r in chunk_rows:
                    key = (int(r["release_id"]), int(r["track_index"]))
                    tried_sfs.setdefault(key, set()).add(sf)
                    cid_val = cid_by_tid.get(int(r["itunes_track_id"]))
                    if cid_val is not None:
                        resolved_album[key] = (cid_val, sf)
                    else:
                        still_missing.append(r)
            return still_missing

        albums_fetched = 0
        updates: list[tuple[str, str, int, int]] = []
        now = utc_now_iso()

        async with httpx.AsyncClient(
            transport=self._transport,
            timeout=self._timeout,
            headers={"User-Agent": "VinylManagement/1.0"},
        ) as client:
            for sf, batch_rows in by_storefront.items():
                unresolved_rows.extend(await _resolve_batch(client, sf, batch_rows))

            for fallback_sf in ("us", "jp"):
                if not unresolved_rows:
                    break
                retry_rows = [
                    r
                    for r in unresolved_rows
                    if fallback_sf
                    not in tried_sfs.get((int(r["release_id"]), int(r["track_index"])), set())
                ]
                kept_out = [
                    r
                    for r in unresolved_rows
                    if fallback_sf
                    in tried_sfs.get((int(r["release_id"]), int(r["track_index"])), set())
                ]
                if retry_rows:
                    unresolved_rows = kept_out + await _resolve_batch(
                        client, fallback_sf, retry_rows
                    )

            for r in unresolved_rows:
                key = (int(r["release_id"]), int(r["track_index"]))
                fallback_cid = _parse_positive_int(r.get("itunes_collection_id"))
                if fallback_cid is not None:
                    resolved_album[key] = (fallback_cid, _normalize_storefront(r.get("storefront")))

            unique_albums = list(dict.fromkeys(resolved_album.values()))
            ep_urls_by_album: dict[tuple[int, str], dict[int, str]] = {}
            for cid, sf in unique_albums:
                albums_fetched += 1
                _web_album, web_tracks = await self._fetch_apple_music_album_tracks(
                    client, cid, sf
                )
                ep_map: dict[int, str] = {}
                for wt in web_tracks:
                    wt_tid = _parse_positive_int(wt.get("trackId"))
                    wt_url = str(wt.get("previewUrl") or "").strip()
                    if wt_tid is not None and _is_extended_preview_url(wt_url):
                        ep_map[wt_tid] = wt_url
                ep_urls_by_album[(cid, sf)] = ep_map

        for r in candidates:
            key = (int(r["release_id"]), int(r["track_index"]))
            album_pair = resolved_album.get(key)
            if album_pair is None:
                continue
            new_url = ep_urls_by_album.get(album_pair, {}).get(int(r["itunes_track_id"]))
            if new_url and _is_extended_preview_url(new_url):
                updates.append((new_url, now, key[0], key[1]))

        upgraded = self.store.update_track_preview_urls(updates)
        if upgraded > 0:
            self._notify_changed()

        return {
            "checked": checked,
            "already_extended": already_extended,
            "upgraded": upgraded,
            "unchanged": len(candidates) - upgraded,
            "albums_fetched": albums_fetched,
        }

    def _collect_backfill_targets(self, *, force: bool = False) -> list[dict[str, Any]]:
        releases = self.store.list_releases()
        meta_map = self.store.list_release_preview_meta()
        dismissals = {} if force else self.store.list_media_triage_dismissals()
        seen: set[int] = set()
        targets: list[dict[str, Any]] = []
        for rel in releases:
            rid = int(rel["release_id"])
            if rid in seen:
                continue
            seen.add(rid)
            existing = meta_map.get(rid)
            if existing and existing.get("status") == "unavailable":
                continue
            if existing and existing.get("manual"):
                continue
            if not force and "previews" in dismissals.get(rid, ()):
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
        for task in (self._backfill_task, self._ai_assist_task):
            if task is not None and not task.done():
                task.cancel()
                try:
                    await task
                except asyncio.CancelledError:
                    pass
        self._backfill_task = None
        self._ai_assist_task = None
