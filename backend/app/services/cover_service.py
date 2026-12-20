from __future__ import annotations

import asyncio
import difflib
import ipaddress
import logging
import re
import socket
import struct
import time
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

import httpx

from app.db import VinylStore
from app.services.discogs_client import DiscogsClient, DiscogsError

logger = logging.getLogger(__name__)

MAX_IMAGE_BYTES = 10 * 1024 * 1024  # 10 MB

_VINYL_EXCLUSIVE_TITLE_KEYWORDS = (
    "box set",
    "boxset",
    "vinyl box",
    "vinyl set",
    "reconstructed",
    "analog edition",
    "analog best",
    "anniversary",
    "overwatch",
    "collector's edition",
    "collectors edition",
    "picture disc",
    "selection",
)

_BOUTIQUE_VINYL_LABELS = (
    "laced records",
    "mondo",
    "fangamer",
    "black screen records",
    "materia collective",
    "mana wave",
    "iam8bit",
    "very ok vinyl",
    "lost in cult",
    "mutant",
)

_CJK_RE = re.compile(r"[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]")
_KANA_RE = re.compile(r"[\u3040-\u30ff]")
_HAN_ONLY_RE = re.compile(r"[\u4e00-\u9fff]")
_ARTIST_SUFFIX_RE = re.compile(r"\s*\(\d+\)\s*$")
_DISCOGS_DIM_H_RE = re.compile(r"/h:(\d+)/")
_DISCOGS_DIM_W_RE = re.compile(r"/w:(\d+)/")
_SOUNDTRACK_NOISE_RE = re.compile(
    r"\s*[\(\[]\s*(?:original\s+(?:motion\s+picture\s+|series\s+|game\s+)?soundtrack|"
    r"music\s+from\s+[^)\]]+|limited\s+edition|deluxe\s+edition)\s*[\)\]]",
    re.I,
)
_WORD_RE = re.compile(r"[\w\u3040-\u30ff\u4e00-\u9fff\uac00-\ud7af]+", re.U)

_JPEG_SOF_MARKERS = {
    0xC0,
    0xC1,
    0xC2,
    0xC3,
    0xC5,
    0xC6,
    0xC7,
    0xC9,
    0xCA,
    0xCB,
    0xCD,
    0xCE,
    0xCF,
}


class CoverError(RuntimeError):
    """Raised when a cover URL or image payload is invalid."""


class CoverFetchError(RuntimeError):
    """Raised when downloading an upstream cover image fails."""


def effective_cover_url(
    release_id: int,
    discogs_cover: str | None,
    override: dict[str, Any] | None,
) -> tuple[str | None, str]:
    """Return (effective_url, source) for a release, preferring local cached overrides."""
    if override:
        source = str(override.get("source") or "custom_url")
        if override.get("local_filename"):
            updated = str(override.get("updated_at") or "")
            version = re.sub(r"[^0-9A-Za-z]", "", updated) or "1"
            return f"/api/covers/{release_id}/image?v={version}", source
        if override.get("source_url"):
            return str(override["source_url"]), source
    return discogs_cover, "discogs"


def parse_discogs_url_dimensions(url: str | None) -> tuple[int | None, int | None]:
    if not url:
        return None, None
    wm = _DISCOGS_DIM_W_RE.search(url)
    hm = _DISCOGS_DIM_H_RE.search(url)
    width = int(wm.group(1)) if wm else None
    height = int(hm.group(1)) if hm else None
    return width, height


def audit_release_cover(
    rel: dict[str, Any],
    override: dict[str, Any] | None = None,
) -> dict[str, Any]:
    discogs_cover = rel.get("cover_image") or rel.get("thumb") or None
    width, height = parse_discogs_url_dimensions(discogs_cover)
    ratio: float | None = None
    issues: list[str] = []

    if not discogs_cover:
        issues.append("no_cover")
    elif width and height and width > 0 and height > 0:
        ratio = round(min(width, height) / max(width, height), 3)
        if ratio < 0.96:
            issues.append("non_square")
        if max(width, height) < 500:
            issues.append("low_res")

    reasons: list[str] = []
    title_low = str(rel.get("title") or "").lower()
    formats = rel.get("formats") or []
    labels = rel.get("labels") or []

    for fmt in formats:
        descs = [str(d).lower() for d in (fmt.get("descriptions") or [])]
        name_low = str(fmt.get("name") or "").lower()
        if "box set" in name_low or "box set" in descs:
            if "Box set format" not in reasons:
                reasons.append("Box set format")
        if "picture disc" in descs:
            if "Picture disc format" not in reasons:
                reasons.append("Picture disc format")
        if "shape" in descs:
            if "Shaped vinyl format" not in reasons:
                reasons.append("Shaped vinyl format")

    for kw in _VINYL_EXCLUSIVE_TITLE_KEYWORDS:
        if kw in title_low:
            reasons.append(f"Title keyword: {kw}")
            break

    if not rel.get("master_id"):
        for lbl in labels:
            lname = str(lbl.get("name") or "").lower()
            if any(b in lname for b in _BOUTIQUE_VINYL_LABELS):
                reasons.append(f"Boutique label without master: {lbl.get('name')}")
                break

    if override:
        status = "upgraded"
    elif issues:
        status = "flagged"
    else:
        status = "ok"

    return {
        "status": status,
        "issues": issues,
        "discogs_width": width,
        "discogs_height": height,
        "aspect_ratio": ratio,
        "likely_vinyl_exclusive": bool(reasons),
        "vinyl_exclusive_reasons": reasons,
    }


def clean_artist_name(name: str) -> str:
    cleaned = _ARTIST_SUFFIX_RE.sub("", name or "").strip()
    if cleaned.lower() in {"various", "various artists"}:
        return ""
    return cleaned


def _clean_title_for_search(title: str) -> str:
    primary = (title or "").split(" = ", 1)[0].strip()
    if len(primary) > 28:
        stripped = _SOUNDTRACK_NOISE_RE.sub("", primary).strip()
        if stripped:
            primary = stripped
    return re.sub(r"\s+", " ", primary).strip(" -–—")


def build_search_query(rel: dict[str, Any]) -> str:
    title = _clean_title_for_search(str(rel.get("title") or ""))
    artists = [clean_artist_name(str(a)) for a in (rel.get("artists") or [])]
    first_artist = next((a for a in artists if a), "")
    parts = [p for p in (title, first_artist) if p]
    return " ".join(parts).strip() or str(rel.get("title") or "").strip()


def _detect_storefronts(rel: dict[str, Any], query: str) -> list[str]:
    storefronts = ["us"]
    hay = " ".join(
        [
            query,
            str(rel.get("title") or ""),
            " ".join(str(a) for a in (rel.get("artists") or [])),
            " ".join(str(s) for s in (rel.get("styles") or [])),
        ]
    )
    low = hay.lower()
    if _KANA_RE.search(hay) or any(
        k in low for k in ("anison", "j-pop", "j-rock", "anime", "city pop", "kayōkyoku")
    ):
        storefronts.append("jp")
    elif _HAN_ONLY_RE.search(hay) or any(
        k in low for k in ("cantopop", "mandopop", "hong kong", "taiwan")
    ):
        storefronts.append("hk")
    return storefronts


def _tokens(text: str) -> set[str]:
    return {t.lower() for t in _WORD_RE.findall(text or "") if len(t) > 0}


def _score_candidate(
    rel: dict[str, Any],
    cand_title: str,
    cand_artist: str,
    cand_track_count: int | None,
    width: int | None,
    height: int | None,
) -> float:
    rel_title = _clean_title_for_search(str(rel.get("title") or "")).lower()
    c_title = (cand_title or "").lower()
    title_seq = difflib.SequenceMatcher(None, rel_title, c_title).ratio() if rel_title else 0.0
    r_toks = _tokens(rel_title)
    c_toks = _tokens(c_title)
    title_overlap = (len(r_toks & c_toks) / len(r_toks)) if r_toks else 0.0
    title_score = max(title_seq, title_overlap * 0.92)

    rel_artists = [clean_artist_name(str(a)).lower() for a in (rel.get("artists") or [])]
    rel_artists = [a for a in rel_artists if a]
    c_artist = (cand_artist or "").lower()
    if rel_artists and c_artist:
        artist_score = max(
            difflib.SequenceMatcher(None, ra, c_artist).ratio() for ra in rel_artists
        )
        if any(ra in c_artist or c_artist in ra for ra in rel_artists):
            artist_score = max(artist_score, 0.9)
    else:
        artist_score = 0.65

    track_score = 0.5
    rel_tracks = [t for t in (rel.get("tracklist") or []) if t.get("type") != "heading"]
    if cand_track_count and rel_tracks:
        diff = abs(len(rel_tracks) - cand_track_count)
        track_score = max(0.0, 1.0 - (diff / max(len(rel_tracks), cand_track_count)))

    res_bonus = 0.0
    if width and height:
        max_dim = max(width, height)
        if max_dim >= 1000:
            res_bonus = 0.05
        elif max_dim >= 600:
            res_bonus = 0.02

    raw = (title_score * 0.58) + (artist_score * 0.27) + (track_score * 0.10) + res_bonus
    return round(min(1.0, max(0.0, raw)), 3)


def _parse_jpeg_size(data: bytes) -> tuple[int | None, int | None]:
    idx = 2
    n = len(data)
    while idx + 1 < n:
        if data[idx] != 0xFF:
            idx += 1
            continue
        while idx < n and data[idx] == 0xFF:
            idx += 1
        if idx >= n:
            break
        marker = data[idx]
        idx += 1
        if marker in (0xD8, 0xD9, 0x01, 0x00) or 0xD0 <= marker <= 0xD7:
            continue
        if marker == 0xDA:
            break
        if idx + 2 > n:
            break
        seg_len = struct.unpack(">H", data[idx : idx + 2])[0]
        if marker in _JPEG_SOF_MARKERS:
            if idx + 7 <= n:
                height, width = struct.unpack(">HH", data[idx + 3 : idx + 7])
                return int(width), int(height)
            break
        if seg_len < 2:
            break
        idx += seg_len
    return None, None


def _parse_webp_size(data: bytes) -> tuple[int | None, int | None]:
    if len(data) < 30:
        return None, None
    chunk = data[12:16]
    if chunk == b"VP8X" and len(data) >= 30:
        width = int.from_bytes(data[24:27], "little") + 1
        height = int.from_bytes(data[27:30], "little") + 1
        return width, height
    if chunk == b"VP8L" and len(data) >= 25 and data[20] == 0x2F:
        bits = struct.unpack("<I", data[21:25])[0]
        width = (bits & 0x3FFF) + 1
        height = ((bits >> 14) & 0x3FFF) + 1
        return width, height
    if chunk == b"VP8 " and len(data) >= 30 and data[23:26] == b"\x9d\x01\x2a":
        raw_w, raw_h = struct.unpack("<HH", data[26:30])
        return raw_w & 0x3FFF, raw_h & 0x3FFF
    return None, None


def inspect_image_bytes(data: bytes) -> tuple[str, str, int | None, int | None]:
    """Validate raw image bytes and return (ext, content_type, width, height)."""
    if not data:
        raise CoverError("Image payload is empty")
    if len(data) > MAX_IMAGE_BYTES:
        raise CoverError("Image exceeds maximum allowed size (10 MB)")

    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        if len(data) >= 24 and data[12:16] == b"IHDR":
            width, height = struct.unpack(">II", data[16:24])
            return "png", "image/png", int(width), int(height)
        return "png", "image/png", None, None

    if data.startswith(b"\xff\xd8\xff"):
        width, height = _parse_jpeg_size(data)
        return "jpg", "image/jpeg", width, height

    if len(data) >= 12 and data.startswith(b"RIFF") and data[8:12] == b"WEBP":
        width, height = _parse_webp_size(data)
        return "webp", "image/webp", width, height

    raise CoverError("Unsupported image format (expected JPEG, PNG, or WebP)")


def validate_image_url(url: str, *, check_dns: bool = True) -> str:
    """Validate that url is an HTTP(S) URL pointing to a public host (SSRF guard)."""
    cleaned = (url or "").strip()
    parsed = urlparse(cleaned)
    if parsed.scheme not in {"http", "https"}:
        raise CoverError("Image URL must use http:// or https://")
    host = (parsed.hostname or "").strip().lower()
    if not host:
        raise CoverError("Image URL must include a valid hostname")
    if host == "localhost" or host.endswith(".local") or host.endswith(".internal"):
        raise CoverError("Image URL host is not allowed")

    # Reject non-global IP literals immediately
    try:
        ip_obj = ipaddress.ip_address(host)
    except ValueError:
        ip_obj = None
    if ip_obj is not None and not ip_obj.is_global:
        raise CoverError("Image URL must not point to a private or local IP address")

    if check_dns and ip_obj is None:
        try:
            infos = socket.getaddrinfo(host, None, type=socket.SOCK_STREAM)
        except socket.gaierror as exc:
            raise CoverError(f"Could not resolve image host: {host}") from exc
        if not infos:
            raise CoverError(f"Could not resolve image host: {host}")
        for info in infos:
            resolved_ip = ipaddress.ip_address(info[4][0])
            if not resolved_ip.is_global:
                raise CoverError("Image URL resolved to a non-public IP address")

    return cleaned


class CoverService:
    def __init__(
        self,
        store: VinylStore,
        discogs_client: DiscogsClient,
        *,
        covers_dir: Path,
        itunes_min_interval: float = 1.5,
        http_client: httpx.AsyncClient | None = None,
        check_dns: bool = True,
        user_agent: str = "VinylManagement/1.0",
    ) -> None:
        self.store = store
        self.discogs_client = discogs_client
        self.covers_dir = covers_dir
        self.itunes_min_interval = itunes_min_interval
        self._http_client = http_client
        self._check_dns = check_dns
        self._user_agent = user_agent
        self._itunes_lock = asyncio.Lock()
        self._last_itunes_call = 0.0

    def _client_ctx(self) -> tuple[httpx.AsyncClient, bool]:
        if self._http_client is not None:
            return self._http_client, False
        return (
            httpx.AsyncClient(
                timeout=15.0,
                follow_redirects=True,
                headers={"User-Agent": self._user_agent},
            ),
            True,
        )

    async def _search_itunes(
        self,
        release: dict[str, Any],
        query: str,
        country: str,
    ) -> list[dict[str, Any]]:
        async with self._itunes_lock:
            now = time.monotonic()
            wait = self.itunes_min_interval - (now - self._last_itunes_call)
            if wait > 0:
                await asyncio.sleep(wait)
            self._last_itunes_call = time.monotonic()

            client, owns = self._client_ctx()
            try:
                resp = await client.get(
                    "https://itunes.apple.com/search",
                    params={
                        "term": query,
                        "entity": "album",
                        "country": country,
                        "limit": 6,
                    },
                )
                resp.raise_for_status()
                payload = resp.json()
            finally:
                if owns:
                    await client.aclose()

        results: list[dict[str, Any]] = []
        for row in payload.get("results", []) or []:
            art100 = str(row.get("artworkUrl100") or "")
            if not art100:
                continue
            hi_url = re.sub(r"\d+x\d+bb", "1000x1000bb", art100)
            preview_url = re.sub(r"\d+x\d+bb", "300x300bb", art100)
            title = str(row.get("collectionName") or "").strip()
            artist = str(row.get("artistName") or "").strip()
            track_count = row.get("trackCount")
            score = _score_candidate(
                release,
                title,
                artist,
                int(track_count) if isinstance(track_count, int) else None,
                1000,
                1000,
            )
            results.append(
                {
                    "source": "itunes",
                    "source_url": hi_url,
                    "preview_url": preview_url,
                    "title": title,
                    "artist": artist,
                    "width": 1000,
                    "height": 1000,
                    "score": score,
                    "storefront": country.upper(),
                }
            )
        return results

    async def _search_deezer(
        self,
        release: dict[str, Any],
        query: str,
    ) -> list[dict[str, Any]]:
        client, owns = self._client_ctx()
        try:
            resp = await client.get(
                "https://api.deezer.com/search/album",
                params={"q": query, "limit": 6},
            )
            resp.raise_for_status()
            payload = resp.json()
        finally:
            if owns:
                await client.aclose()

        results: list[dict[str, Any]] = []
        for row in payload.get("data", []) or []:
            hi_url = str(row.get("cover_xl") or row.get("cover_big") or "")
            if not hi_url:
                continue
            preview_url = str(row.get("cover_medium") or row.get("cover_big") or hi_url)
            title = str(row.get("title") or "").strip()
            artist_obj = row.get("artist") or {}
            artist = str(artist_obj.get("name") or "").strip()
            track_count = row.get("nb_tracks")
            is_xl = bool(row.get("cover_xl"))
            dim = 1000 if is_xl else 500
            score = _score_candidate(
                release,
                title,
                artist,
                int(track_count) if isinstance(track_count, int) else None,
                dim,
                dim,
            )
            results.append(
                {
                    "source": "deezer",
                    "source_url": hi_url,
                    "preview_url": preview_url,
                    "title": title,
                    "artist": artist,
                    "width": dim,
                    "height": dim,
                    "score": score,
                    "storefront": None,
                }
            )
        return results

    async def _fetch_discogs_master(self, release: dict[str, Any]) -> list[dict[str, Any]]:
        master_id = release.get("master_id")
        if not master_id or not self.discogs_client.is_configured:
            return []
        try:
            master = await self.discogs_client.get_master(int(master_id))
        except DiscogsError as exc:
            logger.warning("Could not fetch Discogs master %s: %s", master_id, exc)
            return []

        images = master.get("images") or []
        if not images:
            return []
        # Prefer primary image first
        ordered = sorted(images, key=lambda img: 0 if img.get("type") == "primary" else 1)
        img = ordered[0]
        uri = str(img.get("uri") or "")
        if not uri:
            return []
        preview = str(img.get("uri150") or uri)
        w = int(img["width"]) if img.get("width") else None
        h = int(img["height"]) if img.get("height") else None
        return [
            {
                "source": "discogs_master",
                "source_url": uri,
                "preview_url": preview,
                "title": str(master.get("title") or release.get("title") or ""),
                "artist": ", ".join(str(a) for a in (release.get("artists") or [])),
                "width": w,
                "height": h,
                "score": 0.6,
                "storefront": "MASTER",
            }
        ]

    async def search_candidates(
        self,
        release: dict[str, Any],
        query: str | None = None,
    ) -> tuple[str, list[dict[str, Any]]]:
        effective_query = (query or "").strip() or build_search_query(release)
        storefronts = _detect_storefronts(release, effective_query)

        tasks = [self._search_itunes(release, effective_query, sf) for sf in storefronts]
        tasks.append(self._search_deezer(release, effective_query))
        tasks.append(self._fetch_discogs_master(release))

        outcomes = await asyncio.gather(*tasks, return_exceptions=True)
        seen_urls: set[str] = set()
        candidates: list[dict[str, Any]] = []
        for outcome in outcomes:
            if isinstance(outcome, BaseException):
                logger.warning("Cover candidate lookup failed: %s", outcome)
                continue
            for cand in outcome:
                url = cand["source_url"]
                if url in seen_urls:
                    continue
                seen_urls.add(url)
                candidates.append(cand)

        candidates.sort(key=lambda c: (-float(c["score"]), -(int(c.get("width") or 0))))
        return effective_query, candidates[:12]

    def _remove_cached_files(self, release_id: int) -> None:
        if not self.covers_dir.is_dir():
            return
        for existing in self.covers_dir.glob(f"rel_{release_id}.*"):
            try:
                existing.unlink()
            except OSError:
                pass

    async def apply_cover(
        self,
        release_id: int,
        *,
        source: str,
        source_url: str,
    ) -> dict[str, Any]:
        safe_url = validate_image_url(source_url, check_dns=self._check_dns)

        client, owns = self._client_ctx()
        try:
            resp = await client.get(safe_url)
            resp.raise_for_status()
            if resp.url is not None:
                validate_image_url(str(resp.url), check_dns=self._check_dns)
            data = resp.content
        except CoverError:
            raise
        except httpx.HTTPError as exc:
            raise CoverFetchError(f"Failed to download cover image: {exc}") from exc
        finally:
            if owns:
                await client.aclose()

        ext, content_type, width, height = inspect_image_bytes(data)

        self.covers_dir.mkdir(parents=True, exist_ok=True)
        self._remove_cached_files(release_id)
        filename = f"rel_{release_id}.{ext}"
        dest = self.covers_dir / filename
        tmp = self.covers_dir / f".{filename}.tmp"
        tmp.write_bytes(data)
        tmp.replace(dest)

        return self.store.upsert_cover_override(
            release_id,
            source=source,
            source_url=safe_url,
            local_filename=filename,
            content_type=content_type,
            width=width,
            height=height,
        )

    def reset_cover(self, release_id: int) -> bool:
        deleted = self.store.delete_cover_override(release_id)
        self._remove_cached_files(release_id)
        return deleted is not None

    def get_cached_image_path(self, release_id: int) -> tuple[Path, str] | None:
        override = self.store.get_cover_override(release_id)
        if not override or not override.get("local_filename"):
            return None
        name = str(override["local_filename"])
        if Path(name).name != name:
            return None
        path = (self.covers_dir / name).resolve()
        try:
            path.relative_to(self.covers_dir.resolve())
        except ValueError:
            return None
        if not path.is_file():
            return None
        content_type = str(override.get("content_type") or "image/jpeg")
        return path, content_type
