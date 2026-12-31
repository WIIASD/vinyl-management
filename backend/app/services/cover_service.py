from __future__ import annotations

import asyncio
import base64
import binascii
import difflib
import ipaddress
import logging
import os
import re
import socket
import struct
import threading
import time
from pathlib import Path
from typing import Any
from urllib.parse import parse_qsl, urlencode, urlparse, urlunparse

import httpx
from PIL import Image, ImageOps, UnidentifiedImageError

from app.db import VinylStore
from app.services.discogs_client import DiscogsClient, DiscogsError
from app.services.palette import extract_cover_palette

logger = logging.getLogger(__name__)

MAX_IMAGE_BYTES = 10 * 1024 * 1024  # 10 MB
ALLOWED_THUMB_WIDTHS: frozenset[int] = frozenset({160, 512, 1200})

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

_PUBLISHER_SHOPIFY_STORES: tuple[tuple[str, str, str], ...] = (
    ("laced", "www.lacedrecords.com", "Laced"),
    ("black screen", "blackscreenrecords.com", "Black Screen"),
    ("mana wave", "manawave.co", "Mana Wave"),
    ("materia", "materia.store", "Materia"),
    ("iam8bit", "www.iam8bit.com", "iam8bit"),
    ("mondo", "mondoshop.com", "Mondo"),
    ("very ok vinyl", "www.veryokvinyl.com", "Very Ok Vinyl"),
)

_BROAD_VINYL_SHOPIFY_STORES: tuple[tuple[str, str], ...] = (
    ("lightintheattic.net", "Light in the Attic"),
    ("cartridgethunder.com", "Cartridge Thunder"),
    ("www.veryokvinyl.com", "Very Ok Vinyl"),
    ("arclineusa.com", "ArcLine"),
)

_HARD_MERCH_RE = re.compile(
    r"\b(t-shirt|shirt|hoodie|plush|enamel\s+pin|pin\s+set|poster|slipmat|tote)\b",
    re.I,
)
_MEDIA_EXCLUDE_RE = re.compile(r"\b(cassette|cd)\b", re.I)
_VINYL_KEEP_RE = re.compile(r"\b(vinyl|lp|2xlp|3xlp|4xlp|boxset|box\s+set)\b", re.I)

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
_DATA_URL_IMAGE_RE = re.compile(r"^data:image/[a-zA-Z0-9.+-]+;base64,(.+)$")
_UNSAFE_FILENAME_RE = re.compile(r"[^A-Za-z0-9._-]+")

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


def ensure_cover_thumbnail(
    orig_path: Path,
    thumbs_dir: Path,
    width: int,
    *,
    prefer_webp: bool = False,
) -> tuple[Path, str] | None:
    """Return a cached/newly created thumbnail ``(path, content_type)`` or ``None``.

    Returns ``None`` when the source image is already ``<= width`` on its longest side
    or cannot be decoded.
    """
    if prefer_webp:
        candidate = thumbs_dir / f"{orig_path.stem}_w{width}.webp"
        if candidate.is_file():
            return candidate, "image/webp"
    else:
        for ext, ct in (("jpg", "image/jpeg"), ("png", "image/png")):
            candidate = thumbs_dir / f"{orig_path.stem}_w{width}.{ext}"
            if candidate.is_file():
                return candidate, ct

    try:
        with Image.open(orig_path) as raw_img:
            orig_w, orig_h = raw_img.size
            if max(orig_w, orig_h) <= width:
                return None

            img = ImageOps.exif_transpose(raw_img)
            has_alpha = img.mode in {"RGBA", "LA", "PA"} or (
                img.mode == "P" and "transparency" in img.info
            )
            if prefer_webp:
                if has_alpha:
                    if img.mode not in {"RGBA", "LA"}:
                        img = img.convert("RGBA")
                elif img.mode != "RGB":
                    img = img.convert("RGB")
                ext, content_type = "webp", "image/webp"
            elif has_alpha:
                if img.mode not in {"RGBA", "LA"}:
                    img = img.convert("RGBA")
                ext, content_type = "png", "image/png"
            else:
                if img.mode != "RGB":
                    img = img.convert("RGB")
                ext, content_type = "jpg", "image/jpeg"

            img.thumbnail((width, width), Image.Resampling.LANCZOS)
            thumbs_dir.mkdir(parents=True, exist_ok=True)
            dest = thumbs_dir / f"{orig_path.stem}_w{width}.{ext}"
            tmp = thumbs_dir / f".{dest.name}.{os.getpid()}.{threading.get_ident()}.tmp"
            try:
                if ext == "webp":
                    img.save(tmp, format="WEBP", quality=85, method=4)
                elif ext == "png":
                    img.save(tmp, format="PNG", optimize=True)
                else:
                    jpeg_quality = 85 if width >= 1200 else 88
                    img.save(
                        tmp,
                        format="JPEG",
                        quality=jpeg_quality,
                        optimize=True,
                        progressive=True,
                    )
                os.replace(tmp, dest)
            except Exception:
                try:
                    tmp.unlink(missing_ok=True)
                except OSError:
                    pass
                raise
            return dest, content_type
    except (UnidentifiedImageError, OSError, ValueError):
        logger.debug(
            "Thumbnail generation failed for %s; skipping thumbnail",
            orig_path,
            exc_info=True,
        )
        return None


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


def _with_query_width(url: str, width: int) -> str:
    parsed = urlparse(url)
    params = [(k, v) for k, v in parse_qsl(parsed.query, keep_blank_values=True) if k != "width"]
    params.append(("width", str(width)))
    return urlunparse(parsed._replace(query=urlencode(params)))


def upgrade_cdn_image_url(url: str) -> str | None:
    """Return an upgraded high-resolution CDN URL variant, or None if unchanged."""
    cleaned = (url or "").strip()
    if not cleaned:
        return None
    parsed = urlparse(cleaned)
    host = (parsed.hostname or "").lower()
    path = parsed.path
    upgraded = cleaned

    if host == "i.ebayimg.com":
        m = re.search(r"/s-l(\d+)(\.[A-Za-z]+)$", path)
        if m and int(m.group(1)) < 1200:
            new_path = re.sub(r"/s-l\d+(\.[A-Za-z]+)$", r"/s-l1600\1", path)
            upgraded = urlunparse(parsed._replace(path=new_path))
    elif "cdn.shopify.com" in host or "/cdn/shop/" in path:
        new_path = re.sub(
            r"_(?:\d+x\d*|small|medium|compact|grande)(?=\.(?:jpe?g|png|webp)$)",
            "",
            path,
            flags=re.I,
        )
        pairs = parse_qsl(parsed.query, keep_blank_values=True)
        new_pairs: list[tuple[str, str]] = []
        changed_q = False
        for k, v in pairs:
            if k.lower() == "width" and v.isdigit() and int(v) < 1000:
                new_pairs.append((k, "1200"))
                changed_q = True
            else:
                new_pairs.append((k, v))
        if new_path != path or changed_q:
            upgraded = urlunparse(parsed._replace(path=new_path, query=urlencode(new_pairs)))
    elif "scdn.co" in host or "spotifycdn.com" in host:
        new_path = path.replace("ab67616d00001e02", "ab67616d0000b273").replace(
            "ab67616d00004851", "ab67616d0000b273"
        )
        if new_path != path:
            upgraded = urlunparse(parsed._replace(path=new_path))
    elif "media-amazon.com" in host or "ssl-images-amazon.com" in host:

        def _repl_amazon(match: re.Match[str]) -> str:
            nums = [int(n) for n in re.findall(r"\d+", match.group(0))]
            if nums and max(nums) >= 1000:
                return match.group(0)
            return "._SL1500_"

        new_path = re.sub(
            r"\._(?:S[XYLR]\d+|AC_US\d+|UF\d+,\d+)_",
            _repl_amazon,
            path,
        )
        if new_path != path:
            upgraded = urlunparse(parsed._replace(path=new_path))

    return upgraded if upgraded != cleaned else None


def _select_shopify_stores(
    release: dict[str, Any],
    purchase: dict[str, Any] | None = None,
) -> list[tuple[str, str, bool]]:
    """Return up to 4 (host, label, is_publisher_match) Shopify vinyl stores."""
    hay_parts = [str(lbl.get("name") or "") for lbl in (release.get("labels") or [])]
    if purchase and purchase.get("retailer"):
        hay_parts.append(str(purchase["retailer"]))
    hay = " ".join(hay_parts).lower()

    selected: list[tuple[str, str, bool]] = []
    seen_hosts: set[str] = set()

    for needle, host, label in _PUBLISHER_SHOPIFY_STORES:
        if needle in hay and host not in seen_hosts:
            selected.append((host, label, True))
            seen_hosts.add(host)

    for host, label in _BROAD_VINYL_SHOPIFY_STORES:
        if len(selected) >= 4:
            break
        if host not in seen_hosts:
            selected.append((host, label, False))
            seen_hosts.add(host)

    return selected[:4]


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

    async def _search_shopify_store(
        self,
        release: dict[str, Any],
        query: str,
        host: str,
        store_label: str,
        *,
        is_vinyl_exclusive: bool,
        is_publisher_match: bool,
    ) -> list[dict[str, Any]]:
        client, owns = self._client_ctx()
        try:
            resp = await client.get(
                f"https://{host}/search/suggest.json",
                params={
                    "q": query,
                    "resources[type]": "product",
                    "resources[limit]": 4,
                },
                timeout=8.0,
            )
            resp.raise_for_status()
            payload = resp.json()
        finally:
            if owns:
                await client.aclose()

        products = ((payload.get("resources") or {}).get("results") or {}).get("products") or []
        results: list[dict[str, Any]] = []
        for prod in products:
            title = str(prod.get("title") or "").strip()
            ptype = str(prod.get("type") or "").strip()
            vendor = str(prod.get("vendor") or "").strip()
            combined = f"{title} {ptype}"
            if _HARD_MERCH_RE.search(combined) or ptype.lower() in {
                "apparel",
                "merch",
                "clothing",
                "accessories",
            }:
                continue
            if _MEDIA_EXCLUDE_RE.search(combined) and not _VINYL_KEEP_RE.search(combined):
                continue

            feat = prod.get("featured_image")
            raw_url = ""
            width: int | None = None
            height: int | None = None
            aspect_ratio: float | None = None
            if isinstance(feat, dict):
                raw_url = str(feat.get("url") or "")
                if isinstance(feat.get("width"), (int, float)):
                    width = int(feat["width"])
                if isinstance(feat.get("height"), (int, float)):
                    height = int(feat["height"])
                if isinstance(feat.get("aspect_ratio"), (int, float)):
                    aspect_ratio = float(feat["aspect_ratio"])
            if not raw_url:
                raw_url = str(prod.get("image") or "")
            if not raw_url:
                continue

            if raw_url.startswith("//"):
                raw_url = f"https:{raw_url}"
            if aspect_ratio is not None and not (0.85 <= aspect_ratio <= 1.18):
                continue

            if width is None or width > 1400:
                source_url = _with_query_width(raw_url, 1200)
                effective_w = 1200
                effective_h = 1200 if aspect_ratio is None else int(round(1200 / aspect_ratio))
            else:
                source_url = raw_url
                effective_w = width
                effective_h = height

            preview_url = _with_query_width(raw_url, 400)
            score = _score_candidate(release, title, vendor, None, effective_w, effective_h)
            if is_vinyl_exclusive:
                score = min(1.0, round(score + 0.08, 3))
            if is_publisher_match:
                score = min(1.0, round(score + 0.05, 3))

            results.append(
                {
                    "source": "shopify",
                    "source_url": source_url,
                    "preview_url": preview_url,
                    "title": title,
                    "artist": vendor,
                    "width": effective_w,
                    "height": effective_h,
                    "score": score,
                    "storefront": store_label,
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

        results: list[dict[str, Any]] = []
        images = master.get("images") or []
        ordered = sorted(images, key=lambda img: 0 if img.get("type") == "primary" else 1)
        for img in ordered:
            if len(results) >= 2:
                break
            uri = str(img.get("uri") or "")
            if not uri:
                continue
            w = int(img["width"]) if img.get("width") else None
            h = int(img["height"]) if img.get("height") else None
            if w and h:
                if max(w, h) < 300:
                    continue
                if (min(w, h) / max(w, h)) < 0.85:
                    continue
            preview = str(img.get("uri150") or uri)
            results.append(
                {
                    "source": "discogs_master",
                    "source_url": uri,
                    "preview_url": preview,
                    "title": str(master.get("title") or release.get("title") or ""),
                    "artist": ", ".join(str(a) for a in (release.get("artists") or [])),
                    "width": w,
                    "height": h,
                    "score": 0.62 if len(results) == 0 else 0.56,
                    "storefront": "MASTER",
                }
            )

        current_cover = str(release.get("cover_image") or release.get("thumb") or "")
        seen_sibling: set[str] = {r["source_url"] for r in results}
        try:
            versions = await self.discogs_client.get_master_versions(int(master_id), per_page=10)
        except DiscogsError as exc:
            logger.warning("Could not fetch Discogs master %s versions: %s", master_id, exc)
            versions = []

        sibling_added = 0
        for ver in versions:
            if sibling_added >= 2:
                break
            thumb = str(ver.get("thumb") or "")
            if not thumb or "spacer.gif" in thumb:
                continue
            if thumb == current_cover or thumb in seen_sibling:
                continue
            seen_sibling.add(thumb)
            sw, sh = parse_discogs_url_dimensions(thumb)
            results.append(
                {
                    "source": "discogs_master",
                    "source_url": thumb,
                    "preview_url": thumb,
                    "title": str(ver.get("title") or release.get("title") or ""),
                    "artist": str(ver.get("label") or ver.get("country") or ""),
                    "width": sw,
                    "height": sh,
                    "score": 0.52,
                    "storefront": "SIBLING",
                }
            )
            sibling_added += 1

        return results

    async def search_candidates(
        self,
        release: dict[str, Any],
        query: str | None = None,
        purchase: dict[str, Any] | None = None,
    ) -> tuple[str, list[dict[str, Any]]]:
        effective_query = (query or "").strip() or build_search_query(release)
        storefronts = _detect_storefronts(release, effective_query)
        audit = audit_release_cover(release, None)
        is_vinyl_exclusive = bool(audit.get("likely_vinyl_exclusive"))
        shopify_stores = _select_shopify_stores(release, purchase=purchase)

        tasks = [self._search_itunes(release, effective_query, sf) for sf in storefronts]
        tasks.append(self._search_deezer(release, effective_query))
        for host, label, is_pub in shopify_stores:
            tasks.append(
                self._search_shopify_store(
                    release,
                    effective_query,
                    host,
                    label,
                    is_vinyl_exclusive=is_vinyl_exclusive,
                    is_publisher_match=is_pub,
                )
            )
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
        return effective_query, candidates[:16]

    def _remove_cached_files(self, release_id: int) -> None:
        if not self.covers_dir.is_dir():
            return
        for existing in self.covers_dir.glob(f"rel_{release_id}.*"):
            try:
                existing.unlink()
            except OSError:
                pass
        thumbs_dir = self.covers_dir / "thumbs"
        if thumbs_dir.is_dir():
            for existing in thumbs_dir.glob(f"rel_{release_id}_*"):
                try:
                    existing.unlink()
                except OSError:
                    pass

    async def _download_and_inspect(
        self, url: str
    ) -> tuple[bytes, str, str, int | None, int | None]:
        safe_url = validate_image_url(url, check_dns=self._check_dns)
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
        return data, ext, content_type, width, height

    def _save_cover_bytes(
        self,
        release_id: int,
        data: bytes,
        *,
        source: str,
        source_url: str,
    ) -> dict[str, Any]:
        ext, content_type, width, height = inspect_image_bytes(data)
        self.covers_dir.mkdir(parents=True, exist_ok=True)
        self._remove_cached_files(release_id)
        filename = f"rel_{release_id}.{ext}"
        dest = self.covers_dir / filename
        tmp = self.covers_dir / f".{filename}.tmp"
        tmp.write_bytes(data)
        tmp.replace(dest)

        override = self.store.upsert_cover_override(
            release_id,
            source=source,
            source_url=source_url,
            local_filename=filename,
            content_type=content_type,
            width=width,
            height=height,
        )
        try:
            cover_url, _src = effective_cover_url(release_id, None, override)
            palette = extract_cover_palette(data)
            if palette and cover_url:
                self.store.upsert_cover_palette(
                    release_id,
                    source_key=cover_url,
                    **palette,
                )
            else:
                self.store.delete_cover_palette(release_id)
        except Exception:
            logger.debug("Palette extraction failed for release %s", release_id, exc_info=True)
            self.store.delete_cover_palette(release_id)
        return override

    async def apply_cover(
        self,
        release_id: int,
        *,
        source: str,
        source_url: str,
    ) -> dict[str, Any]:
        safe_url = validate_image_url(source_url, check_dns=self._check_dns)
        upgraded = upgrade_cdn_image_url(safe_url)
        winning_url = safe_url

        data: bytes | None = None

        if upgraded:
            try:
                data, _ext, _content_type, _width, _height = await self._download_and_inspect(
                    upgraded
                )
                winning_url = upgraded
            except (CoverError, CoverFetchError) as exc:
                logger.info("HD URL upgrade failed (%s), falling back to original URL", exc)

        if data is None:
            data, _ext, _content_type, _width, _height = await self._download_and_inspect(safe_url)

        return self._save_cover_bytes(
            release_id,
            data,
            source=source,
            source_url=winning_url,
        )

    def apply_cover_upload(
        self,
        release_id: int,
        *,
        image_data_url: str,
        filename: str | None = None,
    ) -> dict[str, Any]:
        cleaned = (image_data_url or "").strip()
        match = _DATA_URL_IMAGE_RE.match(cleaned)
        if not match:
            raise CoverError("Expected a base64-encoded image data URL")
        payload = match.group(1).strip()
        try:
            raw_bytes = base64.b64decode(payload, validate=True)
        except (binascii.Error, ValueError) as exc:
            raise CoverError("Invalid base64 image payload") from exc

        raw_name = Path((filename or "").replace("\\", "/")).name if filename else ""
        safe_name = _UNSAFE_FILENAME_RE.sub("_", raw_name).strip("._")[:120].strip("._")
        if not safe_name:
            safe_name = "local"
        return self._save_cover_bytes(
            release_id,
            raw_bytes,
            source="custom_upload",
            source_url=f"upload://{safe_name}",
        )

    def reset_cover(self, release_id: int) -> bool:
        deleted = self.store.delete_cover_override(release_id)
        self._remove_cached_files(release_id)
        self.store.delete_cover_palette(release_id)
        return deleted is not None

    async def get_or_extract_palette(self, release: dict[str, Any]) -> dict[str, Any] | None:
        release_id = int(release["release_id"])
        override = self.store.get_cover_override(release_id)
        discogs_cover = release.get("cover_image") or release.get("thumb") or None
        cover_url, _src = effective_cover_url(release_id, discogs_cover, override)
        if not cover_url:
            return None

        cached = self.store.get_cover_palette(release_id)
        if cached and cached["source_key"] == cover_url:
            return {
                "primary": cached["primary"],
                "secondary": cached["secondary"],
                "accent": cached["accent"],
                "is_monochrome": cached["is_monochrome"],
            }

        cached_path = self.get_cached_image_path(release_id)
        data: bytes | None = None
        if cached_path is not None:
            path, _ct = cached_path
            try:
                data = path.read_bytes()
            except OSError:
                data = None
        else:
            try:
                data, _ext, _ct, _w, _h = await self._download_and_inspect(cover_url)
            except (CoverError, CoverFetchError) as exc:
                logger.info("Palette image fetch failed for release %s: %s", release_id, exc)
                return None

        if not data:
            return None

        palette = extract_cover_palette(data)
        if palette is None:
            return None

        self.store.upsert_cover_palette(release_id, source_key=cover_url, **palette)
        return palette

    def _get_or_create_thumbnail(
        self,
        orig_path: Path,
        orig_content_type: str,
        width: int,
        *,
        prefer_webp: bool = False,
    ) -> tuple[Path, str]:
        thumb = ensure_cover_thumbnail(
            orig_path,
            self.covers_dir / "thumbs",
            width,
            prefer_webp=prefer_webp,
        )
        if thumb is not None:
            return thumb
        return orig_path, orig_content_type

    def get_cached_image_path(
        self,
        release_id: int,
        width: int | None = None,
        *,
        prefer_webp: bool = False,
    ) -> tuple[Path, str] | None:
        if width is not None and width not in ALLOWED_THUMB_WIDTHS:
            raise ValueError("Unsupported width; allowed: 160, 512, 1200")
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
        if width is None:
            return path, content_type
        return self._get_or_create_thumbnail(
            path,
            content_type,
            width,
            prefer_webp=prefer_webp,
        )
