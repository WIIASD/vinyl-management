"""Finds record labels, disc faces, tape shells and back covers among a release's Discogs photos.

Discogs galleries often hold close-ups of each side's label, the printed face of a CD or a scan of
the tape shell next to the sleeve scans. A ring test on a small thumbnail picks out the round
photos; the full-size photo is then cropped square to the disc (or the label at its centre) and
cached on disk, so the detail stage and the static showcase can draw the real artwork. The first
other sleeve-shaped photo that shows a retail barcode is remembered as the back cover.
"""

from __future__ import annotations

import asyncio
import base64
import hashlib
import io
import logging
import math
import re
import time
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
from app.services.cover_service import effective_cover_url
from app.services.discogs_client import DiscogsClient, DiscogsError
from app.services.llm_client import LLMClient, LLMError, LLMNotConfiguredError
from app.services.media import is_vinyl_format, release_other_medium
from app.services.media_art_llm import (
    available_media_art_ai_models,
    build_contact_sheets,
    build_media_art_prompt,
    crop_llm_media_image,
    describe_release_discs,
    format_media_art_model_short_label,
    resolve_media_art_ai_model,
    validate_llm_assignments,
)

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


def _gallery_hash(kind: str, photos: list[_Photo]) -> str:
    raw = "\n".join([kind, *(p.url for p in photos)])
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def _source_key(kind: str, photos: list[_Photo]) -> str:
    return f"{DETECTOR_VERSION}:{_gallery_hash(kind, photos)}"


def _llm_source_key(model_id: str, gallery_hash: str) -> str:
    return f"{DETECTOR_VERSION}:llm:{model_id}:{gallery_hash}"


def parse_source_key(source_key: str) -> tuple[str | None, str | None, str | None]:
    """Parse CV or LLM source keys losslessly into (version, llm_model, gallery_hash).

    Handles colons inside model IDs (e.g. "4:llm:qwen2.5vl:7b:<hash>").
    """
    if not source_key or ":" not in source_key:
        return (None, None, None)
    version, rest = source_key.split(":", 1)
    if not rest.startswith("llm:"):
        return (version, None, rest) if version and rest else (None, None, None)
    body = rest[len("llm:") :]
    if ":" not in body:
        return (None, None, None)
    model_id, gallery_hash = body.rsplit(":", 1)
    if not version or not model_id or not gallery_hash:
        return (None, None, None)
    return (version, model_id, gallery_hash)


def _from_older_detector(source_key: str) -> bool:
    # Empty keys mark releases with nothing to scan; they're not tied to a detector version.
    return bool(source_key) and not source_key.startswith(f"{DETECTOR_VERSION}:")


def _file_present(release_id: int, name: Any, media_dir: Path | None) -> bool:
    if not isinstance(name, str) or not name:
        return False
    match = MEDIA_ART_FILENAME_RE.match(name)
    if not match or int(match.group(1)) != release_id:
        return False
    return True if media_dir is None else (media_dir / name).is_file()


def is_media_art_incomplete(
    release: dict[str, Any],
    art: dict[str, list[str]] | None,
    *,
    media_dir: Path | None = None,
) -> bool:
    """True when a physical release is missing expected label, disc, or shell photos."""
    kind = release_media_kind(release.get("formats"))
    if kind is None:
        return False
    if not art:
        return True
    release_id = int(release["release_id"])
    discs = describe_release_discs(release.get("formats"), kind)
    if not discs:
        return False
    labels = art.get("labels") or []
    disc_files = art.get("discs") or []
    shells = art.get("shells") or []

    if kind == "vinyl":
        expected = 2 * len(discs)
        has_sparse = "" in labels or "" in disc_files
        if has_sparse:
            covered = sum(
                1
                for i in range(expected)
                if (i < len(labels) and _file_present(release_id, labels[i], media_dir))
                or (i < len(disc_files) and _file_present(release_id, disc_files[i], media_dir))
            )
            return covered < expected
        valid_labels = sum(1 for n in labels if _file_present(release_id, n, media_dir))
        valid_discs = sum(1 for n in disc_files if _file_present(release_id, n, media_dir))
        return max(valid_labels, valid_discs) < expected
    if kind == "optical":
        valid_discs = sum(1 for n in disc_files if _file_present(release_id, n, media_dir))
        return valid_discs < len(discs)
    valid_shells = sum(1 for n in shells if _file_present(release_id, n, media_dir))
    return valid_shells < len(discs)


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
        llm_client: LLMClient | None = None,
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
        self.llm_client = llm_client
        self._user_agent = user_agent
        self._on_art_changed = on_art_changed
        self._http_client = http_client
        self._release_pause = release_pause_seconds
        self._photo_pause = photo_pause_seconds
        self._sleep = sleep_fn
        self._lock = asyncio.Lock()
        self._task: asyncio.Task[None] | None = None
        self._rerun = False
        self._ai_task: asyncio.Task[None] | None = None
        self._ai_cancel = asyncio.Event()
        self._ai_current = 0
        self._ai_total = 0
        self._ai_updated = 0
        self._ai_skipped = 0
        self._ai_current_title: str | None = None
        self._ai_model_used: str | None = None
        self._ai_last_error: str | None = None
        self._ai_message = ""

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

    @property
    def llm_configured(self) -> bool:
        return bool(self.llm_client is not None and self.llm_client.is_configured)

    def _server_default_model(self) -> str | None:
        return self.llm_client.default_model if self.llm_client is not None else None

    def _saved_ai_model(self) -> str | None:
        raw = self.store.get_settings().get("media_art_ai_model")
        return str(raw).strip() if raw else None

    def _resolve_model(self, requested: str | None) -> str:
        return resolve_media_art_ai_model(
            requested,
            saved_model=self._saved_ai_model(),
            server_default_model=self._server_default_model(),
        )

    async def _detect_with_llm(
        self,
        release: dict[str, Any],
        kind: str,
        photos: list[_Photo],
        *,
        gallery_hash: str,
        model: str,
        previous_back: str | None,
    ) -> tuple[dict[str, list[str]], str | None, int, bool]:
        if self.llm_client is None or not self.llm_client.is_configured:
            raise LLMNotConfiguredError(
                "LLM API key is not configured. Set LLM_ENV_FILE or LLM_API_KEY."
            )
        release_id = int(release["release_id"])
        gallery_urls = {p.url for p in photos}
        preserved_back = previous_back if previous_back in gallery_urls else None
        discs = describe_release_discs(release.get("formats"), kind)
        if not photos or not discs:
            return empty_media_art(), preserved_back, 0, False

        client = self._http_client or httpx.AsyncClient(
            timeout=15.0, headers={"User-Agent": self._user_agent}
        )
        try:
            photos_valid: list[_Photo] = []
            thumbs_valid: list[bytes] = []
            for photo in photos[:MAX_PHOTOS]:
                thumb = await self._fetch(client, photo.thumbnail)
                if not thumb:
                    continue
                try:
                    def _verify(raw: bytes) -> None:
                        with Image.open(io.BytesIO(raw)) as im:
                            im.load()

                    await asyncio.to_thread(_verify, thumb)
                except (OSError, ValueError, Image.DecompressionBombError) as exc:
                    logger.info(
                        "Skipping unreadable Discogs thumbnail %s: %s", photo.thumbnail, exc
                    )
                    continue
                photos_valid.append(photo)
                thumbs_valid.append(thumb)

            if not photos_valid:
                return empty_media_art(), preserved_back, 0, False

            sheets_jpeg, tiles_meta = await asyncio.to_thread(
                build_contact_sheets, photos_valid, thumbs_valid
            )
            prompt = build_media_art_prompt(
                title=str(release.get("title") or f"Release {release_id}"),
                artists=[str(a) for a in (release.get("artists") or []) if a],
                discs=discs,
                tiles_meta=tiles_meta,
                num_sheets=len(sheets_jpeg),
            )
            content: list[dict[str, Any]] = [{"type": "text", "text": prompt}]
            for sheet_bytes in sheets_jpeg:
                b64 = base64.b64encode(sheet_bytes).decode("ascii")
                content.append(
                    {
                        "type": "image_url",
                        "image_url": {"url": f"data:image/jpeg;base64,{b64}"},
                    }
                )
            parsed, _usage = await self.llm_client.chat_json(
                [{"role": "user", "content": content}],
                model=model,
                max_tokens=2048,
                temperature=0.0,
            )
            validated = validate_llm_assignments(
                parsed,
                kind=kind,
                discs=discs,
                tiles_meta=tiles_meta,
            )
            tag = hashlib.sha256(
                f"{gallery_hash}:{model}:{time.time_ns()}".encode("utf-8")
            ).hexdigest()[:8]
            disc_by_num = {int(d["disc"]): d for d in discs}
            full_cache: dict[int, bytes | None] = {}

            async def _fetch_tile(tile_num: int) -> bytes | None:
                if tile_num not in full_cache:
                    full_cache[tile_num] = await self._fetch(client, photos_valid[tile_num - 1].url)
                return full_cache[tile_num]

            matched_sides = 0
            if kind == "vinyl":
                labels = [""] * (2 * len(discs))
                discs_out = [""] * (2 * len(discs))
                for entry in validated["discs"]:
                    disc_num = int(entry["disc"])
                    disc_meta = disc_by_num[disc_num]
                    for side_offset, side_key in ((0, "front"), (1, "back")):
                        sel = entry.get(side_key)
                        if not sel:
                            continue
                        raw = await _fetch_tile(int(sel["tile"]))
                        if not raw:
                            continue
                        cat = str(sel["kind"])
                        try:
                            cropped = await asyncio.to_thread(crop_llm_media_image, raw, cat)
                        except (OSError, ValueError, Image.DecompressionBombError) as exc:
                            logger.info(
                                "Skipping unreadable full Discogs photo %s: %s",
                                photos_valid[int(sel["tile"]) - 1].url,
                                exc,
                            )
                            continue
                        slot = (disc_num - 1) * 2 + side_offset
                        if cat in ("round_vinyl_disc", "round_label_closeup"):
                            labels[slot] = self._save(release_id, "label", slot, cropped, tag)
                            matched_sides += 1
                        elif cat == "picture_disc":
                            face_name = self._save(release_id, "face", slot, cropped, tag)
                            discs_out[slot] = face_name
                            if not disc_meta.get("is_picture_disc"):
                                labels[slot] = face_name
                            matched_sides += 1
                if not any(labels):
                    labels = []
                if not any(discs_out):
                    discs_out = []
                art = {"labels": labels, "discs": discs_out, "shells": []}
            elif kind == "optical":
                discs_out = [""] * len(discs)
                for entry in validated["discs"]:
                    disc_num = int(entry["disc"])
                    sel = entry.get("front") or entry.get("back")
                    if not sel:
                        continue
                    raw = await _fetch_tile(int(sel["tile"]))
                    if not raw:
                        continue
                    try:
                        cropped = await asyncio.to_thread(crop_llm_media_image, raw, "optical_disc")
                    except (OSError, ValueError, Image.DecompressionBombError) as exc:
                        logger.info(
                            "Skipping unreadable full Discogs photo %s: %s",
                            photos_valid[int(sel["tile"]) - 1].url,
                            exc,
                        )
                        continue
                    discs_out[disc_num - 1] = self._save(
                        release_id, "face", disc_num - 1, cropped, tag
                    )
                    matched_sides += 1
                if not any(discs_out):
                    discs_out = []
                art = {"labels": [], "discs": discs_out, "shells": []}
            else:
                shells: list[str] = []
                for entry in validated["discs"]:
                    for side_key in ("front", "back"):
                        sel = entry.get(side_key)
                        if not sel:
                            continue
                        raw = await _fetch_tile(int(sel["tile"]))
                        if not raw:
                            continue
                        try:
                            cropped = await asyncio.to_thread(
                                crop_llm_media_image, raw, "cassette_shell"
                            )
                        except (OSError, ValueError, Image.DecompressionBombError) as exc:
                            logger.info(
                                "Skipping unreadable full Discogs photo %s: %s",
                                photos_valid[int(sel["tile"]) - 1].url,
                                exc,
                            )
                            continue
                        shells.append(self._save(release_id, "shell", len(shells), cropped, tag))
                        matched_sides += 1
                art = {"labels": [], "discs": [], "shells": shells}

            bc_tile = validated["back_cover"]
            back_cover_found = bc_tile is not None
            back_cover = photos_valid[bc_tile - 1].url if bc_tile is not None else preserved_back
            return art, back_cover, matched_sides, back_cover_found
        finally:
            if self._http_client is None:
                await client.aclose()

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
            gallery_hash = _gallery_hash(kind, photos)
            source_key = f"{DETECTOR_VERSION}:{gallery_hash}"
            row = self.store.get_media_art(release_id)
            previous = row["art"] if row else empty_media_art()
            previous_back = row["back_cover"] if row else None
            previous_names = frozenset(n for names in previous.values() for n in names if n)
            all_present = all(self.file_path(release_id, name) for name in previous_names)
            if row and all_present:
                row_ver, row_llm_model, row_hash = parse_source_key(row["source_key"])
                if (
                    row_llm_model is not None
                    and row_ver == DETECTOR_VERSION
                    and row_hash == gallery_hash
                ):
                    self.store.upsert_media_art(
                        release_id,
                        source_key=row["source_key"],
                        art=previous,
                        back_cover=previous_back,
                    )
                    return False
                if row["source_key"] == source_key:
                    self.store.upsert_media_art(
                        release_id, source_key=source_key, art=previous, back_cover=previous_back
                    )
                    return False
            final_key = source_key
            try:
                art, back_cover = await self._detect(release_id, kind, photos, gallery_hash[-8:])
                fallback_enabled = bool(
                    self.store.get_settings().get("media_art_ai_fallback", False)
                )
                if (
                    fallback_enabled
                    and self.llm_configured
                    and photos
                    and is_media_art_incomplete(release, art, media_dir=self.media_dir)
                ):
                    target_model = self._resolve_model(None)
                    try:
                        llm_art, llm_back, _matched, _bc_found = await self._detect_with_llm(
                            release,
                            kind,
                            photos,
                            gallery_hash=gallery_hash,
                            model=target_model,
                            previous_back=back_cover or previous_back,
                        )
                        art, back_cover = llm_art, llm_back
                        final_key = _llm_source_key(target_model, gallery_hash)
                    except (LLMError, LLMNotConfiguredError, ValueError) as exc:
                        logger.warning(
                            "AI media art fallback failed for release %s (%s); keeping CV result",
                            release_id,
                            exc,
                        )
            except BaseException:
                self._remove_files(release_id, keep=previous_names)
                raise
            self.store.upsert_media_art(
                release_id, source_key=final_key, art=art, back_cover=back_cover
            )
            self._remove_files(release_id, keep=frozenset(n for v in art.values() for n in v if n))
            return (
                art != previous
                or any(n for v in art.values() for n in v)
                or back_cover != previous_back
            )

    async def ai_scan_release(
        self, release: dict[str, Any], *, model: str | None = None
    ) -> dict[str, Any]:
        """Run an explicit Vision LLM photo scan for one release, preserving cache on failure."""
        if not self.llm_configured:
            raise LLMNotConfiguredError(
                "LLM API key is not configured. Set LLM_ENV_FILE or LLM_API_KEY."
            )
        release_id = int(release["release_id"])
        kind = release_media_kind(release.get("formats"))
        if kind is None:
            raise ValueError("Release has no supported physical media formats")
        target_model = self._resolve_model(model)
        async with self._lock:
            details = await self.discogs_client.get_release(release_id)
            photos = _release_photos(details)
            gallery_hash = _gallery_hash(kind, photos)
            source_key = _llm_source_key(target_model, gallery_hash)
            row = self.store.get_media_art(release_id)
            previous = row["art"] if row else empty_media_art()
            previous_back = row["back_cover"] if row else None
            previous_names = frozenset(n for names in previous.values() for n in names if n)
            try:
                art, back_cover, matched_sides, back_cover_found = await self._detect_with_llm(
                    release,
                    kind,
                    photos,
                    gallery_hash=gallery_hash,
                    model=target_model,
                    previous_back=previous_back,
                )
            except BaseException:
                self._remove_files(release_id, keep=previous_names)
                raise
            self.store.upsert_media_art(
                release_id, source_key=source_key, art=art, back_cover=back_cover
            )
            self.store.set_media_art_hidden(release_id, False)
            self._remove_files(release_id, keep=frozenset(n for v in art.values() for n in v if n))
        self._notify()
        urls, hidden = release_media_art_state(self.store, release_id, media_dir=self.media_dir)
        effective_bc, bc_auto = effective_back_cover(
            self.store.get_back_cover(release_id),
            self.store.get_media_art(release_id),
        )
        return {
            "release_id": release_id,
            "media_art": urls,
            "media_art_hidden": hidden,
            "back_cover_image": effective_bc,
            "back_cover_automatic": bc_auto,
            "model_used": target_model,
            "matched_sides": matched_sides,
            "back_cover_found": back_cover_found,
        }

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

    @property
    def ai_running(self) -> bool:
        return self._ai_task is not None and not self._ai_task.done()

    def _physical_releases(self) -> list[dict[str, Any]]:
        seen: set[int] = set()
        out: list[dict[str, Any]] = []
        for rel in self.store.list_releases():
            rid = int(rel["release_id"])
            if rid in seen or release_media_kind(rel.get("formats")) is None:
                continue
            seen.add(rid)
            out.append(rel)
        return out

    def _select_ai_targets(self, scope: str, model: str) -> list[dict[str, Any]]:
        cached = self.store.list_media_art()
        targets: list[dict[str, Any]] = []
        for rel in self._physical_releases():
            rid = int(rel["release_id"])
            row = cached.get(rid)
            if row and row.get("hidden"):
                continue
            if scope == "all":
                targets.append(rel)
                continue
            if not is_media_art_incomplete(
                rel, row["art"] if row else None, media_dir=self.media_dir
            ):
                continue
            if row:
                ver, llm_model, _gh = parse_source_key(row["source_key"])
                if ver == DETECTOR_VERSION and llm_model == model:
                    continue
            targets.append(rel)
        return targets

    def list_ai_review(self) -> dict[str, Any]:
        """Return every AI-scanned release with deduplicated preview URLs, even when hidden."""
        cached = self.store.list_media_art()
        cover_overrides = self.store.list_cover_overrides()
        items: list[dict[str, Any]] = []
        found_art_count = 0
        back_cover_only_count = 0
        empty_count = 0
        hidden_count = 0

        for rel in self._physical_releases():
            rid = int(rel["release_id"])
            row = cached.get(rid)
            if not row:
                continue
            _ver, llm_model, _gh = parse_source_key(row["source_key"])
            if llm_model is None:
                continue
            kind = release_media_kind(rel.get("formats"))
            if kind is None:
                continue
            discs = describe_release_discs(rel.get("formats"), kind)
            expected_sides = 2 * len(discs) if kind == "vinyl" else len(discs)

            discogs_cover = rel.get("cover_image") or rel.get("thumb") or None
            eff_cover, _src = effective_cover_url(rid, discogs_cover, cover_overrides.get(rid))
            if eff_cover and eff_cover.startswith(f"/api/covers/{rid}/image"):
                sep = "&" if "?" in eff_cover else "?"
                cover_image = f"{eff_cover}{sep}w=160"
            else:
                cover_image = rel.get("thumb") or eff_cover

            version = _media_art_version(row)
            art = row.get("art") or {}
            seen_files: set[str] = set()
            preview_urls: list[str] = []
            for key in MEDIA_ART_KEYS:
                for name in art.get(key) or []:
                    if not isinstance(name, str) or not name or name in seen_files:
                        continue
                    match = MEDIA_ART_FILENAME_RE.match(name)
                    if not match or int(match.group(1)) != rid:
                        continue
                    if not (self.media_dir / name).is_file():
                        continue
                    seen_files.add(name)
                    preview_urls.append(f"/api/covers/{rid}/media-art/{name}?v={version}")

            matched_sides = len(preview_urls)
            raw_back = row.get("back_cover")
            back_cover_url = raw_back if isinstance(raw_back, str) and raw_back else None
            back_cover_found = bool(back_cover_url)
            hidden = bool(row.get("hidden"))
            if hidden:
                hidden_count += 1

            if matched_sides > 0:
                category = "found_art"
                found_art_count += 1
            elif back_cover_found:
                category = "back_cover_only"
                back_cover_only_count += 1
            else:
                category = "empty"
                empty_count += 1

            items.append(
                {
                    "release_id": rid,
                    "title": str(rel.get("title") or f"Release {rid}"),
                    "artists": [str(a) for a in (rel.get("artists") or []) if a],
                    "cover_image": cover_image,
                    "model_used": llm_model,
                    "model_short_label": format_media_art_model_short_label(llm_model),
                    "updated_at": str(row["updated_at"]) if row.get("updated_at") else None,
                    "hidden": hidden,
                    "category": category,
                    "expected_sides": expected_sides,
                    "matched_sides": matched_sides,
                    "back_cover_found": back_cover_found,
                    "preview_urls": preview_urls,
                    "back_cover_url": back_cover_url,
                }
            )

        items.sort(key=lambda it: it["title"].casefold())
        items.sort(key=lambda it: it["updated_at"] or "", reverse=True)
        return {
            "total_ai_scanned": len(items),
            "found_art_count": found_art_count,
            "back_cover_only_count": back_cover_only_count,
            "empty_count": empty_count,
            "hidden_count": hidden_count,
            "items": items,
        }

    def get_status(self, model: str | None = None) -> dict[str, Any]:
        active_model = self._resolve_model(model)
        settings = self.store.get_settings()
        cached = self.store.list_media_art()
        physical = self._physical_releases()
        with_art = 0
        ai_scanned = 0
        missing_or_incomplete = 0
        for rel in physical:
            rid = int(rel["release_id"])
            row = cached.get(rid)
            if media_art_files(rid, row, media_dir=self.media_dir) is not None:
                with_art += 1
            if row:
                ver, llm_model, _gh = parse_source_key(row["source_key"])
                if llm_model is not None:
                    ai_scanned += 1
                if row.get("hidden"):
                    continue
            if is_media_art_incomplete(rel, row["art"] if row else None, media_dir=self.media_dir):
                if row:
                    ver, llm_model, _gh = parse_source_key(row["source_key"])
                    if ver == DETECTOR_VERSION and llm_model == active_model:
                        continue
                missing_or_incomplete += 1
        return {
            "enabled": bool(settings.get("media_art_enabled", True)),
            "llm_configured": self.llm_configured,
            "ai_fallback_enabled": bool(settings.get("media_art_ai_fallback", False)),
            "ai_model": active_model,
            "available_models": available_media_art_ai_models(self._server_default_model()),
            "total_releases": len(physical),
            "with_art": with_art,
            "ai_scanned": ai_scanned,
            "missing_or_incomplete": missing_or_incomplete,
            "ai_running": self.ai_running,
            "ai_current": self._ai_current,
            "ai_total": self._ai_total,
            "ai_updated": self._ai_updated,
            "ai_skipped": self._ai_skipped,
            "ai_current_title": self._ai_current_title,
            "ai_model_used": self._ai_model_used,
            "ai_last_error": self._ai_last_error,
            "ai_message": self._ai_message,
        }

    async def _run_ai_assist(self, targets: list[dict[str, Any]], model: str) -> None:
        pending_notify = 0
        try:
            for rel in targets:
                if self._ai_cancel.is_set():
                    self._ai_message = (
                        f"Cancelled after {self._ai_current}/{self._ai_total} "
                        f"({self._ai_updated} updated, {self._ai_skipped} skipped)"
                    )
                    break
                title = str(rel.get("title") or f"Release {rel['release_id']}")
                self._ai_current_title = title
                self._ai_current += 1
                try:
                    await self.ai_scan_release(rel, model=model)
                    self._ai_updated += 1
                    pending_notify += 1
                except asyncio.CancelledError:
                    self._ai_message = (
                        f"Cancelled after {self._ai_current - 1}/{self._ai_total} "
                        f"({self._ai_updated} updated, {self._ai_skipped} skipped)"
                    )
                    raise
                except (LLMError, MediaArtFetchError, DiscogsError, ValueError) as exc:
                    self._ai_skipped += 1
                    self._ai_last_error = f"{title}: {exc}"
                    logger.warning(
                        "AI media art assist skipped release %s (%s): %s",
                        rel.get("release_id"),
                        model,
                        exc,
                    )
                if pending_notify >= 10:
                    self._notify()
                    pending_notify = 0
                if self._ai_current < self._ai_total and not self._ai_cancel.is_set():
                    await self._sleep(self._release_pause)
            else:
                self._ai_message = (
                    f"Finished {self._ai_total} releases with {model}: "
                    f"{self._ai_updated} updated, {self._ai_skipped} skipped"
                )
            if pending_notify:
                self._notify()
        except asyncio.CancelledError:
            if pending_notify:
                self._notify()
            raise
        except Exception as exc:
            self._ai_last_error = str(exc)
            self._ai_message = f"AI scan failed: {exc}"
            logger.exception("AI media art assist failed")
        finally:
            self._ai_current_title = None

    def start_ai_assist(self, *, scope: str = "missing", model: str | None = None) -> bool:
        if not self.llm_configured:
            raise LLMNotConfiguredError(
                "LLM API key is not configured. Set LLM_ENV_FILE or LLM_API_KEY."
            )
        target_model = self._resolve_model(model)
        if self.ai_running:
            return False
        targets = self._select_ai_targets(scope, target_model)
        self._ai_cancel = asyncio.Event()
        self._ai_current = 0
        self._ai_total = len(targets)
        self._ai_updated = 0
        self._ai_skipped = 0
        self._ai_current_title = None
        self._ai_model_used = target_model
        self._ai_last_error = None
        if not targets:
            self._ai_message = "No matching releases need an AI photo scan."
            return True
        self._ai_message = f"Scanning {len(targets)} releases with {target_model}..."
        loop = asyncio.get_running_loop()
        self._ai_task = loop.create_task(self._run_ai_assist(targets, target_model))
        return True

    def cancel_ai_assist(self) -> None:
        self._ai_cancel.set()
        if self.ai_running and self._ai_task is not None:
            self._ai_message = "Cancelling AI photo scan..."

    async def stop(self) -> None:
        if self.running and self._task is not None:
            self._task.cancel()
            try:
                await self._task
            except asyncio.CancelledError:
                pass
        self._task = None
        self._ai_cancel.set()
        if self.ai_running and self._ai_task is not None:
            self._ai_task.cancel()
            try:
                await self._ai_task
            except asyncio.CancelledError:
                pass
        self._ai_task = None


def media_art_files(
    release_id: int, row: dict[str, Any] | None, *, media_dir: Path
) -> dict[str, list[str]] | None:
    """One release's cached art files that exist on disk, or None when there are none.

    Preserves sparse "" slots so LLM disc/side indices stay aligned with withMediaArt.
    A release the owner switched back to drawn art has none.
    """
    if not row or row.get("hidden"):
        return None
    art = row.get("art") or {}
    out: dict[str, list[str]] = {}
    for key in MEDIA_ART_KEYS:
        cleaned: list[str] = []
        has_real = False
        for name in art.get(key) or []:
            if not isinstance(name, str):
                continue
            if name == "":
                cleaned.append("")
                continue
            match = MEDIA_ART_FILENAME_RE.match(name)
            if match and int(match.group(1)) == release_id and (media_dir / name).is_file():
                cleaned.append(name)
                has_real = True
        out[key] = cleaned if has_real else []
    return out if any(out.values()) else None


def _media_art_version(row: dict[str, Any]) -> str:
    source_key = str(row.get("source_key") or "")
    return (
        hashlib.sha256(source_key.encode("utf-8")).hexdigest()[:12]
        if source_key
        else re.sub(r"[^0-9A-Za-z]", "", str(row.get("updated_at") or "")) or "1"
    )


def media_art_urls(
    release_id: int, row: dict[str, Any] | None, prefix: str, *, media_dir: Path
) -> dict[str, list[str]] | None:
    """Versioned URLs for one release's cached art files, or None when there are none.

    The version follows the gallery and detector that made the files, not the monthly re-check,
    so browsers keep the immutable images until a rescan actually replaces them.
    """
    files = media_art_files(release_id, row, media_dir=media_dir)
    if files is None or row is None:
        return None
    version = _media_art_version(row)
    return {
        key: [f"{prefix}{name}?v={version}" if name else "" for name in names]
        for key, names in files.items()
    }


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
