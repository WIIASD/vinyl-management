"""Finds record labels, disc faces, tape shells and back covers among a release's Discogs photos.

Discogs galleries often hold close-ups of each side's label, the printed face of a CD or a scan of
the tape shell next to the sleeve scans. A ring test on a small thumbnail picks out the round
photos; the full-size photo is then cropped square to the disc (or the label at its centre) and
cached on disk, so the detail stage and the static showcase can draw the real artwork. The first
other sleeve-shaped photo that shows a retail barcode is remembered as the back cover.
"""

from __future__ import annotations

import asyncio
import hashlib
import io
import logging
import math
import re
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import httpx
from PIL import Image, ImageFilter

from app.db import VinylStore
from app.models import discogs_image_url
from app.services.barcode import find_barcode
from app.services.discogs_client import DiscogsClient, DiscogsError
from app.services.media import is_vinyl_format, release_other_medium

logger = logging.getLogger(__name__)

MEDIA_ART_KEYS = ("labels", "discs", "shells")
# Names carry the last characters of the gallery's source key, so a rescan never overwrites
# the files the cache still points to.
MEDIA_ART_FILENAME_RE = re.compile(r"^rel_(\d+)_(?:face|label|shell)_\d+_[0-9a-f]{8}\.jpg$")
# Bump when detection changes; releases scanned by an older detector are scanned again.
DETECTOR_VERSION = "4"
REFRESH_AFTER = timedelta(days=30)
MAX_PHOTOS = 24
MAX_PHOTO_BYTES = 10 * 1024 * 1024
SAVED_MAX_PX = 640
OPTICAL_MEDIA = frozenset({"CD", "SACD", "DVD", "Blu-ray", "MiniDisc"})
# A cassette shell is 100 x 64 mm; J-cards, inserts and case photos are other shapes.
SHELL_ASPECT = (1.45, 1.75)
ROUND_PHOTO_ASPECT = (0.8, 1.25)
# Sleeves, tray cards and J-cards; spines, obi strips and unfolded inserts are longer.
BACK_COVER_ASPECT = (0.6, 1.8)
MAX_BACK_COVER_CHECKS = 6

_DETECT_PX = 128
_ANGLES = 64
_COS = [math.cos(2 * math.pi * k / _ANGLES) for k in range(_ANGLES)]
_SIN = [math.sin(2 * math.pi * k / _ANGLES) for k in range(_ANGLES)]
_EDGE_DIST2 = 48 * 48
# Busy pages never draw a near-complete circle, so a disc this clear needs no other checks.
_CLEAR_EDGE = 0.9


class MediaArtFetchError(Exception):
    """A Discogs photo couldn't be downloaded for a reason worth retrying later."""


def media_art_enabled(store: VinylStore) -> bool:
    """Whether the owner wants label, disc and shell photos from Discogs drawn (Settings)."""
    return bool(store.get_settings().get("media_art_enabled", True))


@dataclass(frozen=True)
class FoundDisc:
    """A disc in a photo (or None for a label-only fallback) and its label, as (cx/w, cy/h, r/w)."""

    face: tuple[float, float, float] | None
    label: tuple[float, float, float] | None


def _detection_image(data: bytes) -> Image.Image:
    with Image.open(io.BytesIO(data)) as raw:
        im = raw.convert("RGB")
    im.thumbnail((_DETECT_PX, _DETECT_PX), Image.Resampling.BILINEAR)
    return im.filter(ImageFilter.BoxBlur(1))


def _ring_coverage(px: Any, size: tuple[int, int], cx: float, cy: float, r: int) -> float:
    """Share of directions with a sharp colour change crossing radius r around (cx, cy)."""
    w, h = size
    hits = valid = 0
    for c, s in zip(_COS, _SIN, strict=True):
        xi, yi = cx + (r - 2) * c, cy + (r - 2) * s
        xo, yo = cx + (r + 2) * c, cy + (r + 2) * s
        if not (0 <= xi < w and 0 <= yi < h and 0 <= xo < w and 0 <= yo < h):
            continue
        valid += 1
        a = px[int(xi), int(yi)]
        b = px[int(xo), int(yo)]
        if (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2 > _EDGE_DIST2:
            hits += 1
    return hits / _ANGLES if valid >= _ANGLES * 0.9 else 0.0


def _best_ring(
    im: Image.Image,
    center: tuple[float, float],
    radii: tuple[float, float],
    span: int,
    step: int,
) -> tuple[float, int, float, float]:
    px = im.load()
    best: tuple[float, int, float, float] = (0.0, 0, 0.0, 0.0)
    for dy in range(-span, span + 1, step):
        for dx in range(-span, span + 1, step):
            cx, cy = center[0] + dx, center[1] + dy
            for r in range(max(2, int(radii[0])), int(radii[1]) + 1):
                cov = _ring_coverage(px, im.size, cx, cy, r)
                if (cov, r) > best[:2]:
                    best = (cov, r, cx, cy)
    return best


def _quadrant_hits(
    px: Any, size: tuple[int, int], cx: float, cy: float, r: int
) -> list[int]:
    """Counts ring-edge hits in each of the four 90-degree quadrants around (cx, cy)."""
    w, h = size
    counts = [0, 0, 0, 0]
    for k, (c, s) in enumerate(zip(_COS, _SIN, strict=True)):
        xi, yi = cx + (r - 2) * c, cy + (r - 2) * s
        xo, yo = cx + (r + 2) * c, cy + (r + 2) * s
        if not (0 <= xi < w and 0 <= yi < h and 0 <= xo < w and 0 <= yo < h):
            continue
        a = px[int(xi), int(yi)]
        b = px[int(xo), int(yo)]
        if (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2 > _EDGE_DIST2:
            counts[k // (_ANGLES // 4)] += 1
    return counts


def _ring_edge_density(
    px: Any, size: tuple[int, int], cx: float, cy: float, radii: tuple[float, ...]
) -> float:
    """Share of radial samples across the given radii that cross a sharp colour edge."""
    w, h = size
    hits = total = 0
    for rr in radii:
        for c, s in zip(_COS, _SIN, strict=True):
            xi, yi = cx + (rr - 1.5) * c, cy + (rr - 1.5) * s
            xo, yo = cx + (rr + 1.5) * c, cy + (rr + 1.5) * s
            if not (0 <= xi < w and 0 <= yi < h and 0 <= xo < w and 0 <= yo < h):
                continue
            total += 1
            a = px[int(xi), int(yi)]
            b = px[int(xo), int(yo)]
            if (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2 > _EDGE_DIST2:
                hits += 1
    return hits / total if total else 1.0


def _ring_std(px: Any, size: tuple[int, int], cx: float, cy: float, r: float) -> float:
    """RGB spread of pixels around radius r, or -1.0 when too much of the ring lies off-frame."""
    w, h = size
    samples = []
    for c, s in zip(_COS, _SIN, strict=True):
        x, y = cx + r * c, cy + r * s
        if 0 <= x < w and 0 <= y < h:
            samples.append(px[int(x), int(y)])
    if len(samples) < 10:
        return -1.0
    means = [sum(p[i] for p in samples) / len(samples) for i in range(3)]
    variance = sum(sum((p[i] - means[i]) ** 2 for i in range(3)) for p in samples) / len(samples)
    return math.sqrt(variance)


def _corner_edge_density(px: Any, size: tuple[int, int]) -> float:
    """Share of pixels in the four 8x8 corner patches with a sharp step to a neighbour."""
    w, h = size
    if w < 14 or h < 14:
        return 1.0
    hits = total = 0
    for bx, by in ((2, 2), (w - 11, 2), (2, h - 11), (w - 11, h - 11)):
        for y in range(by, by + 8):
            for x in range(bx, bx + 8):
                total += 1
                a, b, d = px[x, y], px[x + 2, y], px[x, y + 2]
                if (
                    (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2 > _EDGE_DIST2
                    or (a[0] - d[0]) ** 2 + (a[1] - d[1]) ** 2 + (a[2] - d[2]) ** 2 > _EDGE_DIST2
                ):
                    hits += 1
    return hits / total if total else 1.0


def _plain_background_disc(im: Image.Image) -> tuple[int, float, float] | None:
    """A centred disc on a flat background whose edge is too faint for the ring test."""
    w, h = im.size
    m = min(w, h)
    px = im.load()
    corners = [px[x, y] for x, y in ((1, 1), (w - 2, 1), (1, h - 2), (w - 2, h - 2))]
    bg = tuple(sorted(c[i] for c in corners)[1] for i in range(3))
    if any(max(abs(c[i] - bg[i]) for i in range(3)) > 30 for c in corners):
        return None
    cx, cy = w / 2, h / 2
    radii: list[float] = []
    for c, s in zip(_COS, _SIN, strict=True):
        r = m * 0.5
        while r > m * 0.25:
            x, y = cx + r * c, cy + r * s
            if 0 <= x < w and 0 <= y < h:
                p = px[int(x), int(y)]
                if max(abs(p[i] - bg[i]) for i in range(3)) > 14:
                    break
            r -= 0.5
        else:
            return None
        radii.append(r)
    core = sorted(radii)[6:-6]
    mean = sum(core) / len(core)
    if mean < m * 0.37 or (core[-1] - core[0]) / mean > 0.08:
        return None
    return round(mean), cx, cy


def _distinct_edge(im: Image.Image, cx: float, cy: float, r: int) -> bool:
    """True when the ring stands out: a thin inner border passes, busy pages don't."""
    px = im.load()
    inside = sorted(_ring_coverage(px, im.size, cx, cy, int(r * k)) for k in (0.9, 0.87, 0.84))
    return inside[1] < 0.3


def _calm_disc_exterior(im: Image.Image, cx: float, cy: float, r: int) -> bool:
    """True for a camera-lit disc on a calm surface even when artwork reaches near the rim."""
    px = im.load()
    if min(_quadrant_hits(px, im.size, cx, cy, r)) < 8:
        return False
    ext_ed = _ring_edge_density(px, im.size, cx, cy, (r + 3, r + 5, r + 7))
    return ext_ed < 0.20 and _corner_edge_density(px, im.size) < 0.08


def _find_closeup_ring(im: Image.Image) -> tuple[int, float, float] | None:
    """A tight centred label framed inside coloured vinyl or a plain border (r = 0.35..0.44 * m)."""
    w, h = im.size
    m = min(w, h)
    cov, r, cx, cy = _best_ring(im, (w / 2, h / 2), (m * 0.35, m * 0.44), max(2, int(m * 0.06)), 2)
    if cov < 0.88:
        return None
    px = im.load()
    if min(_quadrant_hits(px, im.size, cx, cy, r)) < 12:
        return None
    inside = max(_ring_coverage(px, im.size, cx, cy, int(r * k)) for k in (0.87, 0.84, 0.8))
    if inside >= 0.25:
        return None
    ext_ed = _ring_edge_density(px, im.size, cx, cy, (r + 3, r + 5, r + 7))
    ext_std = _ring_std(px, im.size, cx, cy, r * 1.07)
    if ext_ed >= 0.10 or (ext_std >= 0 and ext_std >= 45.0):
        return None
    return r, cx, cy


def _plain_grooves(im: Image.Image, cx: float, cy: float, r: int, label_r: int) -> bool:
    """True when the band between label and rim is bare vinyl rather than printed label paper."""
    px = im.load()
    radii = tuple(r * k for k in (0.5, 0.58, 0.66, 0.74, 0.82, 0.9) if r * k > label_r * 1.15)
    return bool(radii) and _ring_edge_density(px, im.size, cx, cy, radii) < 0.05


def _filled_label_edge(
    im: Image.Image,
    cx: float,
    cy: float,
    r: int,
    lcx: float,
    lcy: float,
    lr: int,
    *,
    max_groove_density: float,
) -> bool:
    """True when an inner ring separates a distinct filled paper label from calmer vinyl grooves."""
    px = im.load()
    w, h = im.size
    step_hits = valid = 0
    in_cols: list[tuple[int, int, int]] = []
    out_cols: list[tuple[int, int, int]] = []
    for c, s in zip(_COS, _SIN, strict=True):
        xi, yi = lcx + max(1, lr - 4) * c, lcy + max(1, lr - 4) * s
        xo, yo = lcx + (lr + 4) * c, lcy + (lr + 4) * s
        if 0 <= xi < w and 0 <= yi < h and 0 <= xo < w and 0 <= yo < h:
            valid += 1
            a, b = px[int(xi), int(yi)], px[int(xo), int(yo)]
            if (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2 > _EDGE_DIST2:
                step_hits += 1
        x1, y1 = lcx + lr * 0.72 * c, lcy + lr * 0.72 * s
        x2, y2 = lcx + lr * 1.25 * c, lcy + lr * 1.25 * s
        if 0 <= x1 < w and 0 <= y1 < h:
            in_cols.append(px[int(x1), int(y1)])
        if 0 <= x2 < w and 0 <= y2 < h:
            out_cols.append(px[int(x2), int(y2)])
    if valid < _ANGLES * 0.9 or step_hits / valid < 0.60 or not in_cols or not out_cols:
        return False
    med_in = tuple(sorted(v[i] for v in in_cols)[len(in_cols) // 2] for i in range(3))
    med_out = tuple(sorted(v[i] for v in out_cols)[len(out_cols) // 2] for i in range(3))
    io_dist2 = sum((med_in[i] - med_out[i]) ** 2 for i in range(3))
    if io_dist2 < 60 * 60:
        return False
    radii = tuple(r * k for k in (0.5, 0.58, 0.66, 0.74, 0.82, 0.9) if r * k > lr * 1.15)
    return bool(radii) and _ring_edge_density(px, im.size, cx, cy, radii) < max_groove_density


def _find_inner_label(
    im: Image.Image, cx: float, cy: float, r: int
) -> tuple[float, float, float] | None:
    """Finds a centred vinyl label inside a whole-disc photo (12-inch first, then 7-inch)."""
    w, h = im.size
    m = min(w, h)
    span = max(2, int(m * 0.02))
    # Search 12"/10" label proportions before 7" so splatter/artwork rings can't mask the label.
    lcov, lr, lcx, lcy = _best_ring(im, (cx, cy), (r * 0.28, r * 0.42), span, 1)
    if (
        lcov >= 0.85
        or (lcov >= 0.6 and _plain_grooves(im, cx, cy, r, lr))
        or (
            lcov >= 0.70
            and lr >= r * 0.30
            and _filled_label_edge(im, cx, cy, r, lcx, lcy, lr, max_groove_density=0.22)
        )
    ):
        return (lcx / w, lcy / h, lr / w)
    lcov7, lr7, lcx7, lcy7 = _best_ring(im, (cx, cy), (r * 0.42, r * 0.56), span, 1)
    if (lcov7 >= 0.6 and _plain_grooves(im, cx, cy, r, lr7)) or (
        lcov7 >= 0.85
        and _filled_label_edge(im, cx, cy, r, lcx7, lcy7, lr7, max_groove_density=0.12)
    ):
        return (lcx7 / w, lcy7 / h, lr7 / w)
    return None


def _find_centered_label_fallback(im: Image.Image) -> tuple[float, float, float] | None:
    """Direct centred label search for low-contrast whole LPs whose outer rim vanishes."""
    w, h = im.size
    m = min(w, h)
    cov, lr, lcx, lcy = _best_ring(
        im, (w / 2, h / 2), (m * 0.14, m * 0.20), max(2, int(m * 0.05)), 1
    )
    if cov < 0.88:
        return None
    px = im.load()
    if min(_quadrant_hits(px, im.size, lcx, lcy, lr)) < 13:
        return None
    band = tuple(lr * k for k in (1.35, 1.6, 1.85, 2.1))
    if _ring_edge_density(px, im.size, lcx, lcy, band) >= 0.12:
        return None
    return (lcx / w, lcy / h, lr / w)


def find_disc(data: bytes) -> FoundDisc | None:
    """The disc filling a photo (a label close-up, a whole record or a CD face), if any."""
    im = _detection_image(data)
    w, h = im.size
    m = min(w, h)
    if not ROUND_PHOTO_ASPECT[0] <= w / h <= ROUND_PHOTO_ASPECT[1]:
        return None
    cov, r, cx, cy = _best_ring(im, (w / 2, h / 2), (m * 0.44, m * 0.5), max(2, int(m * 0.08)), 2)
    # Picture discs printed right up to the rim look busy just inside it, like a page would.
    outer_ok = cov >= _CLEAR_EDGE or (
        cov >= 0.6 and _distinct_edge(im, cx, cy, r)
    ) or (
        cov >= 0.65 and _calm_disc_exterior(im, cx, cy, r)
    )
    if not outer_ok:
        closeup = _find_closeup_ring(im)
        if closeup is not None:
            cr, ccx, ccy = closeup
            return FoundDisc(face=(ccx / w, ccy / h, cr / w), label=None)
        plain = _plain_background_disc(im)
        if plain is None:
            fallback_label = _find_centered_label_fallback(im)
            if fallback_label is None:
                return None
            return FoundDisc(face=None, label=fallback_label)
        r, cx, cy = plain
    label = _find_inner_label(im, cx, cy, r)
    return FoundDisc(face=(cx / w, cy / h, r / w), label=label)


def encode_media_image(data: bytes, circle: tuple[float, float, float] | None = None) -> bytes:
    """JPEG of the photo, cropped square around the circle when one is given."""
    with Image.open(io.BytesIO(data)) as raw:
        im = raw.convert("RGB")
    if circle is not None:
        w, h = im.size
        cx, cy, r = circle[0] * w, circle[1] * h, circle[2] * w
        im = im.crop((round(cx - r), round(cy - r), round(cx + r), round(cy + r)))
    im.thumbnail((SAVED_MAX_PX, SAVED_MAX_PX), Image.Resampling.LANCZOS)
    out = io.BytesIO()
    im.save(out, "JPEG", quality=88, optimize=True)
    return out.getvalue()


def release_media_kind(formats: list[dict[str, Any]] | None) -> str | None:
    """Which kind of media photos to look for: "vinyl", "optical" or "cassette"."""
    valid = [fmt for fmt in formats or [] if isinstance(fmt, dict)]
    if any(is_vinyl_format(fmt) for fmt in valid):
        return "vinyl"
    medium = release_other_medium(valid)
    if medium is None:
        return None
    if medium[0] == "Cassette":
        return "cassette"
    return "optical" if medium[0] in OPTICAL_MEDIA else None


@dataclass(frozen=True)
class _Photo:
    url: str
    thumbnail: str
    aspect: float | None


def _release_photos(details: dict[str, Any]) -> list[_Photo]:
    photos: list[_Photo] = []
    for image in details.get("images") or []:
        if not isinstance(image, dict) or image.get("type") == "primary":
            continue
        url = discogs_image_url(image.get("uri"))
        if not url:
            continue
        w, h = image.get("width"), image.get("height")
        aspect = w / h if isinstance(w, int) and isinstance(h, int) and w > 0 and h > 0 else None
        photos.append(_Photo(url, discogs_image_url(image.get("uri150")) or url, aspect))
        if len(photos) >= MAX_PHOTOS:
            break
    return photos


def _source_key(kind: str, photos: list[_Photo]) -> str:
    raw = "\n".join([kind, *(p.url for p in photos)])
    return f"{DETECTOR_VERSION}:{hashlib.sha256(raw.encode('utf-8')).hexdigest()}"


def _from_older_detector(source_key: str) -> bool:
    # Empty keys mark releases with nothing to scan; they're not tied to a detector version.
    return bool(source_key) and not source_key.startswith(f"{DETECTOR_VERSION}:")


def empty_media_art() -> dict[str, list[str]]:
    return {key: [] for key in MEDIA_ART_KEYS}


def _is_stale(updated_at: str | None) -> bool:
    try:
        stamp = datetime.fromisoformat(str(updated_at).replace("Z", "+00:00"))
    except ValueError:
        return True
    if stamp.tzinfo is None:
        stamp = stamp.replace(tzinfo=timezone.utc)
    return datetime.now(timezone.utc) - stamp > REFRESH_AFTER


class MediaArtService:
    """Caches each release's label, disc and shell photos, filling the cache in the background."""

    def __init__(
        self,
        store: VinylStore,
        discogs_client: DiscogsClient,
        *,
        media_dir: Path,
        user_agent: str = "VinylManagement/1.0",
        on_art_changed: Callable[[], None] | None = None,
        http_client: httpx.AsyncClient | None = None,
        release_pause_seconds: float = 2.0,
        photo_pause_seconds: float = 0.25,
        sleep_fn: Callable[[float], Awaitable[None]] = asyncio.sleep,
    ) -> None:
        self.store = store
        self.discogs_client = discogs_client
        self.media_dir = media_dir
        self._user_agent = user_agent
        self._on_art_changed = on_art_changed
        self._http_client = http_client
        self._release_pause = release_pause_seconds
        self._photo_pause = photo_pause_seconds
        self._sleep = sleep_fn
        self._lock = asyncio.Lock()
        self._task: asyncio.Task[None] | None = None
        self._rerun = False

    def file_path(self, release_id: int, filename: str) -> Path | None:
        match = MEDIA_ART_FILENAME_RE.match(filename)
        if not match or int(match.group(1)) != release_id:
            return None
        path = self.media_dir / filename
        return path if path.is_file() else None

    def _remove_files(self, release_id: int, keep: frozenset[str] = frozenset()) -> None:
        if not self.media_dir.is_dir():
            return
        for existing in self.media_dir.glob(f"rel_{release_id}_*.jpg"):
            if existing.name in keep:
                continue
            try:
                existing.unlink()
            except OSError:
                pass

    def _save(self, release_id: int, part: str, n: int, data: bytes, tag: str) -> str:
        self.media_dir.mkdir(parents=True, exist_ok=True)
        name = f"rel_{release_id}_{part}_{n}_{tag}.jpg"
        tmp = self.media_dir / f".{name}.tmp"
        tmp.write_bytes(data)
        tmp.replace(self.media_dir / name)
        return name

    async def _fetch(self, client: httpx.AsyncClient, url: str) -> bytes | None:
        try:
            resp = await client.get(url)
            resp.raise_for_status()
        except httpx.HTTPStatusError as exc:
            status = exc.response.status_code
            if status == 429 or status >= 500:
                raise MediaArtFetchError(f"{url}: HTTP {status}") from exc
            logger.info("Media art photo fetch failed for %s: %s", url, exc)
            return None
        except httpx.TransportError as exc:
            raise MediaArtFetchError(f"{url}: {exc!r}") from exc
        except httpx.HTTPError as exc:
            logger.info("Media art photo fetch failed for %s: %s", url, exc)
            return None
        finally:
            await self._sleep(self._photo_pause)
        data = resp.content
        return data if 0 < len(data) <= MAX_PHOTO_BYTES else None

    async def _detect(
        self, release_id: int, kind: str, photos: list[_Photo], tag: str
    ) -> tuple[dict[str, list[str]], str | None]:
        """The release's media art and the URL of its back-cover photo, if one is found."""
        found: dict[str, list[str]] = {
            "close_ups": [],
            "record_labels": [],
            "discs": [],
            "shells": [],
        }
        client = self._http_client or httpx.AsyncClient(
            timeout=15.0, headers={"User-Agent": self._user_agent}
        )
        try:
            sleeves: list[_Photo] = []
            for n, photo in enumerate(photos):
                try:
                    if not await self._detect_photo(release_id, kind, n, photo, tag, client, found):
                        sleeves.append(photo)
                except (OSError, ValueError, Image.DecompressionBombError) as exc:
                    logger.info("Skipping unreadable Discogs photo %s: %s", photo.url, exc)
            back_cover = await self._find_back_cover(client, sleeves)
        finally:
            if self._http_client is None:
                await client.aclose()
        if kind != "vinyl":
            return {"labels": [], "discs": found["discs"], "shells": found["shells"]}, back_cover
        # Vinyl sides come in pairs; a lone round photo is as likely a hype sticker as a label.
        # Close-ups beat whole-record label crops when they cover at least as many sides.
        if len(found["close_ups"]) >= 2 and len(found["close_ups"]) >= len(found["record_labels"]):
            labels = found["close_ups"]
        elif len(found["record_labels"]) >= 2:
            labels = found["record_labels"]
        else:
            labels = []
        discs = found["discs"] if len(found["discs"]) >= 2 else []
        return {"labels": labels, "discs": discs, "shells": []}, back_cover

    async def _find_back_cover(self, client: httpx.AsyncClient, photos: list[_Photo]) -> str | None:
        """The first sleeve-shaped photo showing a barcode, which is nearly always the back."""
        lo, hi = BACK_COVER_ASPECT
        sleeves = [p for p in photos if p.aspect is None or lo <= p.aspect <= hi]
        for photo in sleeves[:MAX_BACK_COVER_CHECKS]:
            data = await self._fetch(client, photo.url)
            if not data:
                continue
            try:
                if await asyncio.to_thread(find_barcode, data):
                    return photo.url
            except (OSError, ValueError, Image.DecompressionBombError) as exc:
                logger.info("Skipping unreadable Discogs photo %s: %s", photo.url, exc)
        return None

    async def _detect_photo(
        self,
        release_id: int,
        kind: str,
        n: int,
        photo: _Photo,
        tag: str,
        client: httpx.AsyncClient,
        found: dict[str, list[str]],
    ) -> bool:
        """Saves the photo's disc or shell art; True when it was one."""
        if kind == "cassette":
            lo, hi = SHELL_ASPECT
            if photo.aspect is None or not lo <= photo.aspect <= hi:
                return False
            data = await self._fetch(client, photo.url)
            if not data:
                return False
            encoded = await asyncio.to_thread(encode_media_image, data)
            found["shells"].append(self._save(release_id, "shell", n, encoded, tag))
            return True
        lo, hi = ROUND_PHOTO_ASPECT
        if photo.aspect is not None and not lo <= photo.aspect <= hi:
            return False
        thumb = await self._fetch(client, photo.thumbnail)
        disc = await asyncio.to_thread(find_disc, thumb) if thumb else None
        data = await self._fetch(client, photo.url) if disc else None
        if disc is None or data is None:
            return False
        if disc.face is None:
            if kind != "vinyl" or disc.label is None:
                return False
            label = await asyncio.to_thread(encode_media_image, data, disc.label)
            found["record_labels"].append(self._save(release_id, "label", n, label, tag))
            return True
        face = await asyncio.to_thread(encode_media_image, data, disc.face)
        face_name = self._save(release_id, "face", n, face, tag)
        found["discs"].append(face_name)
        if kind != "vinyl":
            return True
        if disc.label is None:
            found["close_ups"].append(face_name)
        else:
            label = await asyncio.to_thread(encode_media_image, data, disc.label)
            found["record_labels"].append(self._save(release_id, "label", n, label, tag))
        return True

    async def refresh(self, release: dict[str, Any]) -> bool:
        """Re-reads one release's Discogs photos; True when its cached art changed.

        The previous art and its files stay in place until the new scan has been saved, and a
        scan cut short by a transient download error raises MediaArtFetchError without
        touching the cache, so the next run retries it.
        """
        release_id = int(release["release_id"])
        kind = release_media_kind(release.get("formats"))
        if kind is None:
            return False
        async with self._lock:
            details = await self.discogs_client.get_release(release_id)
            photos = _release_photos(details)
            source_key = _source_key(kind, photos)
            row = self.store.get_media_art(release_id)
            previous = row["art"] if row else empty_media_art()
            previous_back = row["back_cover"] if row else None
            previous_names = frozenset(n for names in previous.values() for n in names)
            if row and row["source_key"] == source_key:
                if all(self.file_path(release_id, name) for name in previous_names):
                    self.store.upsert_media_art(
                        release_id, source_key=source_key, art=previous, back_cover=previous_back
                    )
                    return False
            try:
                art, back_cover = await self._detect(release_id, kind, photos, source_key[-8:])
            except BaseException:
                self._remove_files(release_id, keep=previous_names)
                raise
            self.store.upsert_media_art(
                release_id, source_key=source_key, art=art, back_cover=back_cover
            )
            self._remove_files(release_id, keep=frozenset(n for v in art.values() for n in v))
            return art != previous or any(art.values()) or back_cover != previous_back

    def _notify(self) -> None:
        if self._on_art_changed is not None:
            self._on_art_changed()

    async def backfill(self) -> int:
        """Detects art for releases with no or stale cache entries; returns how many changed."""
        changed = 0
        while True:
            self._rerun = False
            if not media_art_enabled(self.store):
                return changed
            releases = self.store.list_releases()
            current = {int(rel["release_id"]) for rel in releases}
            cached = self.store.list_media_art()
            for release_id in set(cached) - current:
                self.store.delete_media_art(release_id)
                self._remove_files(release_id)
            seen: set[int] = set()
            pending = 0
            for rel in releases:
                release_id = int(rel["release_id"])
                if release_id in seen or release_media_kind(rel.get("formats")) is None:
                    continue
                seen.add(release_id)
                row = cached.get(release_id)
                if (
                    row
                    and not _is_stale(row["updated_at"])
                    and not _from_older_detector(row["source_key"])
                ):
                    continue
                if not media_art_enabled(self.store):
                    break
                try:
                    if await self.refresh(rel):
                        changed += 1
                        pending += 1
                except MediaArtFetchError as exc:
                    logger.warning("Media art backfill paused: %s", exc)
                    self._rerun = False
                    break
                except DiscogsError as exc:
                    if exc.status_code != 404:
                        logger.warning("Media art backfill paused: %s", exc)
                        self._rerun = False
                        break
                    self.store.upsert_media_art(release_id, source_key="", art=empty_media_art())
                if pending >= 20:
                    self._notify()
                    pending = 0
                await self._sleep(self._release_pause)
            if pending:
                self._notify()
            if not self._rerun:
                return changed

    async def _run_backfill(self) -> None:
        try:
            await self.backfill()
        except Exception:
            logger.exception("Media art backfill failed")

    @property
    def running(self) -> bool:
        return self._task is not None and not self._task.done()

    def start_backfill(self) -> bool:
        if not getattr(self.discogs_client, "is_configured", False):
            return False
        if not media_art_enabled(self.store):
            return False
        if self.running:
            self._rerun = True
            return False
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            return False
        self._task = loop.create_task(self._run_backfill())
        return True

    async def stop(self) -> None:
        if self.running and self._task is not None:
            self._task.cancel()
            try:
                await self._task
            except asyncio.CancelledError:
                pass
        self._task = None


def media_art_files(
    release_id: int, row: dict[str, Any] | None, *, media_dir: Path
) -> dict[str, list[str]] | None:
    """One release's cached art files that exist on disk, or None when there are none.

    A release the owner switched back to drawn art has none.
    """
    if not row or row.get("hidden"):
        return None
    art = row.get("art") or {}
    out: dict[str, list[str]] = {}
    for key in MEDIA_ART_KEYS:
        out[key] = [
            name
            for name in art.get(key) or []
            if isinstance(name, str)
            and (match := MEDIA_ART_FILENAME_RE.match(name))
            and int(match.group(1)) == release_id
            and (media_dir / name).is_file()
        ]
    return out if any(out.values()) else None


def media_art_urls(
    release_id: int, row: dict[str, Any] | None, prefix: str, *, media_dir: Path
) -> dict[str, list[str]] | None:
    """Versioned URLs for one release's cached art files, or None when there are none."""
    files = media_art_files(release_id, row, media_dir=media_dir)
    if files is None or row is None:
        return None
    version = re.sub(r"[^0-9A-Za-z]", "", str(row.get("updated_at") or "")) or "1"
    return {key: [f"{prefix}{name}?v={version}" for name in names] for key, names in files.items()}


def release_media_art_state(
    store: VinylStore, release_id: int, *, media_dir: Path
) -> tuple[dict[str, list[str]] | None, bool]:
    """The detail page's art URLs, and whether the owner switched this release to drawn art."""
    row = store.get_media_art(release_id) if media_art_enabled(store) else None
    prefix = f"/api/covers/{release_id}/media-art/"
    urls = media_art_urls(release_id, row, prefix, media_dir=media_dir)
    return urls, bool(row and row.get("hidden"))


def effective_back_cover(
    chosen: str | None, media_art_row: dict[str, Any] | None
) -> tuple[str | None, bool]:
    """The back-cover photo to show, and whether it was found without the owner picking it.

    The owner's pick always wins; an empty pick means they removed the back cover.
    """
    if chosen is not None:
        return discogs_image_url(chosen), False
    found = discogs_image_url(media_art_row.get("back_cover")) if media_art_row else None
    return found, found is not None
