"""Finds record labels, disc faces, tape shells and back covers among a release's Discogs photos.

Discogs galleries often hold close-ups of each side's label, the printed face of a CD or a scan of
the tape shell next to the sleeve scans. A ring test on a small thumbnail picks out the round
photos; the full-size photo is then cropped square to the disc (or the label at its centre) and
cached on disk, so the detail stage and the static showcase can draw the real artwork. The first
other sleeve-shaped photo that shows a retail barcode is remembered as the back cover; a round
photo with a barcode is a sleeve with round artwork, not a disc. Without a barcode, the photo
straight after the front is taken for the back when it prints most of the tracklist.
"""

from __future__ import annotations

import asyncio
import base64
import hashlib
import io
import logging
import math
import os
import re
import threading
import time
from collections.abc import Awaitable, Callable, Iterable, Sequence
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Literal

import httpx
from PIL import Image, ImageFilter, UnidentifiedImageError

from app.db import VinylStore
from app.models import InnerSleeve, discogs_image_url
from app.services.barcode import find_barcode
from app.services.cover_service import effective_cover_url
from app.services.discogs_client import DiscogsClient, DiscogsError
from app.services.llm_client import (
    LLM_NOT_CONFIGURED_DETAIL,
    LLMClient,
    LLMError,
    LLMNotConfiguredError,
    get_effective_default_llm_model,
)
from app.services.media import is_vinyl_format, release_other_medium
from app.services.media_art_llm import (
    MAX_DISCS,
    available_media_art_ai_models,
    build_circle_autofit_prompt,
    build_contact_sheets,
    build_media_art_prompt,
    crop_llm_media_image_with_meta,
    describe_release_discs,
    encode_autofit_jpeg,
    estimate_media_art_ai_cost_usd,
    extract_format_descriptions,
    format_media_art_model_short_label,
    parse_circle_autofit_box,
    resolve_media_art_ai_model,
    side_letter,
    snap_circle_to_edge,
    validate_llm_assignments,
)
from app.services.side_text import order_by_side, read_side
from app.services.tracklist_text import shows_tracklist, tracklist_titles

logger = logging.getLogger(__name__)

MEDIA_ART_KEYS = ("labels", "discs", "shells")
MEDIA_AI_TARGETS: tuple[str, ...] = ("media", "back_cover", "gatefold", "inner_sleeves")
_GATEFOLD_TAG_RE = re.compile(r"\b(?:gatefold|tri[- ]?fold|fold[- ]?out|box\s*set)\b", re.I)
# Names carry the last characters of the gallery's source key, so a rescan never overwrites
# the files the cache still points to.
MEDIA_ART_FILENAME_RE = re.compile(r"^rel_(\d+)_(?:face|label|shell)_\d+_[0-9a-f]{8}\.jpg$")
# Bump when detection changes; releases scanned by an older detector are scanned again.
DETECTOR_VERSION = "10"
# AI scans don't use the local detector, so bumping DETECTOR_VERSION leaves them current.
LLM_VERSION = "4"
# Bump when the barcode check starts finding backs it used to miss: releases scanned without
# finding one look again once, keeping their label, disc and shell art (and any AI scan) as is.
BACK_COVER_RECHECK = "1"
BACK_COVER_RECHECK_SETTING = "media_art_back_cover_recheck"
REFRESH_AFTER = timedelta(days=30)
# Multi-LP box sets regularly carry 30-60+ Discogs gallery photos.
MAX_PHOTOS = 72
MAX_PHOTO_BYTES = 10 * 1024 * 1024
SAVED_MAX_PX = 640
LLM_CDN_CONCURRENCY = 6
_MAX_RELEASE_AI_JOBS = 64
_RELEASE_AI_JOB_TTL_SECONDS = 30 * 60
ALLOWED_MEDIA_ART_WIDTHS: frozenset[int] = frozenset({256, 384})
OPTICAL_MEDIA = frozenset({"CD", "SACD", "DVD", "Blu-ray", "MiniDisc"})
# A cassette shell is 100 x 64 mm; J-cards, inserts and case photos are other shapes.
SHELL_ASPECT = (1.45, 1.75)
ROUND_PHOTO_ASPECT = (0.8, 1.25)
# Sleeves, tray cards and J-cards; spines, obi strips and unfolded inserts are longer.
BACK_COVER_ASPECT = (0.6, 1.8)
# Record sleeves are square, so a photo of a whole one is too.
VINYL_BACK_COVER_ASPECT = (0.85, 1.18)
MAX_BACK_COVER_CHECKS = 6
# A CD tray card is wider than tall; the square booklet pages often list the tracks too.
CD_TRAY_CARD_MIN_ASPECT = 1.08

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
    tilt: float = 0.0


@dataclass(frozen=True)
class EffectiveGatefold:
    """Resolved gatefold or trifold interior photos and provenance."""

    image: str | None = None
    center_image: str | None = None
    right_image: str | None = None
    panel_count: Literal[2, 3] = 2
    automatic: bool = False

    def urls(self) -> frozenset[str]:
        return frozenset(
            u for u in (self.image, self.center_image, self.right_image) if u
        )


@dataclass(frozen=True)
class _LLMDetectionResult:
    art: dict[str, list[str]]
    back_cover: str | None
    matched_sides: int
    back_cover_found: bool
    sources: dict[str, dict[str, Any]]
    gatefold: str | None = None
    gatefold_center: str | None = None
    gatefold_right: str | None = None
    gatefold_panels: Literal[2, 3] = 2
    gatefold_found: bool = False
    inner_sleeves: list[str] = field(default_factory=list)


@dataclass(frozen=True)
class _CropJob:
    slot: int | None
    photo_url: str
    cat: str
    is_picture_disc: bool = False


@dataclass
class _ReleaseAIScanJob:
    release_id: int
    state: Literal["idle", "running", "done", "error"] = "idle"
    phase: Literal[
        "idle", "fetching_photos", "analyzing", "cropping", "done", "error"
    ] = "idle"
    model: str | None = None
    targets: list[str] = field(default_factory=list)
    started_at: str | None = None
    finished_at: str | None = None
    error: str | None = None
    result: dict[str, Any] | None = None
    task: asyncio.Task[None] | None = None
    updated_monotonic: float = field(default_factory=time.monotonic)


async def _gather_tasks(
    tasks: Sequence[asyncio.Task[Any]],
    extra_cancel: Iterable[asyncio.Task[Any]] = (),
) -> list[Any]:
    """Await tasks in order; cancel any still-pending tasks cleanly if one raises."""
    if not tasks:
        return []
    try:
        return list(await asyncio.gather(*tasks))
    except BaseException:
        all_tasks = list(tasks) + list(extra_cancel)
        for task in all_tasks:
            if not task.done():
                task.cancel()
        await asyncio.gather(*all_tasks, return_exceptions=True)
        raise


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


def _has_label_spindle(path: Path) -> bool:
    """A 7 mm spindle hole spans about 7% of a paper label, but only 2% of an LP."""
    with Image.open(path) as raw:
        im = raw.convert("RGB").resize((256, 256), Image.Resampling.BILINEAR)
    coverage, _, x, y = _best_ring(im, (128, 128), (7, 11), span=4, step=1)
    # On busy artwork, edges are common both inside and outside the apparent hole.
    noise = _ring_edge_density(im.load(), im.size, x, y, (4, 14, 16))
    return coverage >= 0.70 and coverage - noise >= 0.55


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
        # Probe past the short side's radius. Otherwise a wide ellipse looks like
        # a perfect circle because every longer radius gets clipped to the same size.
        r = max(w, h) * 0.5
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


def _tilted_label(data: bytes) -> FoundDisc | None:
    """Recover a tightly framed label photographed from above or below its centre."""
    with Image.open(io.BytesIO(data)) as raw:
        if raw.width < 1.05 * raw.height:
            return None
        im = raw.convert("RGB").resize((128, 128), Image.Resampling.BILINEAR)
    # In a square view of the elliptical label, look for a paper rim and a 7 mm
    # spindle hole (~7% of the diameter). The hole shifts vertically with perspective.
    cov, r, cx, cy = _best_ring(im, (64, 64), (56, 62), 4, 1)
    if cov < 0.40:
        return None
    px = im.load()
    best = 0.0
    hole_y = cy
    for y in range(int(cy) - 14, int(cy) + 15):
        for x in range(int(cx) - 2, int(cx) + 3):
            edge = _ring_edge_density(px, im.size, x, y, (4.5,))
            if edge < 0.70:
                continue
            score = edge - _ring_edge_density(px, im.size, x, y, (6, 7, 8))
            if score > best:
                best, hole_y = score, y
    if best < 0.60 or abs(hole_y - cy) < 4:
        return None
    return FoundDisc(face=(cx / 128, cy / 128, r / 128), label=None, tilt=(hole_y - cy) / r)


def find_disc(data: bytes, *, vinyl: bool = False) -> FoundDisc | None:
    """The disc filling a photo (a label close-up, a whole record or a CD face), if any."""
    im = _detection_image(data)
    w, h = im.size
    m = min(w, h)
    if not ROUND_PHOTO_ASPECT[0] <= w / h <= ROUND_PHOTO_ASPECT[1]:
        return None
    cov, r, cx, cy = _best_ring(im, (w / 2, h / 2), (m * 0.44, m * 0.5), max(2, int(m * 0.08)), 2)
    # Picture discs printed right up to the rim look busy just inside it, like a page would.
    outer_ok = cov >= _CLEAR_EDGE or (
        cov >= 0.6
        and min(_quadrant_hits(im.load(), im.size, cx, cy, r)) >= 8
        and _distinct_edge(im, cx, cy, r)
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
                return _tilted_label(data) if vinyl else None
            return FoundDisc(face=None, label=fallback_label)
        r, cx, cy = plain
    label = _find_inner_label(im, cx, cy, r)
    if label is not None and _closeup_spindle(data, im.size, cx, cy, r, label[2] * w):
        label = None
    return FoundDisc(face=(cx / w, cy / h, r / w), label=label)


def _closeup_spindle(
    data: bytes, size: tuple[int, int], cx: float, cy: float, r: float, label_r: float
) -> bool:
    """True when the disc's own spindle hole is label-sized, so the "disc" is a label close-up.

    A 7 mm hole spans about 7% of a paper label but only 2% of an LP, and a real centre label is
    over five times the hole's size. Without this, a printed ring around the hole of a close-up
    (a character portrait, say) passes for the label.
    """
    with Image.open(io.BytesIO(data)) as raw:
        k = raw.width / size[0]
        box = tuple(round(v * k) for v in (cx - r, cy - r, cx + r, cy + r))
        im = raw.convert("RGB").crop(box).resize((256, 256), Image.Resampling.BILINEAR)
    coverage, hole_r, x, y = _best_ring(im, (128, 128), (7, 12), span=4, step=1)
    if coverage < 0.8 or hole_r < 0.2 * label_r / r * 128:
        return False
    # Inside a label-sized hole is whatever the record lies on; an LP's own small hole sits there.
    return _ring_edge_density(im.load(), im.size, x, y, (2.5, 3.5, 4.5)) < 0.5


_MANUAL_SUFFIX_RE = re.compile(r":manual:[0-9a-f]{8}$")
_MANUAL_PAD_COLOR = (17, 16, 14)  # #11100e
_CATEGORY_PREFIX = {"labels": "label", "discs": "face", "shells": "shell"}


def _validate_manual_circle(cx: float, cy: float, r: float) -> tuple[float, float, float]:
    if isinstance(cx, bool) or isinstance(cy, bool) or isinstance(r, bool):
        raise ValueError("Circle coordinates must be finite numbers")
    try:
        cx_f, cy_f, r_f = float(cx), float(cy), float(r)
    except (TypeError, ValueError) as exc:
        raise ValueError("Circle coordinates must be finite numbers") from exc
    if not (math.isfinite(cx_f) and math.isfinite(cy_f) and math.isfinite(r_f)):
        raise ValueError("Circle coordinates must be finite numbers")
    if not (0.0 <= cx_f <= 1.0):
        raise ValueError("cx must be between 0.0 and 1.0")
    if not (0.0 <= cy_f <= 1.0):
        raise ValueError("cy must be between 0.0 and 1.0")
    if not (0.03 <= r_f <= 1.0):
        raise ValueError("r must be between 0.03 and 1.0")
    return cx_f, cy_f, r_f


def crop_manual_circle(raw: bytes, cx: float, cy: float, r: float) -> bytes:
    """Crop a square centered at (cx*w, cy*h) with radius r*min(w,h), padding with #11100e."""
    cx_f, cy_f, r_f = _validate_manual_circle(cx, cy, r)
    with Image.open(io.BytesIO(raw)) as opened:
        im = opened.convert("RGB")
    w, h = im.size
    if w <= 0 or h <= 0:
        raise ValueError("Source image has invalid dimensions")
    px_cx = cx_f * w
    px_cy = cy_f * h
    px_r = r_f * min(w, h)
    side = max(1, round(2 * px_r))
    left = round(px_cx - px_r)
    top = round(px_cy - px_r)
    right = left + side
    bottom = top + side
    if 0 <= left and 0 <= top and right <= w and bottom <= h:
        canvas = im.crop((left, top, right, bottom))
    else:
        src_l = max(0, left)
        src_t = max(0, top)
        src_r = min(w, right)
        src_b = min(h, bottom)
        canvas = Image.new("RGB", (side, side), _MANUAL_PAD_COLOR)
        if src_r > src_l and src_b > src_t:
            patch = im.crop((src_l, src_t, src_r, src_b))
            canvas.paste(patch, (src_l - left, src_t - top))
    canvas.thumbnail((SAVED_MAX_PX, SAVED_MAX_PX), Image.Resampling.LANCZOS)
    out = io.BytesIO()
    canvas.save(out, "JPEG", quality=88, optimize=True, progressive=True)
    return out.getvalue()


def _circle_source_entry(
    url: str,
    circle_meta: tuple[float, float, float],
    kind: str,
) -> dict[str, Any]:
    cx, cy, r = circle_meta
    return {
        "url": url,
        "cx": round(max(0.0, min(1.0, float(cx))), 4),
        "cy": round(max(0.0, min(1.0, float(cy))), 4),
        "r": round(max(0.03, min(1.0, float(r))), 4),
        "kind": kind,
    }


def _cv_circle_to_min_norm(
    data: bytes, circle: tuple[float, float, float]
) -> tuple[float, float, float]:
    """Convert CV (cx/w, cy/h, r/w) to manual-crop convention (cx/w, cy/h, r/min(w,h))."""
    with Image.open(io.BytesIO(data)) as im:
        w, h = im.size
    m = min(w, h) if w > 0 and h > 0 else 1
    return (circle[0], circle[1], circle[2] * (w / m))


def encode_media_image(
    data: bytes, circle: tuple[float, float, float] | None = None, *, tilt: float = 0.0
) -> bytes:
    """JPEG of the photo, cropped square around the circle when one is given."""
    with Image.open(io.BytesIO(data)) as raw:
        im = raw.convert("RGB")
    if circle is not None:
        w, h = im.size
        cx, cy, r = circle[0] * w, circle[1] * h, circle[2] * w
        ry = circle[2] * h if tilt else r
        im = im.crop((round(cx - r), round(cy - ry), round(cx + r), round(cy + ry)))
        if tilt:
            # Inverse perspective map in unit-disc coordinates:
            # (x, y) -> (sqrt(1-t*t) x, y+t) / (1+t y). This keeps the rim circular
            # while moving the photographed spindle back to the centre.
            size = min(im.width, SAVED_MAX_PX)
            sx, sy = im.width / size, im.height / size
            scale = math.sqrt(1 - tilt * tilt)
            denom = 1 - tilt
            im = im.transform(
                (size, size),
                Image.Transform.PERSPECTIVE,
                (
                    sx * scale / denom, sx * tilt / denom, im.width / 2 * (1 - scale / denom),
                    0, sy * (1 + tilt) / denom, 0,
                    0, 2 * tilt / (size * denom),
                ),
                Image.Resampling.BICUBIC,
                fillcolor=_MANUAL_PAD_COLOR,
            )
    im.thumbnail((SAVED_MAX_PX, SAVED_MAX_PX), Image.Resampling.LANCZOS)
    out = io.BytesIO()
    im.save(out, "JPEG", quality=88, optimize=True, progressive=True)
    return out.getvalue()


def ensure_media_art_thumbnail(
    orig_path: Path,
    thumbs_dir: Path,
    width: int,
    *,
    prefer_webp: bool = False,
) -> tuple[Path, str] | None:
    """Return a cached/newly created resized media-art variant ``(path, content_type)`` or ``None``.

    Returns ``None`` when the source image is already ``<= width`` on its longest side
    or cannot be decoded.
    """
    ext, content_type = ("webp", "image/webp") if prefer_webp else ("jpg", "image/jpeg")
    dest = thumbs_dir / f"{orig_path.stem}_w{width}.{ext}"
    if dest.is_file():
        return dest, content_type

    try:
        with Image.open(orig_path) as raw_img:
            orig_w, orig_h = raw_img.size
            if max(orig_w, orig_h) <= width:
                return None

            img = raw_img.convert("RGB")
            img.thumbnail((width, width), Image.Resampling.LANCZOS)
            thumbs_dir.mkdir(parents=True, exist_ok=True)
            tmp = thumbs_dir / f".{dest.name}.{os.getpid()}.{threading.get_ident()}.tmp"
            try:
                if prefer_webp:
                    img.save(tmp, format="WEBP", quality=84, method=4)
                else:
                    img.save(
                        tmp,
                        format="JPEG",
                        quality=85,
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
            "Media art thumbnail generation failed for %s; serving original",
            orig_path,
            exc_info=True,
        )
        return None


def _fit_selected_photo(
    raw: bytes, category: str
) -> tuple[bytes, tuple[float, float, float]]:
    centred = (0.5, 0.5, 0.5)
    if category == "shells":
        return encode_media_image(raw), centred
    disc = find_disc(raw, vinyl=category == "labels")
    if disc:
        circle = (disc.label or disc.face) if category == "labels" else disc.face
        if circle:
            meta = circle if disc.tilt else _cv_circle_to_min_norm(raw, circle)
            return encode_media_image(raw, circle, tilt=disc.tilt), meta
    # An explicit choice may be a photo the detector missed. Start with the largest
    # centred square and keep its source so the owner can refine it later.
    return crop_manual_circle(raw, *centred), centred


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


def _back_cover_shaped(photo: _Photo, kind: str) -> bool:
    lo, hi = VINYL_BACK_COVER_ASPECT if kind == "vinyl" else BACK_COVER_ASPECT
    return photo.aspect is None or lo <= photo.aspect <= hi


def _inner_sleeve_photos(
    release: dict[str, Any],
    details: dict[str, Any],
    photos: list[_Photo],
    art: dict[str, list[str]],
    sources: dict[str, dict[str, Any]],
    back_cover: str | None,
) -> list[str]:
    """Match whole sets only. A lone square page could be an insert or half a gatefold."""
    count = len(describe_release_discs(release.get("formats"), "vinyl"))
    sides = count * 2
    images = details.get("images") or []
    if not count or len(photos) < 1 + 2 * sides or len(photos) != len(images) - 1:
        return []
    urls = [p.url for p in photos]
    primary = [
        img.get("uri") for img in images if isinstance(img, dict) and img.get("type") == "primary"
    ]
    if len(primary) != 1 or primary[0] in urls or len(set(urls)) != len(urls):
        return []
    # Use the same side order as the label crops, not just the number of round photos.
    labels = art["labels"] or art["discs"]
    if len(labels) != sides:
        return []
    positions = {url: i for i, url in enumerate(urls)}
    indices = [
        positions.get(discogs_image_url(sources.get(name, {}).get("url")) or "", -1)
        for name in labels
    ]
    first = indices[0]
    if first < 1:
        return []
    excluded = {discogs_image_url(s.get("url")) for s in sources.values()}
    excluded.update((back_cover, release.get("cover_image")))

    def square(i: int) -> bool:
        return 0 <= i < len(photos) and 0.94 <= (photos[i].aspect or 0) <= 1.06

    def pair_set(offsets: list[int]) -> list[str]:
        if all(square(i) and urls[i] not in excluded for i in offsets):
            return [urls[i] for i in offsets]
        return []

    notes = str(details.get("notes") or "")
    printed = re.search(
        r"\b(?:printed|illustrated|lyric|artwork) inner(?:s|\s+sleeves?)\b", notes, re.I
    )
    if re.search(r"\b(?:plain|generic|unprinted|no) (?:\w+ )?inner", notes, re.I):
        return []
    if indices == list(range(first, first + sides)):
        # A complete block immediately after the labels, or between a verified
        # jacket back and the labels. Reject competing square extras and partial sets.
        start = first + sides
        tail = [i for i in range(start, len(photos)) if square(i)]
        back = positions.get(back_cover, -1) if back_cover else -1
        extras = re.search(r"\b(?:inserts?|booklets?|posters?)\b", notes, re.I)
        # A minimal six-photo gallery can also identify the jacket by elimination:
        # front, back, two record sides, two artwork scans.
        compact = first == 1 and square(0) and len(photos) == 5 and urls[0] not in excluded
        if not printed and ((count == 1 and back < 0 and not compact) or extras):
            return []
        if tail == list(range(start, start + sides)) and back < first:
            return pair_set(tail)
        if not tail and back >= 0 and first == back + 1 + sides and (count > 1 or printed):
            return pair_set(list(range(back + 1, first)))
    elif indices == [first + 4 * (i // 2) + i % 2 for i in range(sides)]:
        # Alternating pairs: sleeve A/B, labels A/B, sleeve C/D, labels C/D
        # (or labels first). Never guess which way round when both fit.
        before = pair_set([i - 2 for i in indices]) if first >= 3 else []
        after = pair_set([i + 2 for i in indices])
        if not (before and after):
            return before or after
    return []


def _tracklist_back_shaped(photo: _Photo, kind: str) -> bool:
    """Whether a photo without a barcode may be taken for the back by its printed tracklist."""
    if not _back_cover_shaped(photo, kind):
        return False
    if kind == "optical":
        return photo.aspect is not None and photo.aspect >= CD_TRAY_CARD_MIN_ASPECT
    return kind == "vinyl"


def _gallery_hash(kind: str, photos: list[_Photo]) -> str:
    raw = "\n".join([kind, *(p.url for p in photos)])
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def _source_key(kind: str, photos: list[_Photo]) -> str:
    return f"{DETECTOR_VERSION}:{_gallery_hash(kind, photos)}"


def _llm_source_key(model_id: str, gallery_hash: str) -> str:
    return f"{LLM_VERSION}:llm:{model_id}:{gallery_hash}"


def parse_source_key(source_key: str) -> tuple[str | None, str | None, str | None]:
    """Parse CV or LLM source keys losslessly into (version, llm_model, gallery_hash).

    Handles colons inside model IDs (e.g. "4:llm:qwen2.5vl:7b:<hash>") and optional
    ":manual:<tag>" suffixes.
    """
    if not source_key:
        return (None, None, None)
    base = _MANUAL_SUFFIX_RE.sub("", source_key)
    if ":" not in base:
        return (None, None, None)
    version, rest = base.split(":", 1)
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
    # Empty keys mark releases with nothing to scan, and hand-edited art stays as the user left
    # it; neither is tied to a detector version.
    if not source_key or _MANUAL_SUFFIX_RE.search(source_key):
        return False
    version, llm_model, _gallery = parse_source_key(source_key)
    return version != (LLM_VERSION if llm_model else DETECTOR_VERSION)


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
    pressing_override: dict[str, Any] | None = None,
) -> bool:
    """True when a physical release is missing expected label, disc, or shell photos."""
    kind = release_media_kind(release.get("formats"))
    if kind is None:
        return False
    if not art:
        return True
    release_id = int(release["release_id"])
    discs = describe_release_discs(
        release.get("formats"), kind, pressing_override=pressing_override
    )
    if not discs:
        return False
    labels = art.get("labels") or []
    disc_files = art.get("discs") or []
    shells = art.get("shells") or []

    if kind == "vinyl":
        expected = 2 * len(discs)
        has_sparse = "" in labels or "" in disc_files
        if has_sparse:
            covered = 0
            for d_idx, disc in enumerate(discs):
                is_pic = bool(disc.get("is_picture_disc"))
                for s_off in (0, 1):
                    slot = d_idx * 2 + s_off
                    has_lbl = slot < len(labels) and _file_present(
                        release_id, labels[slot], media_dir
                    )
                    has_dsc = slot < len(disc_files) and _file_present(
                        release_id, disc_files[slot], media_dir
                    )
                    if (is_pic and (has_dsc or has_lbl)) or (not is_pic and has_lbl):
                        covered += 1
            return covered < expected
        pic_sides = sum(2 for disc in discs if disc.get("is_picture_disc"))
        non_pic_sides = expected - pic_sides
        valid_labels = sum(1 for n in labels if _file_present(release_id, n, media_dir))
        valid_discs = sum(1 for n in disc_files if _file_present(release_id, n, media_dir))
        if non_pic_sides == 0:
            return max(valid_discs, valid_labels) < expected
        if pic_sides == 0:
            return valid_labels < expected
        return valid_labels < non_pic_sides or valid_discs < pic_sides
    if kind == "optical":
        valid_discs = sum(1 for n in disc_files if _file_present(release_id, n, media_dir))
        return valid_discs < len(discs)
    valid_shells = sum(1 for n in shells if _file_present(release_id, n, media_dir))
    return valid_shells < len(discs)


def empty_media_art() -> dict[str, list[str]]:
    return {key: [] for key in MEDIA_ART_KEYS}


def _vinyl_sides(release: dict[str, Any], kind: str) -> int:
    if kind != "vinyl":
        return 0
    return 2 * len(describe_release_discs(release.get("formats"), kind))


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
        self._ai_targets: list[str] = []
        self._ai_scope: str | None = None
        self._ai_found_counts: dict[str, int] = {}
        self._release_ai_jobs: dict[int, _ReleaseAIScanJob] = {}

    def file_path(self, release_id: int, filename: str) -> Path | None:
        match = MEDIA_ART_FILENAME_RE.match(filename)
        if not match or int(match.group(1)) != release_id:
            return None
        path = self.media_dir / filename
        return path if path.is_file() else None

    def get_image_path(
        self,
        release_id: int,
        filename: str,
        *,
        width: int | None = None,
        prefer_webp: bool = False,
    ) -> tuple[Path, str] | None:
        if width is not None and width not in ALLOWED_MEDIA_ART_WIDTHS:
            raise ValueError("Unsupported width; allowed: 256, 384")
        path = self.file_path(release_id, filename)
        if path is None:
            return None
        if width is None:
            return path, "image/jpeg"
        thumb = ensure_media_art_thumbnail(
            path,
            self.media_dir / "thumbs",
            width,
            prefer_webp=prefer_webp,
        )
        if thumb is not None:
            return thumb
        return path, "image/jpeg"

    def _remove_files(self, release_id: int, keep: frozenset[str] = frozenset()) -> None:
        if not self.media_dir.is_dir():
            return
        keep_stems = {Path(name).stem for name in keep}
        for existing in self.media_dir.glob(f"rel_{release_id}_*.jpg"):
            if existing.name in keep:
                continue
            try:
                existing.unlink()
            except OSError:
                pass
        thumbs_dir = self.media_dir / "thumbs"
        if thumbs_dir.is_dir():
            for existing in thumbs_dir.glob(f"rel_{release_id}_*_w*.*"):
                stem = existing.stem.rsplit("_w", 1)[0]
                if stem in keep_stems:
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

    async def _fetch(
        self, client: httpx.AsyncClient, url: str, *, pause: bool = True
    ) -> bytes | None:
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
            if pause:
                await self._sleep(self._photo_pause)
        data = resp.content
        return data if 0 < len(data) <= MAX_PHOTO_BYTES else None

    async def _detect(
        self, release_id: int, kind: str, photos: list[_Photo], tag: str, sides: int = 0
    ) -> tuple[dict[str, list[str]], str | None]:
        art, back_cover, _sources = await self._detect_with_sources(
            release_id, kind, photos, tag, sides
        )
        return art, back_cover

    async def _detect_with_sources(
        self,
        release_id: int,
        kind: str,
        photos: list[_Photo],
        tag: str,
        sides: int = 0,
        titles: list[str] | None = None,
        owner_back: str | None = None,
    ) -> tuple[dict[str, list[str]], str | None, dict[str, dict[str, Any]]]:
        """The release's media art, back-cover URL, and per-file crop provenance.

        `sides` is the release's vinyl side count; when known, label photos that name their
        side ("SIDE B") are put in that side's slot. `titles` (from tracklist_titles) let a
        back cover without a visible barcode be found by its tracklist. `owner_back` is the
        photo the owner picked as the back cover, which is never cropped as a disc or label.
        """
        found: dict[str, list[str]] = {
            "close_ups": [],
            "record_labels": [],
            "discs": [],
            "shells": [],
        }
        sources: dict[str, dict[str, Any]] = {}
        client = self._http_client or httpx.AsyncClient(
            timeout=15.0,
            headers={"User-Agent": self._user_agent},
            follow_redirects=False,
        )
        try:
            sleeves: list[_Photo] = []
            for n, photo in enumerate(photos):
                if owner_back and photo.url == owner_back:
                    sleeves.append(photo)
                    continue
                try:
                    if not await self._detect_photo(
                        release_id, kind, n, photo, tag, client, found, sources, titles or []
                    ):
                        sleeves.append(photo)
                except (OSError, ValueError, Image.DecompressionBombError) as exc:
                    logger.info("Skipping unreadable Discogs photo %s: %s", photo.url, exc)
            back_cover = await self._find_back_cover(client, photos, sleeves, kind, titles or [])
        finally:
            if self._http_client is None:
                await client.aclose()
        if kind != "vinyl":
            art = {"labels": [], "discs": found["discs"], "shells": found["shells"]}
        else:
            # Vinyl sides come in pairs; a lone round photo is as likely a hype sticker as a label.
            # Close-ups beat whole-record label crops when they cover at least as many sides.
            if len(found["close_ups"]) >= 2 and len(found["close_ups"]) >= len(
                found["record_labels"]
            ):
                labels = found["close_ups"]
            elif len(found["record_labels"]) >= 2:
                labels = found["record_labels"]
            else:
                labels = []
            discs = found["discs"] if len(found["discs"]) >= 2 else []
            if labels and len(labels) != sides and 2 <= sides <= len(discs):
                # Only replace the gallery fallback with a complete, unambiguous set.
                # Don't promote whole records when enough close-ups were already found.
                confirmed = await asyncio.to_thread(self._spindle_labels, discs)
                if len(confirmed) == sides and (
                    len(found["close_ups"]) < sides or set(confirmed) <= set(found["close_ups"])
                ):
                    labels = confirmed
                    for name in labels:
                        sources[name]["kind"] = "round_label_closeup"
            # Galleries often show a side whole and then zoomed in on its centre. Picture discs
            # read their sides from this pool, so drop the close-ups once whole records cover
            # every side; otherwise keep them, as a picture disc printed without a centre label
            # looks just like one.
            whole = [name for name in discs if sources[name]["kind"] == "picture_disc"]
            if 2 <= sides <= len(whole):
                discs = whole
            labels = await self._order_labels_by_side(labels, sides)
            art = {"labels": labels, "discs": discs, "shells": []}
        keep = {name for names in art.values() for name in names if name}
        return art, back_cover, {k: v for k, v in sources.items() if k in keep}

    def _spindle_labels(self, discs: list[str]) -> list[str]:
        try:
            return [name for name in discs if _has_label_spindle(self.media_dir / name)]
        except (OSError, ValueError, Image.DecompressionBombError) as exc:
            logger.info("Couldn't check label spindle holes: %s", exc)
            return []

    async def _order_labels_by_side(self, labels: list[str], sides: int) -> list[str]:
        if not labels or sides <= 0:
            return labels
        reads: list[int | None] = []
        for name in labels:
            try:
                data = (self.media_dir / name).read_bytes()
                reads.append(await asyncio.to_thread(read_side, data, sides))
            except (OSError, ValueError, Image.DecompressionBombError) as exc:
                logger.info("Couldn't read side text on %s: %s", name, exc)
                reads.append(None)
        return order_by_side(labels, reads, sides)

    async def _find_back_cover(
        self,
        client: httpx.AsyncClient,
        photos: list[_Photo],
        sleeves: list[_Photo],
        kind: str,
        titles: list[str],
    ) -> str | None:
        """The first sleeve-shaped photo showing a barcode, which is nearly always the back.

        Failing that, the gallery's first photo after the front, where Discogs contributors
        put the back, when it's a sleeve that prints most of the tracklist. Later photos aren't
        read: booklet pages, inserts and inner sleeves list the tracks too.
        """
        first = photos[0] if photos and sleeves and sleeves[0] == photos[0] else None
        first_data: bytes | None = None
        for photo in [p for p in sleeves if _back_cover_shaped(p, kind)][:MAX_BACK_COVER_CHECKS]:
            data = await self._fetch(client, photo.url)
            if not data:
                continue
            if photo == first:
                first_data = data
            try:
                if await asyncio.to_thread(find_barcode, data):
                    return photo.url
            except (OSError, ValueError, Image.DecompressionBombError) as exc:
                logger.info("Skipping unreadable Discogs photo %s: %s", photo.url, exc)
        if first is None or first_data is None or not _tracklist_back_shaped(first, kind):
            return None
        try:
            if await asyncio.to_thread(shows_tracklist, first_data, titles):
                return first.url
        except (OSError, ValueError, Image.DecompressionBombError) as exc:
            logger.info("Skipping unreadable Discogs photo %s: %s", first.url, exc)
        return None

    async def _is_media_photo(self, client: httpx.AsyncClient, photo: _Photo, kind: str) -> bool:
        """Whether a scan takes the photo for a disc, label or tape shell rather than a sleeve."""
        if kind == "cassette":
            lo, hi = SHELL_ASPECT
            return photo.aspect is not None and lo <= photo.aspect <= hi
        lo, hi = ROUND_PHOTO_ASPECT
        if photo.aspect is not None and not lo <= photo.aspect <= hi:
            return False
        thumb = await self._fetch(client, photo.thumbnail)
        disc = await asyncio.to_thread(find_disc, thumb, vinyl=kind == "vinyl") if thumb else None
        if disc is None or (disc.face is None and (kind != "vinyl" or disc.label is None)):
            return False
        data = await self._fetch(client, photo.url)
        return data is not None and not await asyncio.to_thread(find_barcode, data)

    async def _detect_photo(
        self,
        release_id: int,
        kind: str,
        n: int,
        photo: _Photo,
        tag: str,
        client: httpx.AsyncClient,
        found: dict[str, list[str]],
        sources: dict[str, dict[str, Any]] | None = None,
        titles: list[str] | None = None,
    ) -> bool:
        """Saves the photo's disc or shell art; True when it was one.

        A CD gallery's first photo after the front is where the tray card usually is, so with
        the release's `titles` a tray-card-shaped one that prints the tracklist stays a sleeve.
        Vinyl labels list each side's tracks, so a round vinyl photo is never overruled.
        """
        if kind == "cassette":
            lo, hi = SHELL_ASPECT
            if photo.aspect is None or not lo <= photo.aspect <= hi:
                return False
            data = await self._fetch(client, photo.url)
            if not data:
                return False
            encoded = await asyncio.to_thread(encode_media_image, data)
            shell_name = self._save(release_id, "shell", n, encoded, tag)
            found["shells"].append(shell_name)
            if sources is not None:
                sources[shell_name] = _circle_source_entry(
                    photo.url, (0.5, 0.5, 0.5), "cassette_shell"
                )
            return True
        lo, hi = ROUND_PHOTO_ASPECT
        if photo.aspect is not None and not lo <= photo.aspect <= hi:
            return False
        thumb = await self._fetch(client, photo.thumbnail)
        disc = await asyncio.to_thread(find_disc, thumb, vinyl=kind == "vinyl") if thumb else None
        data = await self._fetch(client, photo.url) if disc else None
        if disc is None or data is None:
            return False
        # Round sleeve artwork can pass for a disc, but a disc never carries a retail barcode.
        if await asyncio.to_thread(find_barcode, data):
            return False
        if (
            n == 0
            and kind == "optical"
            and titles
            and _tracklist_back_shaped(photo, kind)
            and await asyncio.to_thread(shows_tracklist, data, titles)
        ):
            return False
        if disc.face is None:
            if kind != "vinyl" or disc.label is None:
                return False
            label = await asyncio.to_thread(encode_media_image, data, disc.label)
            label_name = self._save(release_id, "label", n, label, tag)
            found["record_labels"].append(label_name)
            if sources is not None:
                meta = await asyncio.to_thread(_cv_circle_to_min_norm, data, disc.label)
                sources[label_name] = _circle_source_entry(photo.url, meta, "round_vinyl_disc")
            return True
        face = await asyncio.to_thread(encode_media_image, data, disc.face, tilt=disc.tilt)
        face_name = self._save(release_id, "face", n, face, tag)
        found["discs"].append(face_name)
        if sources is not None:
            face_meta = (
                disc.face if disc.tilt
                else await asyncio.to_thread(_cv_circle_to_min_norm, data, disc.face)
            )
            face_kind = (
                "optical_disc"
                if kind != "vinyl"
                else ("round_label_closeup" if disc.label is None else "picture_disc")
            )
            sources[face_name] = _circle_source_entry(photo.url, face_meta, face_kind)
        if kind != "vinyl":
            return True
        if disc.label is None:
            found["close_ups"].append(face_name)
        else:
            label = await asyncio.to_thread(encode_media_image, data, disc.label)
            label_name = self._save(release_id, "label", n, label, tag)
            found["record_labels"].append(label_name)
            if sources is not None:
                label_meta = await asyncio.to_thread(_cv_circle_to_min_norm, data, disc.label)
                sources[label_name] = _circle_source_entry(
                    photo.url, label_meta, "round_vinyl_disc"
                )
        return True

    @property
    def llm_configured(self) -> bool:
        return bool(self.llm_client is not None and self.llm_client.is_configured)

    def _server_default_model(self) -> str | None:
        return self.llm_client.default_model if self.llm_client is not None else None

    def _saved_default_model(self) -> str | None:
        raw = self.store.get_settings().get("llm_model")
        return str(raw).strip() if raw else None

    def _saved_ai_model(self) -> str | None:
        raw = self.store.get_settings().get("media_art_ai_model")
        return str(raw).strip() if raw else None

    def _resolve_model(self, requested: str | None) -> str:
        return resolve_media_art_ai_model(
            requested,
            saved_model=self._saved_ai_model(),
            saved_default_model=self._saved_default_model(),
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
        details: dict[str, Any] | None = None,
    ) -> tuple[dict[str, list[str]], str | None, int, bool]:
        res = await self._detect_with_llm_with_sources(
            release,
            kind,
            photos,
            gallery_hash=gallery_hash,
            model=model,
            previous_back=previous_back,
            details=details,
        )
        return res.art, res.back_cover, res.matched_sides, res.back_cover_found

    async def _detect_with_llm_with_sources(
        self,
        release: dict[str, Any],
        kind: str,
        photos: list[_Photo],
        *,
        gallery_hash: str,
        model: str,
        previous_back: str | None,
        details: dict[str, Any] | None = None,
        targets: frozenset[str] = frozenset(MEDIA_AI_TARGETS),
        excluded_urls: frozenset[str] = frozenset(),
        progress_cb: Callable[[str], None] | None = None,
    ) -> _LLMDetectionResult:
        if self.llm_client is None or not self.llm_client.is_configured:
            raise LLMNotConfiguredError(LLM_NOT_CONFIGURED_DETAIL)
        release_id = int(release["release_id"])
        gallery_urls = {p.url for p in photos}
        preserved_back = previous_back if previous_back in gallery_urls else None
        pressing_override = self.store.get_pressing_override(release_id)
        discs = describe_release_discs(
            release.get("formats"), kind, pressing_override=pressing_override
        )
        if not photos or not discs:
            return _LLMDetectionResult(
                art=empty_media_art(),
                back_cover=preserved_back if "back_cover" not in targets else None,
                matched_sides=0,
                back_cover_found=False,
                sources={},
            )

        client = self._http_client or httpx.AsyncClient(
            timeout=15.0,
            headers={"User-Agent": self._user_agent},
            follow_redirects=False,
        )
        cdn_sem = asyncio.Semaphore(LLM_CDN_CONCURRENCY)
        try:
            if progress_cb is not None:
                progress_cb("fetching_photos")

            def _verify_thumb(raw: bytes) -> None:
                with Image.open(io.BytesIO(raw)) as im:
                    im.load()

            async def _fetch_and_verify_thumb(photo: _Photo) -> tuple[_Photo, bytes] | None:
                async with cdn_sem:
                    thumb = await self._fetch(client, photo.thumbnail, pause=False)
                    if not thumb:
                        return None
                    try:
                        await asyncio.to_thread(_verify_thumb, thumb)
                    except (OSError, ValueError, Image.DecompressionBombError) as exc:
                        logger.info(
                            "Skipping unreadable Discogs thumbnail %s: %s", photo.thumbnail, exc
                        )
                        return None
                    return (photo, thumb)

            thumb_tasks = [
                asyncio.create_task(_fetch_and_verify_thumb(photo))
                for photo in photos[:MAX_PHOTOS]
            ]
            thumb_results = await _gather_tasks(thumb_tasks)
            photos_valid: list[_Photo] = []
            thumbs_valid: list[bytes] = []
            for item in thumb_results:
                if item is not None:
                    photos_valid.append(item[0])
                    thumbs_valid.append(item[1])

            if not photos_valid:
                return _LLMDetectionResult(
                    art=empty_media_art(),
                    back_cover=preserved_back if "back_cover" not in targets else None,
                    matched_sides=0,
                    back_cover_found=False,
                    sources={},
                )

            if progress_cb is not None:
                progress_cb("analyzing")

            sheets_jpeg, tiles_meta = await asyncio.to_thread(
                build_contact_sheets, photos_valid, thumbs_valid
            )
            prompt_formats = (
                (details or {}).get("formats") or release.get("formats") or []
            )
            # Only pass public Discogs release notes, never owner collection notes_text.
            prompt_notes = (details or {}).get("notes")
            prompt_tracklist = (
                (details or {}).get("tracklist") or release.get("tracklist") or []
            )
            prompt_format_descriptions = extract_format_descriptions(prompt_formats)
            prompt = build_media_art_prompt(
                title=str(release.get("title") or f"Release {release_id}"),
                artists=[str(a) for a in (release.get("artists") or []) if a],
                discs=discs,
                tiles_meta=tiles_meta,
                num_sheets=len(sheets_jpeg),
                format_descriptions=prompt_format_descriptions,
                notes=prompt_notes if isinstance(prompt_notes, str) else None,
                tracklist=prompt_tracklist if isinstance(prompt_tracklist, list) else None,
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
                max_tokens=max(2048, min(8192, len(photos_valid) * 75 + len(discs) * 80)),
                temperature=0.0,
            )
            validated = validate_llm_assignments(
                parsed,
                kind=kind,
                discs=discs,
                tiles_meta=tiles_meta,
                format_descriptions=prompt_format_descriptions,
            )
            tag = hashlib.sha256(
                f"{gallery_hash}:{model}:{time.time_ns()}".encode("utf-8")
            ).hexdigest()[:8]
            disc_by_num = {int(d["disc"]): d for d in discs}
            sources: dict[str, dict[str, Any]] = {}
            art = empty_media_art()
            matched_sides = 0

            if "media" in targets:
                crop_jobs: list[_CropJob] = []
                if kind == "vinyl":
                    for entry in validated["discs"]:
                        disc_num = int(entry["disc"])
                        disc_meta = disc_by_num[disc_num]
                        for side_offset, side_key in ((0, "front"), (1, "back")):
                            sel = entry.get(side_key)
                            if not sel:
                                continue
                            tile_num = int(sel["tile"])
                            photo_url = photos_valid[tile_num - 1].url
                            if photo_url in excluded_urls:
                                continue
                            crop_jobs.append(
                                _CropJob(
                                    slot=(disc_num - 1) * 2 + side_offset,
                                    photo_url=photo_url,
                                    cat=str(sel["kind"]),
                                    is_picture_disc=bool(disc_meta.get("is_picture_disc")),
                                )
                            )
                elif kind == "optical":
                    for entry in validated["discs"]:
                        disc_num = int(entry["disc"])
                        sel = entry.get("front") or entry.get("back")
                        if not sel:
                            continue
                        tile_num = int(sel["tile"])
                        photo_url = photos_valid[tile_num - 1].url
                        if photo_url in excluded_urls:
                            continue
                        crop_jobs.append(
                            _CropJob(
                                slot=disc_num - 1,
                                photo_url=photo_url,
                                cat="optical_disc",
                            )
                        )
                else:
                    for entry in validated["discs"]:
                        for side_key in ("front", "back"):
                            sel = entry.get(side_key)
                            if not sel:
                                continue
                            tile_num = int(sel["tile"])
                            photo_url = photos_valid[tile_num - 1].url
                            if photo_url in excluded_urls:
                                continue
                            crop_jobs.append(
                                _CropJob(
                                    slot=None,
                                    photo_url=photo_url,
                                    cat="cassette_shell",
                                )
                            )

                if crop_jobs:
                    if progress_cb is not None:
                        progress_cb("cropping")
                    unique_urls = list(dict.fromkeys(job.photo_url for job in crop_jobs))

                    async def _fetch_full_url(url: str) -> bytes | None:
                        async with cdn_sem:
                            return await self._fetch(client, url, pause=False)

                    raw_tasks: dict[str, asyncio.Task[bytes | None]] = {
                        url: asyncio.create_task(_fetch_full_url(url)) for url in unique_urls
                    }
                    crop_sem = asyncio.Semaphore(LLM_CDN_CONCURRENCY)

                    async def _run_crop_job(
                        job: _CropJob,
                    ) -> tuple[bytes, tuple[float, float, float]] | None:
                        raw = await raw_tasks[job.photo_url]
                        if not raw:
                            return None
                        async with crop_sem:
                            try:
                                return await asyncio.to_thread(
                                    crop_llm_media_image_with_meta, raw, job.cat
                                )
                            except (OSError, ValueError, Image.DecompressionBombError) as exc:
                                logger.info(
                                    "Skipping unreadable full Discogs photo %s: %s",
                                    job.photo_url,
                                    exc,
                                )
                                return None

                    crop_tasks = [asyncio.create_task(_run_crop_job(job)) for job in crop_jobs]
                    crop_results = await _gather_tasks(
                        crop_tasks, extra_cancel=raw_tasks.values()
                    )

                    if kind == "vinyl":
                        labels = [""] * (2 * len(discs))
                        discs_out = [""] * (2 * len(discs))
                        for job, cropped_res in zip(crop_jobs, crop_results, strict=True):
                            if cropped_res is None or job.slot is None:
                                continue
                            cropped, circle_meta = cropped_res
                            slot = job.slot
                            if job.cat in ("round_vinyl_disc", "round_label_closeup"):
                                fname = self._save(release_id, "label", slot, cropped, tag)
                                labels[slot] = fname
                                sources[fname] = _circle_source_entry(
                                    job.photo_url, circle_meta, job.cat
                                )
                                matched_sides += 1
                            elif job.cat == "picture_disc":
                                face_name = self._save(release_id, "face", slot, cropped, tag)
                                discs_out[slot] = face_name
                                if not job.is_picture_disc:
                                    labels[slot] = face_name
                                sources[face_name] = _circle_source_entry(
                                    job.photo_url, circle_meta, job.cat
                                )
                                matched_sides += 1
                        if not any(labels):
                            labels = []
                        if not any(discs_out):
                            discs_out = []
                        art = {"labels": labels, "discs": discs_out, "shells": []}
                    elif kind == "optical":
                        discs_out = [""] * len(discs)
                        for job, cropped_res in zip(crop_jobs, crop_results, strict=True):
                            if cropped_res is None or job.slot is None:
                                continue
                            cropped, circle_meta = cropped_res
                            fname = self._save(release_id, "face", job.slot, cropped, tag)
                            discs_out[job.slot] = fname
                            sources[fname] = _circle_source_entry(
                                job.photo_url, circle_meta, "optical_disc"
                            )
                            matched_sides += 1
                        if not any(discs_out):
                            discs_out = []
                        art = {"labels": [], "discs": discs_out, "shells": []}
                    else:
                        shells: list[str] = []
                        for job, cropped_res in zip(crop_jobs, crop_results, strict=True):
                            if cropped_res is None:
                                continue
                            cropped, circle_meta = cropped_res
                            fname = self._save(release_id, "shell", len(shells), cropped, tag)
                            shells.append(fname)
                            sources[fname] = _circle_source_entry(
                                job.photo_url, circle_meta, "cassette_shell"
                            )
                            matched_sides += 1
                        art = {"labels": [], "discs": [], "shells": shells}

            back_cover: str | None = preserved_back
            back_cover_found = False
            if "back_cover" in targets:
                bc_tile = validated["back_cover"]
                candidate_bc = photos_valid[bc_tile - 1].url if bc_tile is not None else None
                if candidate_bc and candidate_bc not in excluded_urls:
                    back_cover = candidate_bc
                    back_cover_found = True
                else:
                    back_cover = None
                    back_cover_found = False

            gatefold: str | None = None
            gatefold_center: str | None = None
            gatefold_right: str | None = None
            gatefold_panels: Literal[2, 3] = 2
            gatefold_found = False
            if "gatefold" in targets and kind == "vinyl":
                gf = validated.get("gatefold") or {}
                gf_spread = gf.get("spread")
                gf_left = gf.get("left")
                gf_center = gf.get("center")
                gf_right = gf.get("right")
                gf_panels: Literal[2, 3] = 3 if gf.get("panels") == 3 else 2
                if gf_spread is not None:
                    cand_spread = photos_valid[int(gf_spread) - 1].url
                    if cand_spread not in excluded_urls:
                        gatefold = cand_spread
                        gatefold_panels = gf_panels
                        gatefold_found = True
                elif gf_left is not None and gf_right is not None:
                    cand_left = photos_valid[int(gf_left) - 1].url
                    cand_right = photos_valid[int(gf_right) - 1].url
                    cand_center = (
                        photos_valid[int(gf_center) - 1].url
                        if gf_center is not None
                        else None
                    )
                    if cand_center is not None:
                        if (
                            cand_left not in excluded_urls
                            and cand_center not in excluded_urls
                            and cand_right not in excluded_urls
                        ):
                            gatefold = cand_left
                            gatefold_center = cand_center
                            gatefold_right = cand_right
                            gatefold_panels = 3
                            gatefold_found = True
                    elif cand_left not in excluded_urls and cand_right not in excluded_urls:
                        gatefold = cand_left
                        gatefold_right = cand_right
                        gatefold_panels = 2
                        gatefold_found = True

            llm_inner_sleeves: list[str] = []
            if "inner_sleeves" in targets and kind == "vinyl":
                flat_sleeves = [""] * (2 * len(discs))
                for srow in validated.get("inner_sleeves") or []:
                    dnum = int(srow["disc"])
                    for off, face_key in ((0, "front"), (1, "back")):
                        tnum = srow.get(face_key)
                        if tnum is not None:
                            cand_sleeve = photos_valid[int(tnum) - 1].url
                            if cand_sleeve not in excluded_urls:
                                flat_sleeves[(dnum - 1) * 2 + off] = cand_sleeve
                if any(flat_sleeves):
                    llm_inner_sleeves = flat_sleeves

            return _LLMDetectionResult(
                art=art,
                back_cover=back_cover,
                matched_sides=matched_sides,
                back_cover_found=back_cover_found,
                sources=sources,
                gatefold=gatefold,
                gatefold_center=gatefold_center,
                gatefold_right=gatefold_right,
                gatefold_panels=gatefold_panels,
                gatefold_found=gatefold_found,
                inner_sleeves=llm_inner_sleeves,
            )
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
            previous_gatefold = row.get("gatefold") if row else None
            previous_gatefold_center = row.get("gatefold_center") if row else None
            previous_gatefold_right = row.get("gatefold_right") if row else None
            previous_gatefold_panels = (
                3 if row and row.get("gatefold_panels") == 3 else 2
            )
            previous_sources = dict(row.get("sources") or {}) if row else {}
            previous_manual = bool(row.get("manual")) if row else False
            previous_names = frozenset(n for names in previous.values() for n in names if n)
            all_present = all(self.file_path(release_id, name) for name in previous_names)
            if row and all_present:
                if previous_manual:
                    return False
                row_ver, row_llm_model, row_hash = parse_source_key(row["source_key"])
                if row["source_key"] == source_key or (
                    row_llm_model is not None
                    and row_ver == LLM_VERSION
                    and row_hash == gallery_hash
                ):
                    sleeves = (
                        row["inner_sleeves"]
                        if row_llm_model is not None and any(row["inner_sleeves"])
                        else _inner_sleeve_photos(
                            release, details, photos, previous, previous_sources, previous_back
                        )
                    )
                    self.store.upsert_media_art(
                        release_id,
                        source_key=row["source_key"],
                        art=previous,
                        back_cover=previous_back,
                        gatefold=previous_gatefold,
                        gatefold_center=previous_gatefold_center,
                        gatefold_right=previous_gatefold_right,
                        gatefold_panels=previous_gatefold_panels,
                        inner_sleeves=sleeves,
                        sources=previous_sources,
                        target_scans=row.get("target_scans"),
                        manual=False,
                    )
                    return sleeves != row["inner_sleeves"]
            final_key = source_key
            gatefold: str | None = None
            gatefold_center: str | None = None
            gatefold_right: str | None = None
            gatefold_panels: Literal[2, 3] = 2
            llm_sleeves: list[str] = []
            used_llm = False
            llm_model_used: str | None = None
            llm_res_for_scans: _LLMDetectionResult | None = None
            try:
                art, back_cover, sources = await self._detect_with_sources(
                    release_id,
                    kind,
                    photos,
                    gallery_hash[-8:],
                    _vinyl_sides(release, kind),
                    tracklist_titles(details),
                    self.store.get_back_cover(release_id),
                )
                fallback_enabled = bool(
                    self.store.get_settings().get("media_art_ai_fallback", False)
                )
                if (
                    fallback_enabled
                    and self.llm_configured
                    and photos
                    and is_media_art_incomplete(
                        release,
                        art,
                        media_dir=self.media_dir,
                        pressing_override=self.store.get_pressing_override(release_id),
                    )
                ):
                    target_model = self._resolve_model(None)
                    try:
                        llm_res = await self._detect_with_llm_with_sources(
                            release,
                            kind,
                            photos,
                            gallery_hash=gallery_hash,
                            model=target_model,
                            previous_back=back_cover or previous_back,
                            details=details,
                        )
                        art = llm_res.art
                        back_cover = llm_res.back_cover
                        sources = llm_res.sources
                        gatefold = llm_res.gatefold
                        gatefold_center = llm_res.gatefold_center
                        gatefold_right = llm_res.gatefold_right
                        gatefold_panels = llm_res.gatefold_panels
                        llm_sleeves = llm_res.inner_sleeves
                        final_key = _llm_source_key(target_model, gallery_hash)
                        used_llm = True
                        llm_model_used = target_model
                        llm_res_for_scans = llm_res
                    except (LLMError, LLMNotConfiguredError, ValueError) as exc:
                        logger.warning(
                            "AI media art fallback failed for release %s (%s); keeping CV result",
                            release_id,
                            exc,
                        )
            except BaseException:
                self._remove_files(release_id, keep=previous_names)
                raise
            sleeves = (
                llm_sleeves
                if any(llm_sleeves)
                else _inner_sleeve_photos(release, details, photos, art, sources, back_cover)
            )
            now_iso = datetime.now(timezone.utc).isoformat()
            merged_scans = dict(row.get("target_scans") or {}) if row else {}
            if used_llm and llm_res_for_scans is not None and llm_model_used is not None:
                merged_scans["media"] = _make_target_scan(
                    method="llm",
                    version=LLM_VERSION,
                    gallery_hash=gallery_hash,
                    found=llm_res_for_scans.matched_sides > 0,
                    model=llm_model_used,
                    scanned_at=now_iso,
                )
                merged_scans["back_cover"] = _make_target_scan(
                    method="llm",
                    version=LLM_VERSION,
                    gallery_hash=gallery_hash,
                    found=llm_res_for_scans.back_cover_found,
                    model=llm_model_used,
                    scanned_at=now_iso,
                )
                if kind == "vinyl":
                    merged_scans["gatefold"] = _make_target_scan(
                        method="llm",
                        version=LLM_VERSION,
                        gallery_hash=gallery_hash,
                        found=llm_res_for_scans.gatefold_found,
                        model=llm_model_used,
                        scanned_at=now_iso,
                    )
                    merged_scans["inner_sleeves"] = _make_target_scan(
                        method="llm",
                        version=LLM_VERSION,
                        gallery_hash=gallery_hash,
                        found=any(sleeves),
                        model=llm_model_used,
                        scanned_at=now_iso,
                    )
            else:
                merged_scans["media"] = _make_target_scan(
                    method="cv",
                    version=DETECTOR_VERSION,
                    gallery_hash=gallery_hash,
                    found=any(n for v in art.values() for n in v),
                    scanned_at=now_iso,
                )
                if back_cover:
                    merged_scans["back_cover"] = _make_target_scan(
                        method="cv",
                        version=DETECTOR_VERSION,
                        gallery_hash=gallery_hash,
                        found=True,
                        scanned_at=now_iso,
                    )
                if kind == "vinyl" and any(sleeves):
                    merged_scans["inner_sleeves"] = _make_target_scan(
                        method="cv",
                        version=DETECTOR_VERSION,
                        gallery_hash=gallery_hash,
                        found=True,
                        scanned_at=now_iso,
                    )
            self.store.upsert_media_art(
                release_id,
                source_key=final_key,
                art=art,
                back_cover=back_cover,
                gatefold=gatefold,
                gatefold_center=gatefold_center,
                gatefold_right=gatefold_right,
                gatefold_panels=gatefold_panels,
                inner_sleeves=sleeves,
                sources=sources,
                target_scans=merged_scans,
                manual=False,
            )
            self._remove_files(release_id, keep=frozenset(n for v in art.values() for n in v if n))
            return (
                art != previous
                or any(n for v in art.values() for n in v)
                or back_cover != previous_back
                or gatefold != previous_gatefold
                or gatefold_center != previous_gatefold_center
                or gatefold_right != previous_gatefold_right
                or gatefold_panels != previous_gatefold_panels
                or sleeves != (row["inner_sleeves"] if row else [])
            )

    async def ai_scan_release(
        self,
        release: dict[str, Any],
        *,
        model: str | None = None,
        targets: Sequence[str] | None = None,
        overwrite_manual: bool = False,
        progress_cb: Callable[[str], None] | None = None,
    ) -> dict[str, Any]:
        """Run a selective Vision LLM photo scan for one release, preserving untouched targets."""
        if not self.llm_configured:
            raise LLMNotConfiguredError(LLM_NOT_CONFIGURED_DETAIL)
        release_id = int(release["release_id"])
        kind = release_media_kind(release.get("formats"))
        if kind is None:
            raise ValueError("Release has no supported physical media formats")
        active_targets = normalize_ai_targets(targets, kind=kind)
        if not active_targets:
            raise ValueError("Selected media types do not apply to this release format")
        active_set = frozenset(active_targets)
        target_model = self._resolve_model(model)
        async with self._lock:
            if progress_cb is not None:
                progress_cb("fetching_photos")
            details = await self.discogs_client.get_release(release_id)
            photos = _release_photos(details)
            gallery_hash = _gallery_hash(kind, photos)
            row = self.store.get_media_art(release_id)
            previous_art = row["art"] if row else empty_media_art()
            previous_sources = dict(row.get("sources") or {}) if row else {}
            previous_manual = bool(row.get("manual")) if row else False
            previous_back = row["back_cover"] if row else None
            previous_gatefold = row.get("gatefold") if row else None
            previous_gatefold_center = row.get("gatefold_center") if row else None
            previous_gatefold_right = row.get("gatefold_right") if row else None
            previous_gatefold_panels = (
                3 if row and row.get("gatefold_panels") == 3 else 2
            )
            previous_sleeves = list(row.get("inner_sleeves") or []) if row else []
            previous_scans = effective_target_scans(row)
            previous_names = frozenset(n for names in previous_art.values() for n in names if n)

            # Lock URLs owned by untouched targets so a partial scan never double-assigns them.
            excluded: set[str] = set()
            if "media" not in active_set:
                for fname, meta in previous_sources.items():
                    if fname in previous_names and self.file_path(release_id, fname) is not None:
                        u = discogs_image_url(meta.get("url"))
                        if u:
                            excluded.add(u)
            if "back_cover" not in active_set:
                eff_bc, _ = effective_back_cover(self.store.get_back_cover(release_id), row)
                if eff_bc:
                    excluded.add(eff_bc)
            if "gatefold" not in active_set:
                excluded.update(
                    effective_gatefold(self.store.get_gatefold_interior(release_id), row).urls()
                )
            if "inner_sleeves" not in active_set:
                for sl in release_inner_sleeves(self.store, release):
                    if sl.front:
                        excluded.add(sl.front)
                    if sl.back:
                        excluded.add(sl.back)

            if not photos:
                llm_res = _LLMDetectionResult(
                    art=empty_media_art(),
                    back_cover=None,
                    matched_sides=0,
                    back_cover_found=False,
                    sources={},
                )
            else:
                try:
                    llm_res = await self._detect_with_llm_with_sources(
                        release,
                        kind,
                        photos,
                        gallery_hash=gallery_hash,
                        model=target_model,
                        previous_back=previous_back,
                        details=details,
                        targets=active_set,
                        excluded_urls=frozenset(excluded),
                        progress_cb=progress_cb,
                    )
                except BaseException:
                    if "media" in active_set:
                        self._remove_files(release_id, keep=previous_names)
                    raise

            if "media" in active_set:
                final_art = llm_res.art
                final_sources = llm_res.sources
                final_manual = False
                final_source_key = _llm_source_key(target_model, gallery_hash)
            else:
                final_art = previous_art
                final_sources = previous_sources
                final_manual = previous_manual
                final_source_key = (
                    str(row["source_key"])
                    if row and row.get("source_key")
                    else _llm_source_key(target_model, gallery_hash)
                )

            if "back_cover" in active_set:
                if overwrite_manual:
                    self.store.clear_back_cover_override(release_id)
                final_back = llm_res.back_cover if llm_res.back_cover_found else None
            else:
                final_back = previous_back

            if "gatefold" in active_set:
                if overwrite_manual:
                    self.store.clear_gatefold_override(release_id)
                final_gatefold = llm_res.gatefold
                final_gatefold_center = llm_res.gatefold_center
                final_gatefold_right = llm_res.gatefold_right
                final_gatefold_panels = llm_res.gatefold_panels
            else:
                final_gatefold = previous_gatefold
                final_gatefold_center = previous_gatefold_center
                final_gatefold_right = previous_gatefold_right
                final_gatefold_panels = previous_gatefold_panels

            if "inner_sleeves" in active_set:
                if overwrite_manual:
                    self.store.clear_inner_sleeve_overrides(release_id)
                if any(llm_res.inner_sleeves):
                    final_sleeves = llm_res.inner_sleeves
                elif any(n for v in final_art.values() for n in v) and photos:
                    heuristic = _inner_sleeve_photos(
                        release, details, photos, final_art, final_sources, final_back
                    )
                    final_sleeves = [u if u not in excluded else "" for u in heuristic]
                    if not any(final_sleeves):
                        final_sleeves = []
                else:
                    final_sleeves = []
            else:
                final_sleeves = previous_sleeves

            now_iso = datetime.now(timezone.utc).isoformat()
            merged_scans = dict(previous_scans)
            if "media" in active_set:
                merged_scans["media"] = _make_target_scan(
                    method="llm",
                    version=LLM_VERSION,
                    gallery_hash=gallery_hash,
                    found=llm_res.matched_sides > 0,
                    model=target_model,
                    scanned_at=now_iso,
                )
            if "back_cover" in active_set:
                merged_scans["back_cover"] = _make_target_scan(
                    method="llm",
                    version=LLM_VERSION,
                    gallery_hash=gallery_hash,
                    found=llm_res.back_cover_found,
                    model=target_model,
                    scanned_at=now_iso,
                )
            if "gatefold" in active_set:
                merged_scans["gatefold"] = _make_target_scan(
                    method="llm",
                    version=LLM_VERSION,
                    gallery_hash=gallery_hash,
                    found=llm_res.gatefold_found,
                    model=target_model,
                    scanned_at=now_iso,
                )
            if "inner_sleeves" in active_set:
                merged_scans["inner_sleeves"] = _make_target_scan(
                    method="llm",
                    version=LLM_VERSION,
                    gallery_hash=gallery_hash,
                    found=any(final_sleeves),
                    model=target_model,
                    scanned_at=now_iso,
                )

            self.store.upsert_media_art(
                release_id,
                source_key=final_source_key,
                art=final_art,
                back_cover=final_back,
                gatefold=final_gatefold,
                gatefold_center=final_gatefold_center,
                gatefold_right=final_gatefold_right,
                gatefold_panels=final_gatefold_panels,
                inner_sleeves=final_sleeves,
                sources=final_sources,
                target_scans=merged_scans,
                manual=final_manual,
            )
            if "media" in active_set:
                if kind == "vinyl":
                    self._clear_legacy_pressing_side_images(release_id, None)
                self.store.set_media_art_hidden(release_id, False)
                self._remove_files(
                    release_id, keep=frozenset(n for v in final_art.values() for n in v if n)
                )
        self._notify()
        updated_row = self.store.get_media_art(release_id)
        urls, hidden = release_media_art_state(self.store, release_id, media_dir=self.media_dir)
        back_pick = self.store.get_back_cover(release_id)
        gf_pick = self.store.get_gatefold_interior(release_id)
        inner_picks = self.store.list_inner_sleeve_picks(release_id).get(release_id, {})
        pressing_override = self.store.get_pressing_override(release_id)
        effective_bc, bc_auto = effective_back_cover(back_pick, updated_row)
        eff_gf = effective_gatefold(gf_pick, updated_row)
        target_statuses = describe_release_ai_targets(
            release,
            updated_row,
            back_pick=back_pick,
            gatefold_pick=gf_pick,
            inner_picks=inner_picks,
            pressing_override=pressing_override,
            media_dir=self.media_dir,
        )
        return {
            "release_id": release_id,
            "inner_sleeves": [s.model_dump() for s in release_inner_sleeves(self.store, release)],
            "media_art": urls,
            "media_art_hidden": hidden,
            "back_cover_image": effective_bc,
            "back_cover_automatic": bc_auto,
            "gatefold_image": eff_gf.image,
            "gatefold_center_image": eff_gf.center_image,
            "gatefold_right_image": eff_gf.right_image,
            "gatefold_panels": eff_gf.panel_count,
            "gatefold_automatic": eff_gf.automatic,
            "model_used": target_model,
            "matched_sides": llm_res.matched_sides,
            "back_cover_found": llm_res.back_cover_found if "back_cover" in active_set else False,
            "gatefold_found": llm_res.gatefold_found if "gatefold" in active_set else False,
            "inner_sleeves_found": (
                sum(1 for u in final_sleeves if u) if "inner_sleeves" in active_set else 0
            ),
            "scanned_targets": list(active_targets),
            "gallery_photo_count": len(photos),
            "media_art_targets": target_statuses,
        }

    def _prune_release_ai_jobs(self) -> None:
        now = time.monotonic()
        expired = [
            rid
            for rid, job in self._release_ai_jobs.items()
            if job.state != "running"
            and (job.task is None or job.task.done())
            and (now - job.updated_monotonic) > _RELEASE_AI_JOB_TTL_SECONDS
        ]
        for rid in expired:
            self._release_ai_jobs.pop(rid, None)
        if len(self._release_ai_jobs) > _MAX_RELEASE_AI_JOBS:
            evictable = sorted(
                (
                    (job.updated_monotonic, rid)
                    for rid, job in self._release_ai_jobs.items()
                    if job.state != "running" and (job.task is None or job.task.done())
                ),
                key=lambda item: item[0],
            )
            excess = len(self._release_ai_jobs) - _MAX_RELEASE_AI_JOBS
            for _ts, rid in evictable[:excess]:
                self._release_ai_jobs.pop(rid, None)

    @staticmethod
    def _serialize_release_ai_job(
        release_id: int, job: _ReleaseAIScanJob | None
    ) -> dict[str, Any]:
        if job is None:
            return {
                "release_id": release_id,
                "state": "idle",
                "phase": "idle",
                "model": None,
                "targets": [],
                "started_at": None,
                "finished_at": None,
                "error": None,
                "result": None,
            }
        return {
            "release_id": job.release_id,
            "state": job.state,
            "phase": job.phase,
            "model": job.model,
            "targets": list(job.targets),
            "started_at": job.started_at,
            "finished_at": job.finished_at,
            "error": job.error,
            "result": job.result,
        }

    def start_ai_scan_release(
        self,
        release: dict[str, Any],
        *,
        model: str | None = None,
        targets: Sequence[str] | None = None,
        overwrite_manual: bool = False,
    ) -> dict[str, Any]:
        """Start (or return in-flight) non-blocking Vision AI photo scan for one release."""
        if not self.llm_configured:
            raise LLMNotConfiguredError(LLM_NOT_CONFIGURED_DETAIL)
        release_id = int(release["release_id"])
        kind = release_media_kind(release.get("formats"))
        if kind is None:
            raise ValueError("Release has no supported physical media formats")
        active_targets = normalize_ai_targets(targets, kind=kind)
        if not active_targets:
            raise ValueError("Selected media types do not apply to this release format")
        target_model = self._resolve_model(model)

        self._prune_release_ai_jobs()
        existing = self._release_ai_jobs.get(release_id)
        if (
            existing is not None
            and existing.state == "running"
            and existing.task is not None
            and not existing.task.done()
        ):
            return self._serialize_release_ai_job(release_id, existing)

        now_iso = datetime.now(timezone.utc).isoformat()
        job = _ReleaseAIScanJob(
            release_id=release_id,
            state="running",
            phase="fetching_photos",
            model=target_model,
            targets=list(active_targets),
            started_at=now_iso,
            finished_at=None,
            error=None,
            result=None,
        )
        self._release_ai_jobs[release_id] = job

        def _on_phase(phase: str) -> None:
            if job.state == "running" and phase in (
                "fetching_photos",
                "analyzing",
                "cropping",
            ):
                job.phase = phase  # type: ignore[assignment]
                job.updated_monotonic = time.monotonic()

        async def _runner() -> None:
            try:
                res = await self.ai_scan_release(
                    release,
                    model=target_model,
                    targets=active_targets,
                    overwrite_manual=overwrite_manual,
                    progress_cb=_on_phase,
                )
                job.result = res
                job.state = "done"
                job.phase = "done"
                job.error = None
            except asyncio.CancelledError:
                job.state = "error"
                job.phase = "error"
                job.error = "AI photo scan was cancelled"
                raise
            except (
                LLMNotConfiguredError,
                LLMError,
                DiscogsError,
                MediaArtFetchError,
                ValueError,
            ) as exc:
                job.state = "error"
                job.phase = "error"
                job.error = str(exc) or "AI photo scan failed"
            except Exception as exc:
                logger.exception("Async AI photo scan failed for release %s", release_id)
                job.state = "error"
                job.phase = "error"
                job.error = str(exc) or "AI photo scan failed"
            finally:
                job.finished_at = datetime.now(timezone.utc).isoformat()
                job.updated_monotonic = time.monotonic()

        loop = asyncio.get_running_loop()
        job.task = loop.create_task(_runner())
        return self._serialize_release_ai_job(release_id, job)

    def get_ai_scan_release_status(self, release_id: int) -> dict[str, Any]:
        """Return current async AI photo scan job state for a single release."""
        self._prune_release_ai_jobs()
        return self._serialize_release_ai_job(release_id, self._release_ai_jobs.get(release_id))

    def _clear_legacy_pressing_side_images(
        self,
        release_id: int,
        slots: Sequence[int] | None = None,
    ) -> bool:
        """Clear legacy pressing_override side URLs shadowed by updated media_art slots."""
        override = self.store.get_pressing_override(release_id)
        raw_discs = (override or {}).get("discs") or []
        if not override or not raw_discs:
            return False
        updated_discs = [dict(d) if isinstance(d, dict) else d for d in raw_discs]
        changed = False
        if slots is None:
            for disc in updated_discs:
                if not isinstance(disc, dict):
                    continue
                for side_key in ("front_image", "back_image"):
                    if disc.get(side_key) is not None:
                        disc[side_key] = None
                        changed = True
        else:
            for slot in slots:
                d_idx = slot // 2
                if not (0 <= d_idx < len(updated_discs)):
                    continue
                disc = updated_discs[d_idx]
                if not isinstance(disc, dict):
                    continue
                side_key = "front_image" if slot % 2 == 0 else "back_image"
                if disc.get(side_key) is not None:
                    disc[side_key] = None
                    changed = True
        if changed:
            self.store.upsert_pressing_override(
                release_id, override.get("packaging"), updated_discs
            )
        return changed

    def _slot_definitions(
        self,
        release: dict[str, Any],
        row: dict[str, Any] | None,
    ) -> list[tuple[int, str, str]]:
        """Expected (slot_idx, display_label, active_category) entries for a release."""
        release_id = int(release["release_id"])
        kind = release_media_kind(release.get("formats"))
        if kind is None:
            return []
        override = self.store.get_pressing_override(release_id) if kind == "vinyl" else None
        discs = describe_release_discs(
            release.get("formats"), kind, pressing_override=override
        )
        if not discs:
            return []
        if kind == "optical":
            return [(idx, f"Disc {d['disc']}", "discs") for idx, d in enumerate(discs)]
        if kind == "cassette":
            out: list[tuple[int, str, str]] = []
            for d_idx, d in enumerate(discs):
                for s_off in range(2):
                    slot = d_idx * 2 + s_off
                    side = side_letter(slot)
                    out.append((slot, f"Tape {d['disc']} · Side {side}", "shells"))
            return out
        # Map vinyl slots strictly by effective picture-disc mode; both pools stay intact on disk.
        out = []
        for d_idx, d in enumerate(discs):
            cat = "discs" if d.get("is_picture_disc") else "labels"
            for s_off in range(2):
                slot = d_idx * 2 + s_off
                side = side_letter(slot)
                out.append((slot, f"LP {d['disc']} · Side {side}", cat))
        return out

    def get_media_art_slots(self, release: dict[str, Any]) -> dict[str, Any]:
        """Return physical slots followed by spare artwork available for selection."""
        release_id = int(release["release_id"])
        row = self.store.get_media_art(release_id)
        art = (row or {}).get("art") or {}
        sources = (row or {}).get("sources") or {}
        version = _media_art_version(row) if row else "1"
        slots: list[dict[str, Any]] = []
        definitions = self._slot_definitions(release, row)
        expected = len(definitions)
        # Both vinyl pools use overall side indices, even on mixed picture/standard sets.
        categories = {category for _, _, category in definitions}
        for category in MEDIA_ART_KEYS:
            if category in categories:
                definitions.extend(
                    (i, "", category) for i in range(expected, len(art.get(category) or []))
                )
        for slot_idx, label, category in definitions:
            entries = art.get(category) or []
            raw_name = entries[slot_idx] if slot_idx < len(entries) else ""
            fname = (
                raw_name
                if isinstance(raw_name, str)
                and raw_name
                and self.file_path(release_id, raw_name) is not None
                else None
            )
            unused = slot_idx >= expected
            if unused and not fname:
                continue
            url = (
                f"/api/covers/{release_id}/media-art/{fname}?v={version}"
                if fname is not None
                else None
            )
            meta = sources.get(fname) if fname and isinstance(sources.get(fname), dict) else None
            slots.append(
                {
                    "slot": slot_idx,
                    "label": f"Unused {len(slots) - expected + 1}" if unused else label,
                    "category": category,
                    "unused": unused,
                    "filename": fname,
                    "url": url,
                    "source_url": str(meta["url"])
                    if meta and isinstance(meta.get("url"), str)
                    else None,
                    "cx": float(meta["cx"])
                    if meta and isinstance(meta.get("cx"), (int, float))
                    and not isinstance(meta.get("cx"), bool)
                    else None,
                    "cy": float(meta["cy"])
                    if meta and isinstance(meta.get("cy"), (int, float))
                    and not isinstance(meta.get("cy"), bool)
                    else None,
                    "r": float(meta["r"])
                    if meta and isinstance(meta.get("r"), (int, float))
                    and not isinstance(meta.get("r"), bool)
                    else None,
                    "kind": str(meta["kind"])
                    if meta and isinstance(meta.get("kind"), str)
                    else None,
                }
            )
        urls, hidden = release_media_art_state(self.store, release_id, media_dir=self.media_dir)
        return {
            "release_id": release_id,
            "media_art": urls,
            "media_art_hidden": hidden,
            "manual": bool(row.get("manual")) if row else False,
            "slots": slots,
        }

    def _bumped_manual_source_key(self, row: dict[str, Any] | None, tag: str) -> str:
        raw_key = str(row.get("source_key") or "") if row else ""
        base_key = _MANUAL_SUFFIX_RE.sub("", raw_key)
        if not base_key:
            base_key = f"{DETECTOR_VERSION}:local"
        return f"{base_key}:manual:{tag}"

    async def assign_media_art(
        self, release: dict[str, Any], *, category: str, slot: int, image: str | None
    ) -> dict[str, Any]:
        """Update one physical position without moving artwork off another side."""
        if category not in MEDIA_ART_KEYS or image == "":
            raise ValueError("Invalid artwork selection")
        if image is not None and discogs_image_url(image):
            return await self._save_photo(release, category, slot, image, circle=None)
        async with self._lock:
            self._write_slot(release, category, slot, image or "", preserve=True)
        self._notify()
        return self.get_media_art_slots(release)

    async def apply_manual_crop(
        self,
        release: dict[str, Any],
        *,
        category: str,
        slot: int,
        source_url: str,
        cx: float,
        cy: float,
        r: float,
    ) -> dict[str, Any]:
        """Download a Discogs photo, apply a manual circular crop, and save it to a slot."""
        if category not in MEDIA_ART_KEYS:
            raise ValueError(f"Invalid media art category: {category}")
        if isinstance(slot, bool) or not isinstance(slot, int) or not (0 <= slot < 2 * MAX_DISCS):
            raise ValueError(f"Slot index out of range: {slot}")
        clean_url = discogs_image_url(source_url)
        if not clean_url:
            raise ValueError("Only public Discogs image URLs are allowed")
        return await self._save_photo(
            release, category, slot, clean_url, circle=_validate_manual_circle(cx, cy, r)
        )

    async def _save_photo(
        self,
        release: dict[str, Any],
        category: str,
        slot: int,
        clean_url: str,
        circle: tuple[float, float, float] | None,
    ) -> dict[str, Any]:
        client = self._http_client or httpx.AsyncClient(
            timeout=15.0,
            headers={"User-Agent": self._user_agent},
            follow_redirects=False,
        )
        try:
            raw = await self._fetch(client, clean_url)
        finally:
            if self._http_client is None:
                await client.aclose()
        if not raw:
            raise MediaArtFetchError("Could not download Discogs photo")

        try:
            if circle is None:
                cropped, coords = await asyncio.to_thread(_fit_selected_photo, raw, category)
            else:
                cropped = await asyncio.to_thread(crop_manual_circle, raw, *circle)
                coords = circle
        except (OSError, Image.DecompressionBombError) as exc:
            raise ValueError("Could not decode source image") from exc

        release_kind = release_media_kind(release.get("formats"))
        kind_str = (
            "round_label_closeup"
            if category == "labels"
            else (
                "cassette_shell"
                if category == "shells"
                else ("picture_disc" if release_kind == "vinyl" else "optical_disc")
            )
        )

        async with self._lock:
            self._write_slot(
                release, category, slot, "", preserve=circle is None,
                photo=(cropped, _circle_source_entry(clean_url, coords, kind_str)),
            )
        self._notify()
        return self.get_media_art_slots(release)

    def _write_slot(
        self,
        release: dict[str, Any],
        category: str,
        slot: int,
        filename: str,
        *,
        preserve: bool,
        photo: tuple[bytes, dict[str, Any]] | None = None,
    ) -> None:
        release_id = int(release["release_id"])
        row = self.store.get_media_art(release_id) or {}
        art = row.get("art") or empty_media_art()
        names = art[category]
        sources = row.get("sources") or {}
        if preserve:
            positions = self._slot_definitions(release, row)
            if not any(i == slot and cat == category for i, _, cat in positions):
                raise ValueError("This artwork position is no longer available")
            if photo:
                # Reusing a gallery photo shouldn't create a fresh spare on every click.
                for name in names:
                    if sources.get(name) == photo[1] and self.file_path(release_id, name):
                        filename, photo = name, None
                        break
            if filename and (filename not in names or not self.file_path(release_id, filename)):
                raise ValueError("This artwork is no longer available")
            # Only the tail is a pool. Keep physical gaps and allow two sides to
            # reference the same crop, even if it has no original source URL.
            count = len(positions)
            names.extend([""] * (count - len(names)))
            previous, names[slot] = names[slot], filename
            spares = dict.fromkeys([*names[count:], previous])
            active = set(names[:count])
            names[count:] = [n for n in spares if n and n not in active]
            if len(names) > 2 * MAX_DISCS:
                raise ValueError("No space left for the displaced artwork")
        tag = hashlib.sha256(
            f"{release_id}:{category}:{slot}:{time.time_ns()}".encode("utf-8")
        ).hexdigest()[:8]
        if photo:
            raw, meta = photo
            filename = self._save(release_id, _CATEGORY_PREFIX[category], slot, raw, tag)
            names.extend([""] * (slot + 1 - len(names)))
            names[slot] = filename
            sources[filename] = meta
        keep = frozenset(n for entries in art.values() for n in entries if n)
        self.store.upsert_media_art(
            release_id,
            source_key=self._bumped_manual_source_key(row, tag),
            art=art,
            back_cover=row.get("back_cover"),
            gatefold=row.get("gatefold"),
            gatefold_center=row.get("gatefold_center"),
            gatefold_right=row.get("gatefold_right"),
            gatefold_panels=row.get("gatefold_panels", 2),
            inner_sleeves=row.get("inner_sleeves"),
            sources={k: v for k, v in sources.items() if k in keep},
            target_scans=row.get("target_scans"),
            manual=True,
        )
        if not preserve:
            self._remove_files(release_id, keep=keep)
        if release_media_kind(release.get("formats")) == "vinyl" and category in (
            "discs",
            "labels",
        ):
            self._clear_legacy_pressing_side_images(release_id, [slot])

    def reorder_media_art(
        self,
        release: dict[str, Any],
        *,
        category: str,
        order: list[int | None],
    ) -> dict[str, Any]:
        """Reorder or clear slots in one media art category while keeping provenance intact."""
        if category not in MEDIA_ART_KEYS:
            raise ValueError(f"Invalid media art category: {category}")
        if len(order) > 2 * MAX_DISCS:
            raise ValueError("Too many slot entries")
        release_id = int(release["release_id"])
        row = self.store.get_media_art(release_id)
        art: dict[str, list[str]] = {
            k: list((row["art"].get(k) if row else None) or []) for k in MEDIA_ART_KEYS
        }
        old_list = art[category]
        expected_slots = len(self._slot_definitions(release, row))
        max_idx = max(len(old_list), expected_slots)
        seen: set[int] = set()
        new_list: list[str] = []
        for idx in order:
            if idx is None:
                new_list.append("")
                continue
            if isinstance(idx, bool) or not isinstance(idx, int):
                raise ValueError("Order entries must be integers or null")
            if idx < 0 or idx >= max_idx:
                raise ValueError(f"Slot index {idx} is out of bounds")
            if idx in seen:
                raise ValueError(f"Duplicate slot index {idx}")
            seen.add(idx)
            new_list.append(old_list[idx] if idx < len(old_list) else "")
        art[category] = new_list if any(new_list) else []
        keep = frozenset(n for names in art.values() for n in names if n)
        old_sources = (row.get("sources") or {}) if row else {}
        sources: dict[str, dict[str, Any]] = {
            k: v for k, v in old_sources.items() if k in keep
        }
        tag = hashlib.sha256(
            f"{release_id}:order:{category}:{time.time_ns()}".encode("utf-8")
        ).hexdigest()[:8]
        new_source_key = self._bumped_manual_source_key(row, tag)
        previous_back = row["back_cover"] if row else None
        self.store.upsert_media_art(
            release_id,
            source_key=new_source_key,
            art=art,
            back_cover=previous_back,
            gatefold=(row or {}).get("gatefold"),
            gatefold_center=(row or {}).get("gatefold_center"),
            gatefold_right=(row or {}).get("gatefold_right"),
            gatefold_panels=(row or {}).get("gatefold_panels", 2),
            inner_sleeves=(row or {}).get("inner_sleeves"),
            sources=sources,
            target_scans=(row or {}).get("target_scans"),
            manual=True,
        )
        self._remove_files(release_id, keep=keep)
        self._notify()
        return self.get_media_art_slots(release)

    async def rescan_release(self, release: dict[str, Any]) -> dict[str, Any]:
        """Force a fresh local CV detection for one release, recording full sources provenance."""
        release_id = int(release["release_id"])
        kind = release_media_kind(release.get("formats"))
        if kind is None:
            raise ValueError("Release has no supported physical media formats")
        async with self._lock:
            details = await self.discogs_client.get_release(release_id)
            photos = _release_photos(details)
            gallery_hash = _gallery_hash(kind, photos)
            source_key = f"{DETECTOR_VERSION}:{gallery_hash}"
            tag = hashlib.sha256(
                f"{gallery_hash}:cv:{time.time_ns()}".encode("utf-8")
            ).hexdigest()[:8]
            row = self.store.get_media_art(release_id)
            previous = row["art"] if row else empty_media_art()
            previous_back = row["back_cover"] if row else None
            previous_names = frozenset(n for names in previous.values() for n in names if n)
            back_urls = {p.url for p in photos if _back_cover_shaped(p, kind)}
            try:
                art, back_cover, sources = await self._detect_with_sources(
                    release_id,
                    kind,
                    photos,
                    tag,
                    _vinyl_sides(release, kind),
                    tracklist_titles(details),
                    self.store.get_back_cover(release_id),
                )
            except BaseException:
                self._remove_files(release_id, keep=previous_names)
                raise
            cropped = {s.get("url") for s in sources.values()}
            final_back = (
                back_cover
                if back_cover is not None
                else (
                    previous_back
                    if previous_back in back_urls and previous_back not in cropped
                    else None
                )
            )
            final_sleeves = _inner_sleeve_photos(
                release, details, photos, art, sources, final_back
            )
            merged_scans = dict(effective_target_scans(row))
            now_iso = datetime.now(timezone.utc).isoformat()
            merged_scans["media"] = _make_target_scan(
                method="cv",
                version=DETECTOR_VERSION,
                gallery_hash=gallery_hash,
                found=any(n for v in art.values() for n in v),
                scanned_at=now_iso,
            )
            if final_back:
                merged_scans["back_cover"] = _make_target_scan(
                    method="cv",
                    version=DETECTOR_VERSION,
                    gallery_hash=gallery_hash,
                    found=True,
                    scanned_at=now_iso,
                )
            elif "back_cover" in merged_scans and merged_scans["back_cover"].get("method") == "cv":
                merged_scans.pop("back_cover", None)
            if kind == "vinyl" and any(final_sleeves):
                merged_scans["inner_sleeves"] = _make_target_scan(
                    method="cv",
                    version=DETECTOR_VERSION,
                    gallery_hash=gallery_hash,
                    found=True,
                    scanned_at=now_iso,
                )
            self.store.upsert_media_art(
                release_id,
                source_key=source_key,
                art=art,
                back_cover=final_back,
                gatefold=(row or {}).get("gatefold"),
                gatefold_center=(row or {}).get("gatefold_center"),
                gatefold_right=(row or {}).get("gatefold_right"),
                gatefold_panels=(row or {}).get("gatefold_panels", 2),
                inner_sleeves=final_sleeves,
                sources=sources,
                target_scans=merged_scans,
                manual=False,
            )
            self._remove_files(
                release_id, keep=frozenset(n for v in art.values() for n in v if n)
            )
        self._notify()
        return self.get_media_art_slots(release)

    async def _find_missed_back_cover(self, release: dict[str, Any]) -> bool:
        """Looks for the back cover again, leaving the cached art as it is; True when found."""
        release_id = int(release["release_id"])
        kind = release_media_kind(release.get("formats"))
        if kind is None:
            return False
        async with self._lock:
            details = await self.discogs_client.get_release(release_id)
            photos = _release_photos(details)
            client = self._http_client or httpx.AsyncClient(
                timeout=15.0,
                headers={"User-Agent": self._user_agent},
                follow_redirects=False,
            )
            try:
                sleeves: list[_Photo] = []
                for photo in photos:
                    if len(sleeves) >= MAX_BACK_COVER_CHECKS:
                        break
                    if not _back_cover_shaped(photo, kind):
                        continue
                    try:
                        if not await self._is_media_photo(client, photo, kind):
                            sleeves.append(photo)
                    except (OSError, ValueError, Image.DecompressionBombError) as exc:
                        logger.info("Skipping unreadable Discogs photo %s: %s", photo.url, exc)
                back_cover = await self._find_back_cover(
                    client, photos, sleeves, kind, tracklist_titles(details)
                )
            finally:
                if self._http_client is None:
                    await client.aclose()
            row = self.store.get_media_art(release_id)
            if back_cover is None or row is None or row["back_cover"]:
                return False
            # The cached art is kept, so a photo it crops as a disc or label can't be the back.
            if back_cover in {s.get("url") for s in (row.get("sources") or {}).values()}:
                return False
            self.store.upsert_media_art(
                release_id,
                source_key=row["source_key"],
                art=row["art"],
                back_cover=back_cover,
                gatefold=row.get("gatefold"),
                gatefold_center=row.get("gatefold_center"),
                gatefold_right=row.get("gatefold_right"),
                gatefold_panels=row.get("gatefold_panels", 2),
                inner_sleeves=row["inner_sleeves"],
                sources=row["sources"],
                target_scans=row.get("target_scans"),
                manual=row["manual"],
            )
        return True

    async def ai_autofit_circle(
        self,
        release: dict[str, Any],
        *,
        source_url: str,
        target: str = "label",
        model: str | None = None,
    ) -> dict[str, Any]:
        """Run a non-destructive 1-pass Vision LLM circle autofit + constrained edge snap."""
        if not self.llm_configured or self.llm_client is None:
            raise LLMNotConfiguredError(LLM_NOT_CONFIGURED_DETAIL)
        if target not in ("label", "disc"):
            raise ValueError(f"Unsupported autofit target: {target}")
        clean_url = discogs_image_url(source_url)
        if not clean_url:
            raise ValueError("Only public Discogs image URLs are allowed")
        target_model = self._resolve_model(model)

        client = self._http_client or httpx.AsyncClient(
            timeout=15.0,
            headers={"User-Agent": self._user_agent},
            follow_redirects=False,
        )
        try:
            raw = await self._fetch(client, clean_url)
        finally:
            if self._http_client is None:
                await client.aclose()
        if not raw:
            raise MediaArtFetchError("Could not download Discogs photo")

        try:
            thumb_jpeg, fw, fh = await asyncio.to_thread(
                encode_autofit_jpeg, raw, 512, 85
            )
        except (OSError, Image.DecompressionBombError) as exc:
            raise ValueError("Could not decode source image") from exc

        prompt = build_circle_autofit_prompt(target)
        b64 = base64.b64encode(thumb_jpeg).decode("ascii")
        parsed, _usage = await self.llm_client.chat_json(
            [
                {
                    "role": "user",
                    "content": [
                        {"type": "text", "text": prompt},
                        {
                            "type": "image_url",
                            "image_url": {"url": f"data:image/jpeg;base64,{b64}"},
                        },
                    ],
                }
            ],
            model=target_model,
            max_tokens=300,
            temperature=0.0,
        )
        raw_cx, raw_cy, raw_r, confidence, note = parse_circle_autofit_box(parsed, fw, fh)
        snap = await asyncio.to_thread(snap_circle_to_edge, raw, raw_cx, raw_cy, raw_r)
        return {
            "source_url": clean_url,
            "target": target,
            "model_used": target_model,
            "model_short_label": format_media_art_model_short_label(target_model),
            "raw": {"cx": raw_cx, "cy": raw_cy, "r": raw_r},
            "snapped": (
                {"cx": snap["cx"], "cy": snap["cy"], "r": snap["r"]}
                if snap["snapped"]
                else None
            ),
            "recommended": "snapped" if snap["snapped"] else "raw",
            "edge_coverage": snap["cov"],
            "confidence": confidence,
            "note": note,
        }

    async def ai_autofit_release(
        self,
        release: dict[str, Any],
        *,
        model: str | None = None,
    ) -> dict[str, Any]:
        """Recalibrate all circular media art slots for a release in one bounded-parallel pass."""
        if not self.llm_configured or self.llm_client is None:
            raise LLMNotConfiguredError(LLM_NOT_CONFIGURED_DETAIL)
        target_model = self._resolve_model(model)
        short_label = format_media_art_model_short_label(target_model)
        release_id = int(release["release_id"])
        release_kind = release_media_kind(release.get("formats"))

        def _circular_targets(state: dict[str, Any]) -> list[dict[str, Any]]:
            return [
                s
                for s in state["slots"]
                if s["category"] in ("labels", "discs")
                and not s["unused"]
                and isinstance(s.get("source_url"), str)
                and s["source_url"]
            ]

        slots_state = self.get_media_art_slots(release)
        targets = _circular_targets(slots_state)
        if not targets and not any(s["unused"] for s in slots_state["slots"]):
            # Recover legacy provenance, but never rescan over crops parked in unused slots.
            row = self.store.get_media_art(release_id)
            if row and parse_source_key(row["source_key"])[1] is not None:
                if getattr(self.discogs_client, "is_configured", False):
                    await self.ai_scan_release(release, model=target_model)
            elif getattr(self.discogs_client, "is_configured", False) and release_kind is not None:
                await self.rescan_release(release)
            slots_state = self.get_media_art_slots(release)
            targets = _circular_targets(slots_state)
        if not targets:
            return {
                **slots_state,
                "recalibrated": 0,
                "skipped": 0,
                "model_used": target_model,
                "model_short_label": short_label,
            }

        client = self._http_client or httpx.AsyncClient(
            timeout=15.0,
            headers={"User-Agent": self._user_agent},
            follow_redirects=False,
        )
        raw_tasks: dict[str, asyncio.Task[bytes | None]] = {}
        fetch_lock = asyncio.Lock()
        sem = asyncio.Semaphore(4)

        async def _get_raw(url: str) -> bytes | None:
            async with fetch_lock:
                task = raw_tasks.get(url)
                if task is None:
                    task = asyncio.create_task(self._fetch(client, url))
                    raw_tasks[url] = task
            return await task

        async def _process_slot(
            slot_info: dict[str, Any],
        ) -> tuple[int, str, str, float, float, float, str, bytes] | None:
            slot_idx = int(slot_info["slot"])
            category = str(slot_info["category"])
            clean_url = discogs_image_url(slot_info.get("source_url"))
            if not clean_url:
                return None
            target = "disc" if category == "discs" else "label"
            async with sem:
                try:
                    raw = await _get_raw(clean_url)
                    if not raw:
                        raise MediaArtFetchError(f"Could not download {clean_url}")
                    thumb_jpeg, fw, fh = await asyncio.to_thread(
                        encode_autofit_jpeg, raw, 512, 85
                    )
                    prompt = build_circle_autofit_prompt(target)
                    b64 = base64.b64encode(thumb_jpeg).decode("ascii")
                    parsed, _usage = await self.llm_client.chat_json(
                        [
                            {
                                "role": "user",
                                "content": [
                                    {"type": "text", "text": prompt},
                                    {
                                        "type": "image_url",
                                        "image_url": {"url": f"data:image/jpeg;base64,{b64}"},
                                    },
                                ],
                            }
                        ],
                        model=target_model,
                        max_tokens=300,
                        temperature=0.0,
                    )
                    raw_cx, raw_cy, raw_r, _conf, _note = parse_circle_autofit_box(parsed, fw, fh)
                    snap = await asyncio.to_thread(
                        snap_circle_to_edge, raw, raw_cx, raw_cy, raw_r, min_cov=0.55
                    )
                    if snap["snapped"]:
                        cx_f, cy_f, r_f = snap["cx"], snap["cy"], snap["r"]
                    else:
                        cx_f, cy_f, r_f = raw_cx, raw_cy, raw_r
                    cropped = await asyncio.to_thread(crop_manual_circle, raw, cx_f, cy_f, r_f)
                    kind_str = (
                        "round_label_closeup"
                        if category == "labels"
                        else ("picture_disc" if release_kind == "vinyl" else "optical_disc")
                    )
                    return (slot_idx, category, clean_url, cx_f, cy_f, r_f, kind_str, cropped)
                except (
                    ValueError,
                    LLMError,
                    MediaArtFetchError,
                    OSError,
                    Image.DecompressionBombError,
                ) as exc:
                    logger.warning(
                        "AI auto-crop skipped release %s %s slot %s: %s",
                        release_id,
                        category,
                        slot_idx,
                        exc,
                    )
                    return None

        try:
            results = await asyncio.gather(*(_process_slot(s) for s in targets))
        finally:
            if self._http_client is None:
                await client.aclose()

        succeeded = [r for r in results if r is not None]
        skipped = len(targets) - len(succeeded)
        if not succeeded:
            return {
                **self.get_media_art_slots(release),
                "recalibrated": 0,
                "skipped": skipped,
                "model_used": target_model,
                "model_short_label": short_label,
            }

        batch_tag = hashlib.sha256(
            f"{release_id}:autofit-all:{target_model}:{time.time_ns()}".encode("utf-8")
        ).hexdigest()[:8]
        async with self._lock:
            row = self.store.get_media_art(release_id)
            previous_back = row["back_cover"] if row else None
            art: dict[str, list[str]] = {
                k: list((row["art"].get(k) if row else None) or []) for k in MEDIA_ART_KEYS
            }
            new_sources_map: dict[str, dict[str, Any]] = {}
            for slot_idx, category, clean_url, cx_f, cy_f, r_f, kind_str, cropped in succeeded:
                slot_tag = hashlib.sha256(
                    f"{batch_tag}:{category}:{slot_idx}".encode("utf-8")
                ).hexdigest()[:8]
                fname = self._save(
                    release_id, _CATEGORY_PREFIX[category], slot_idx, cropped, slot_tag
                )
                if len(art[category]) <= slot_idx:
                    art[category].extend([""] * (slot_idx + 1 - len(art[category])))
                art[category][slot_idx] = fname
                new_sources_map[fname] = _circle_source_entry(
                    clean_url, (cx_f, cy_f, r_f), kind_str
                )

            keep = frozenset(n for names in art.values() for n in names if n)
            old_sources = (row.get("sources") or {}) if row else {}
            sources: dict[str, dict[str, Any]] = {
                k: v for k, v in old_sources.items() if k in keep
            }
            sources.update(new_sources_map)
            new_source_key = self._bumped_manual_source_key(row, batch_tag)
            self.store.upsert_media_art(
                release_id,
                source_key=new_source_key,
                art=art,
                back_cover=previous_back,
                gatefold=(row or {}).get("gatefold"),
                gatefold_center=(row or {}).get("gatefold_center"),
                gatefold_right=(row or {}).get("gatefold_right"),
                gatefold_panels=(row or {}).get("gatefold_panels", 2),
                inner_sleeves=(row or {}).get("inner_sleeves"),
                sources=sources,
                target_scans=(row or {}).get("target_scans"),
                manual=True,
            )
            self._remove_files(release_id, keep=keep)

        self._notify()
        return {
            **self.get_media_art_slots(release),
            "recalibrated": len(succeeded),
            "skipped": skipped,
            "model_used": target_model,
            "model_short_label": short_label,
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
            for release_id in set(self.store.list_media_triage_dismissals()) - current:
                self.store.delete_media_triage_dismissals(release_id)
            seen: set[int] = set()
            scanned: set[int] = set()
            pending = 0
            finished = False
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
                scanned.add(release_id)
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
            else:
                finished = True
            if pending:
                self._notify()
            if finished and not self._rerun:
                changed += await self._recheck_back_covers(releases, scanned)
            if not self._rerun:
                return changed

    async def _recheck_back_covers(self, releases: list[dict[str, Any]], scanned: set[int]) -> int:
        """Gives releases scanned without finding a back cover one more look; how many it found.

        Runs once per BACK_COVER_RECHECK. Owner picks and AI scans are left alone, as are the
        releases this backfill has just scanned.
        """
        if self.store.get_raw_setting(BACK_COVER_RECHECK_SETTING) == BACK_COVER_RECHECK:
            return 0
        cached = self.store.list_media_art()
        picked = self.store.list_back_covers()
        seen = set(scanned)
        found = 0
        try:
            for rel in releases:
                release_id = int(rel["release_id"])
                row = cached.get(release_id)
                if release_id in seen or not row or row["back_cover"] or release_id in picked:
                    continue
                seen.add(release_id)
                if not row["source_key"] or parse_source_key(row["source_key"])[1] is not None:
                    continue
                if not media_art_enabled(self.store):
                    return found
                try:
                    if await self._find_missed_back_cover(rel):
                        found += 1
                except MediaArtFetchError as exc:
                    logger.warning("Back cover recheck paused: %s", exc)
                    return found
                except DiscogsError as exc:
                    if exc.status_code != 404:
                        logger.warning("Back cover recheck paused: %s", exc)
                        return found
                await self._sleep(self._release_pause)
            self.store.set_raw_setting(BACK_COVER_RECHECK_SETTING, BACK_COVER_RECHECK)
            return found
        finally:
            if found:
                self._notify()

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
        planned = self._plan_ai_assist(
            targets=None,
            scope=scope,
            model=model,
            preserve_manual=False,
            only_gatefold_tagged=False,
            release_ids=None,
        )
        return [rel for rel, _eff in planned["items"]]

    def _plan_ai_assist(
        self,
        *,
        targets: Sequence[str] | None,
        scope: str,
        model: str,
        preserve_manual: bool,
        only_gatefold_tagged: bool,
        release_ids: Sequence[int] | None,
    ) -> dict[str, Any]:
        norm_targets = normalize_ai_targets(targets)
        norm_scope: str = "all" if scope in ("all", "rescan") else "missing"
        target_set = set(norm_targets)
        restrict_ids = (
            {int(rid) for rid in release_ids} if release_ids is not None else None
        )

        cached = self.store.list_media_art()
        dismissals = self.store.list_media_triage_dismissals()
        back_picks = self.store.list_back_covers()
        gf_picks = self.store.list_gatefold_interiors()
        all_inner_picks = self.store.list_inner_sleeve_picks()
        pressing_overrides = self.store.list_pressing_overrides()
        physical = self._physical_releases()

        coverage: dict[str, dict[str, int]] = {
            t: {
                "eligible": 0,
                "found": 0,
                "missing": 0,
                "manual": 0,
                "checked_empty": 0,
            }
            for t in MEDIA_AI_TARGETS
        }
        per_target_matching: dict[str, int] = {t: 0 for t in norm_targets}
        items: list[tuple[dict[str, Any], list[str]]] = []
        skipped_manual = 0
        skipped_already_scanned = 0
        skipped_not_applicable = 0
        skipped_hidden_media = 0
        skipped_dismissed = 0

        for rel in physical:
            rid = int(rel["release_id"])
            row = cached.get(rid)
            statuses = describe_release_ai_targets(
                rel,
                row,
                back_pick=back_picks.get(rid),
                gatefold_pick=gf_picks.get(rid),
                inner_picks=all_inner_picks.get(rid, {}),
                pressing_override=pressing_overrides.get(rid),
                media_dir=self.media_dir,
            )
            scans = effective_target_scans(row)

            for t in MEDIA_AI_TARGETS:
                st = statuses[t]
                if not st["applicable"]:
                    continue
                cov = coverage[t]
                cov["eligible"] += 1
                if st["status"] in ("manual", "removed"):
                    cov["manual"] += 1
                    if st["matched_count"] > 0:
                        cov["found"] += 1
                elif st["status"] == "complete":
                    cov["found"] += 1
                elif st["status"] == "partial":
                    cov["found"] += 1
                    cov["missing"] += 1
                elif st["status"] == "checked_empty":
                    cov["checked_empty"] += 1
                else:
                    cov["missing"] += 1

            if restrict_ids is not None and rid not in restrict_ids:
                continue
            if restrict_ids is None and "media" in dismissals.get(rid, ()):
                skipped_dismissed += 1
                continue

            eff_targets: list[str] = []
            rel_skipped_manual = False
            rel_skipped_already = False
            rel_skipped_na = False
            rel_skipped_hidden = False

            for t in norm_targets:
                if t not in target_set:
                    continue
                st = statuses[t]
                if not st["applicable"]:
                    rel_skipped_na = True
                    continue
                if t == "gatefold" and only_gatefold_tagged and not is_gatefold_candidate(rel):
                    rel_skipped_na = True
                    continue
                if t == "media" and row and row.get("hidden"):
                    rel_skipped_hidden = True
                    continue
                if preserve_manual and st["status"] in ("manual", "removed"):
                    rel_skipped_manual = True
                    continue
                if norm_scope == "missing":
                    if st["status"] == "complete":
                        rel_skipped_already = True
                        continue
                    tscan = scans.get(t)
                    if (
                        tscan
                        and tscan.get("method") == "llm"
                        and str(tscan.get("version") or "") == LLM_VERSION
                        and str(tscan.get("model") or "") == model
                    ):
                        rel_skipped_already = True
                        continue
                eff_targets.append(t)
                per_target_matching[t] += 1

            if eff_targets:
                items.append((rel, eff_targets))
            else:
                if rel_skipped_manual:
                    skipped_manual += 1
                elif rel_skipped_hidden:
                    skipped_hidden_media += 1
                elif rel_skipped_already:
                    skipped_already_scanned += 1
                elif rel_skipped_na:
                    skipped_not_applicable += 1

        return {
            "model": model,
            "model_short_label": format_media_art_model_short_label(model),
            "estimated_cost_usd": estimate_media_art_ai_cost_usd(model, len(items)),
            "targets": list(norm_targets),
            "scope": norm_scope,
            "matching_count": len(items),
            "skipped_manual": skipped_manual,
            "skipped_already_scanned": skipped_already_scanned,
            "skipped_not_applicable": skipped_not_applicable,
            "skipped_hidden_media": skipped_hidden_media,
            "skipped_dismissed": skipped_dismissed,
            "per_target_matching": per_target_matching,
            "coverage": coverage,
            "items": items,
        }

    def preview_ai_assist(
        self,
        *,
        targets: Sequence[str] | None = None,
        scope: str = "missing",
        model: str | None = None,
        preserve_manual: bool = True,
        only_gatefold_tagged: bool = False,
        release_ids: Sequence[int] | None = None,
    ) -> dict[str, Any]:
        target_model = self._resolve_model(model)
        planned = self._plan_ai_assist(
            targets=targets,
            scope=scope,
            model=target_model,
            preserve_manual=preserve_manual,
            only_gatefold_tagged=only_gatefold_tagged,
            release_ids=release_ids,
        )
        return {k: v for k, v in planned.items() if k != "items"}

    def list_ai_review(self) -> dict[str, Any]:
        """Return every AI-scanned release with preview URLs across all 4 gallery targets."""
        cached = self.store.list_media_art()
        cover_overrides = self.store.list_cover_overrides()
        back_picks = self.store.list_back_covers()
        gf_picks = self.store.list_gatefold_interiors()
        all_inner_picks = self.store.list_inner_sleeve_picks()
        pressing_overrides = self.store.list_pressing_overrides()
        items: list[dict[str, Any]] = []
        found_art_count = 0
        back_cover_only_count = 0
        empty_count = 0
        hidden_count = 0
        gatefold_count = 0
        inner_sleeves_count = 0

        for rel in self._physical_releases():
            rid = int(rel["release_id"])
            row = cached.get(rid)
            if not row:
                continue
            llm_model = release_ai_model(row)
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
            gatefold_url = row.get("gatefold")
            gatefold_center_url = row.get("gatefold_center")
            gatefold_right_url = row.get("gatefold_right")
            gatefold_panels = 3 if gatefold_url and row.get("gatefold_panels") == 3 else 2
            gatefold_found = bool(gatefold_url)
            inner_sleeve_urls = [
                u for u in (row.get("inner_sleeves") or []) if isinstance(u, str) and u
            ]
            inner_found = len(inner_sleeve_urls)
            hidden = bool(row.get("hidden"))
            if hidden:
                hidden_count += 1
            if gatefold_found:
                gatefold_count += 1
            if inner_found > 0:
                inner_sleeves_count += 1

            if matched_sides > 0:
                category = "found_art"
                found_art_count += 1
            elif back_cover_found or gatefold_found or inner_found > 0:
                category = "back_cover_only"
                back_cover_only_count += 1
            else:
                category = "empty"
                empty_count += 1

            scans = effective_target_scans(row)
            scanned_targets = [
                t for t in MEDIA_AI_TARGETS if scans.get(t, {}).get("method") == "llm"
            ]
            targets_map = describe_release_ai_targets(
                rel,
                row,
                back_pick=back_picks.get(rid),
                gatefold_pick=gf_picks.get(rid),
                inner_picks=all_inner_picks.get(rid, {}),
                pressing_override=pressing_overrides.get(rid),
                media_dir=self.media_dir,
            )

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
                    "gatefold_found": gatefold_found,
                    "gatefold_url": gatefold_url,
                    "gatefold_center_url": gatefold_center_url,
                    "gatefold_right_url": gatefold_right_url,
                    "gatefold_panels": gatefold_panels,
                    "inner_sleeves_found": inner_found,
                    "inner_sleeve_urls": inner_sleeve_urls,
                    "scanned_targets": scanned_targets,
                    "targets": targets_map,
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
            "gatefold_count": gatefold_count,
            "inner_sleeves_count": inner_sleeves_count,
            "items": items,
        }

    def get_status(self, model: str | None = None) -> dict[str, Any]:
        active_model = self._resolve_model(model)
        settings = self.store.get_settings()
        cached = self.store.list_media_art()
        dismissals = self.store.list_media_triage_dismissals()
        back_picks = self.store.list_back_covers()
        gf_picks = self.store.list_gatefold_interiors()
        all_inner_picks = self.store.list_inner_sleeve_picks()
        pressing_overrides = self.store.list_pressing_overrides()
        physical = self._physical_releases()
        with_art = 0
        ai_scanned = 0
        missing_or_incomplete = 0
        target_coverage: dict[str, dict[str, int]] = {
            t: {
                "eligible": 0,
                "found": 0,
                "missing": 0,
                "manual": 0,
                "checked_empty": 0,
            }
            for t in MEDIA_AI_TARGETS
        }
        for rel in physical:
            rid = int(rel["release_id"])
            row = cached.get(rid)
            if media_art_files(rid, row, media_dir=self.media_dir) is not None:
                with_art += 1
            if row and release_ai_model(row) is not None:
                ai_scanned += 1
            statuses = describe_release_ai_targets(
                rel,
                row,
                back_pick=back_picks.get(rid),
                gatefold_pick=gf_picks.get(rid),
                inner_picks=all_inner_picks.get(rid, {}),
                pressing_override=pressing_overrides.get(rid),
                media_dir=self.media_dir,
            )
            for t in MEDIA_AI_TARGETS:
                st = statuses[t]
                if not st["applicable"]:
                    continue
                cov = target_coverage[t]
                cov["eligible"] += 1
                if st["status"] in ("manual", "removed"):
                    cov["manual"] += 1
                    if st["matched_count"] > 0:
                        cov["found"] += 1
                elif st["status"] == "complete":
                    cov["found"] += 1
                elif st["status"] == "partial":
                    cov["found"] += 1
                    cov["missing"] += 1
                elif st["status"] == "checked_empty":
                    cov["checked_empty"] += 1
                else:
                    cov["missing"] += 1
            if row and row.get("hidden"):
                continue
            if "media" in dismissals.get(rid, ()):
                continue
            if is_media_art_incomplete(
                rel,
                row["art"] if row else None,
                media_dir=self.media_dir,
                pressing_override=self.store.get_pressing_override(int(rel["release_id"])),
            ):
                if row:
                    ver, llm_model, _gh = parse_source_key(row["source_key"])
                    if ver == LLM_VERSION and llm_model == active_model:
                        continue
                missing_or_incomplete += 1
        effective_default = get_effective_default_llm_model(self.store, self.llm_client)
        media_art_override = str(settings.get("media_art_ai_model") or "").strip()
        return {
            "enabled": bool(settings.get("media_art_enabled", True)),
            "llm_configured": self.llm_configured,
            "ai_fallback_enabled": bool(settings.get("media_art_ai_fallback", False)),
            "ai_model": active_model,
            "effective_default_model": effective_default,
            "media_art_model_override": media_art_override,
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
            "ai_targets": list(self._ai_targets),
            "ai_scope": self._ai_scope,
            "ai_found_counts": dict(self._ai_found_counts),
            "target_coverage": target_coverage,
            "triage_dismissals": dismissals,
        }

    async def _run_ai_assist(
        self,
        targets: list[tuple[dict[str, Any], list[str]]],
        model: str,
        *,
        overwrite_manual: bool = False,
    ) -> None:
        pending_notify = 0
        target_label_map = {
            "media": "labels",
            "back_cover": "back covers",
            "gatefold": "gatefolds",
            "inner_sleeves": "inner sleeves",
        }
        try:
            for rel, eff_targets in targets:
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
                    res = await self.ai_scan_release(
                        rel,
                        model=model,
                        targets=eff_targets,
                        overwrite_manual=overwrite_manual,
                    )
                    if res.get("matched_sides", 0) > 0:
                        self._ai_found_counts["media"] = (
                            self._ai_found_counts.get("media", 0) + 1
                        )
                    if res.get("back_cover_found"):
                        self._ai_found_counts["back_cover"] = (
                            self._ai_found_counts.get("back_cover", 0) + 1
                        )
                    if res.get("gatefold_found"):
                        self._ai_found_counts["gatefold"] = (
                            self._ai_found_counts.get("gatefold", 0) + 1
                        )
                    if res.get("inner_sleeves_found", 0) > 0:
                        self._ai_found_counts["inner_sleeves"] = (
                            self._ai_found_counts.get("inner_sleeves", 0) + 1
                        )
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
                hits = [
                    f"{self._ai_found_counts[t]} {target_label_map[t]}"
                    for t in self._ai_targets
                    if self._ai_found_counts.get(t, 0) > 0
                ]
                hits_str = f"found {', '.join(hits)}" if hits else "no new matches"
                scope_names = ", ".join(target_label_map.get(t, t) for t in self._ai_targets)
                self._ai_message = (
                    f"Finished {self._ai_total} releases ({scope_names}): "
                    f"{hits_str} ({self._ai_skipped} skipped)"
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

    def start_ai_assist(
        self,
        *,
        scope: str = "missing",
        model: str | None = None,
        targets: Sequence[str] | None = None,
        preserve_manual: bool = True,
        only_gatefold_tagged: bool = False,
        release_ids: Sequence[int] | None = None,
    ) -> bool:
        if not self.llm_configured:
            raise LLMNotConfiguredError(LLM_NOT_CONFIGURED_DETAIL)
        target_model = self._resolve_model(model)
        norm_targets = normalize_ai_targets(targets)
        if self.ai_running:
            return False
        planned = self._plan_ai_assist(
            targets=norm_targets,
            scope=scope,
            model=target_model,
            preserve_manual=preserve_manual,
            only_gatefold_tagged=only_gatefold_tagged,
            release_ids=release_ids,
        )
        items = planned["items"]
        self._ai_cancel = asyncio.Event()
        self._ai_current = 0
        self._ai_total = len(items)
        self._ai_updated = 0
        self._ai_skipped = 0
        self._ai_current_title = None
        self._ai_model_used = target_model
        self._ai_last_error = None
        self._ai_targets = list(norm_targets)
        self._ai_scope = planned["scope"]
        self._ai_found_counts = {t: 0 for t in norm_targets}
        if not items:
            self._ai_message = "No matching releases need an AI photo scan."
            return True
        self._ai_message = f"Scanning {len(items)} releases with {target_model}..."
        loop = asyncio.get_running_loop()
        self._ai_task = loop.create_task(
            self._run_ai_assist(
                items, target_model, overwrite_manual=not preserve_manual
            )
        )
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
        for job in list(self._release_ai_jobs.values()):
            if job.task is not None and not job.task.done():
                job.task.cancel()
                try:
                    await job.task
                except asyncio.CancelledError:
                    pass
        self._release_ai_jobs.clear()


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
        for index, name in enumerate(art.get(key) or []):
            if not isinstance(name, str):
                continue
            if name == "":
                cleaned.append("")
                continue
            match = MEDIA_ART_FILENAME_RE.match(name)
            if match and int(match.group(1)) == release_id and (media_dir / name).is_file():
                # Missing earlier files must not pull an unused crop into a physical slot.
                if index > len(cleaned):
                    cleaned.extend([""] * (index - len(cleaned)))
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


def vinyl_sleeve_count(
    release: dict[str, Any], pressing_override: dict[str, Any] | None
) -> int:
    discs = describe_release_discs(release.get("formats"), "vinyl")
    if not discs:
        return 0
    return min(MAX_DISCS, len((pressing_override or {}).get("discs") or discs))


def effective_inner_sleeves(
    count: int,
    picks: dict[tuple[int, str], str],
    media_row: dict[str, Any] | None,
    *,
    jacket_back: str | None,
    gatefold: str | None = None,
    gatefold_center: str | None = None,
    gatefold_right: str | None = None,
    gatefold_urls: Iterable[str] | None = None,
) -> list[InnerSleeve]:
    """One entry per LP, including empty slots so later discs never shift up."""
    found = (media_row or {}).get("inner_sleeves") or []
    # An owner may identify a jacket photo after the scan. Only suppress automatic
    # matches: an explicit inner-sleeve pick always wins.
    excluded: set[str] = set()
    if jacket_back:
        excluded.add(jacket_back)
    if gatefold_urls is not None:
        excluded.update(u for u in gatefold_urls if u)
    for u in (gatefold, gatefold_center, gatefold_right):
        if u:
            excluded.add(u)
    found = [None if (not url or url in excluded) else url for url in found]
    sleeves = []
    for disc in range(1, count + 1):
        offset = 2 * (disc - 1)
        front, back = found[offset : offset + 2] if offset + 1 < len(found) else (None, None)
        sleeves.append(
            InnerSleeve(
                front=discogs_image_url(picks.get((disc, "front"), front)),
                back=discogs_image_url(picks.get((disc, "back"), back)),
                front_override=(disc, "front") in picks,
                back_override=(disc, "back") in picks,
            )
        )
    return sleeves


def release_inner_sleeves(store: VinylStore, release: dict[str, Any]) -> list[InnerSleeve]:
    rid = int(release["release_id"])
    media_row = store.get_media_art(rid) if media_art_enabled(store) else None
    back_cover, _ = effective_back_cover(store.get_back_cover(rid), media_row)
    eff_gf = effective_gatefold(store.get_gatefold_interior(rid), media_row)
    return effective_inner_sleeves(
        vinyl_sleeve_count(release, store.get_pressing_override(rid)),
        store.list_inner_sleeve_picks(rid).get(rid, {}),
        media_row,
        jacket_back=back_cover,
        gatefold_urls=eff_gf.urls(),
    )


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


def normalize_ai_targets(
    targets: Sequence[str] | None, *, kind: str | None = None
) -> tuple[str, ...]:
    """Validate and deduplicate requested AI scan targets in canonical order."""
    if targets is None:
        raw = (
            MEDIA_AI_TARGETS
            if kind in (None, "vinyl")
            else ("media", "back_cover")
        )
    else:
        if len(targets) == 0:
            raise ValueError("Select at least one media type to scan")
        valid_set = set(MEDIA_AI_TARGETS)
        unknown = [t for t in targets if t not in valid_set]
        if unknown:
            raise ValueError(f"Unsupported AI scan target(s): {', '.join(unknown)}")
        requested = set(targets)
        raw = tuple(t for t in MEDIA_AI_TARGETS if t in requested)
    if kind is not None and kind != "vinyl":
        return tuple(t for t in raw if t in ("media", "back_cover"))
    return raw


def is_gatefold_candidate(release: dict[str, Any]) -> bool:
    """True when a vinyl release is tagged Gatefold/Trifold/Foldout/Box Set or is multi-LP."""
    if release_media_kind(release.get("formats")) != "vinyl":
        return False
    for fmt in release.get("formats") or []:
        if not isinstance(fmt, dict):
            continue
        text = str(fmt.get("text") or "")
        if _GATEFOLD_TAG_RE.search(text):
            return True
        for desc in fmt.get("descriptions") or []:
            if _GATEFOLD_TAG_RE.search(str(desc or "")):
                return True
    return len(describe_release_discs(release.get("formats"), "vinyl")) >= 2


def _make_target_scan(
    *,
    method: str,
    version: str,
    gallery_hash: str,
    found: bool,
    model: str | None = None,
    scanned_at: str | None = None,
) -> dict[str, Any]:
    entry: dict[str, Any] = {
        "method": method,
        "version": version,
        "gallery_hash": gallery_hash,
        "found": bool(found),
        "scanned_at": scanned_at or datetime.now(timezone.utc).isoformat(),
    }
    if model:
        entry["model"] = model
    return entry


def effective_target_scans(row: dict[str, Any] | None) -> dict[str, dict[str, Any]]:
    """Combine explicit target_scans with legacy source_key inference."""
    if not row:
        return {}
    out: dict[str, dict[str, Any]] = {
        k: dict(v)
        for k, v in (row.get("target_scans") or {}).items()
        if isinstance(k, str) and isinstance(v, dict)
    }
    if out:
        return out
    ver, llm_model, gh = parse_source_key(str(row.get("source_key") or ""))
    updated_at = str(row.get("updated_at") or "") or None
    if ver:
        if "media" not in out:
            has_media_files = any(
                isinstance(n, str) and bool(n)
                for names in (row.get("art") or {}).values()
                for n in (names or [])
            )
            out["media"] = _make_target_scan(
                method="llm" if llm_model else "cv",
                version=ver,
                gallery_hash=gh or "",
                found=has_media_files,
                model=llm_model,
                scanned_at=updated_at,
            )
        if "back_cover" not in out:
            has_back = bool(row.get("back_cover"))
            if llm_model:
                out["back_cover"] = _make_target_scan(
                    method="llm",
                    version=ver,
                    gallery_hash=gh or "",
                    found=has_back,
                    model=llm_model,
                    scanned_at=updated_at,
                )
            elif has_back:
                out["back_cover"] = _make_target_scan(
                    method="cv",
                    version=ver,
                    gallery_hash=gh or "",
                    found=True,
                    scanned_at=updated_at,
                )
        if llm_model and ver == LLM_VERSION:
            if "gatefold" not in out and bool(row.get("gatefold")):
                out["gatefold"] = _make_target_scan(
                    method="llm",
                    version=ver,
                    gallery_hash=gh or "",
                    found=True,
                    model=llm_model,
                    scanned_at=updated_at,
                )
            if "inner_sleeves" not in out and any(
                isinstance(u, str) and bool(u)
                for u in (row.get("inner_sleeves") or [])
            ):
                out["inner_sleeves"] = _make_target_scan(
                    method="llm",
                    version=ver,
                    gallery_hash=gh or "",
                    found=True,
                    model=llm_model,
                    scanned_at=updated_at,
                )
    return out


def release_ai_model(row: dict[str, Any] | None) -> str | None:
    """Return the most recent AI model ID across target_scans or legacy source_key."""
    if not row:
        return None
    best_model: str | None = None
    best_ts = ""
    for meta in (row.get("target_scans") or {}).values():
        if not isinstance(meta, dict) or meta.get("method") != "llm":
            continue
        model = str(meta.get("model") or "").strip()
        if not model:
            continue
        ts = str(meta.get("scanned_at") or "")
        if best_model is None or ts >= best_ts:
            best_model = model
            best_ts = ts
    if best_model:
        return best_model
    return parse_source_key(str(row.get("source_key") or ""))[1]


def _scan_source_and_model(
    scan: dict[str, Any] | None,
) -> tuple[str, str | None, str | None, str | None]:
    if not scan:
        return ("none", None, None, None)
    method = str(scan.get("method") or "")
    scanned_at = str(scan.get("scanned_at") or "") or None
    if method == "llm":
        model = str(scan.get("model") or "").strip() or None
        short = format_media_art_model_short_label(model) if model else None
        return ("ai", model, short, scanned_at)
    if method == "cv":
        return ("cv", None, None, scanned_at)
    return ("none", None, None, scanned_at)


def describe_release_ai_targets(
    release: dict[str, Any],
    row: dict[str, Any] | None,
    *,
    back_pick: str | None,
    gatefold_pick: tuple[str, str | None, str | None, int] | tuple[str, str | None] | None,
    inner_picks: dict[tuple[int, str], str],
    pressing_override: dict[str, Any] | None,
    media_dir: Path | None = None,
) -> dict[str, dict[str, Any]]:
    """Compute per-target status, provenance, and counts for all 4 AI gallery targets."""
    rid = int(release["release_id"])
    kind = release_media_kind(release.get("formats"))
    scans = effective_target_scans(row)
    out: dict[str, dict[str, Any]] = {}

    if kind is None:
        for t in MEDIA_AI_TARGETS:
            out[t] = {
                "applicable": False,
                "status": "not_applicable",
                "source": "none",
                "model": None,
                "model_short_label": None,
                "matched_count": 0,
                "expected_count": 0,
                "scanned_at": None,
            }
        return out

    discs = describe_release_discs(
        release.get("formats"), kind, pressing_override=pressing_override
    )
    expected_sides = 2 * len(discs) if kind == "vinyl" else len(discs)
    art = (row or {}).get("art") or {}
    seen_files: set[str] = set()
    for key in MEDIA_ART_KEYS:
        for name in art.get(key) or []:
            if name not in seen_files and _file_present(rid, name, media_dir):
                seen_files.add(name)
    matched_sides = len(seen_files)
    m_src, m_model, m_short, m_ts = _scan_source_and_model(scans.get("media"))
    if row and row.get("manual"):
        m_status = "manual"
        m_src = "manual"
        m_model = None
        m_short = None
    elif expected_sides > 0 and not is_media_art_incomplete(
        release,
        row["art"] if row else None,
        media_dir=media_dir,
        pressing_override=pressing_override,
    ):
        m_status = "complete"
    elif matched_sides > 0:
        m_status = "partial"
    elif scans.get("media", {}).get("method") == "llm" and not scans["media"].get("found"):
        m_status = "checked_empty"
    else:
        m_status = "missing"
    out["media"] = {
        "applicable": True,
        "status": m_status,
        "source": m_src,
        "model": m_model,
        "model_short_label": m_short,
        "matched_count": matched_sides,
        "expected_count": expected_sides,
        "scanned_at": m_ts,
    }

    bc_scan = scans.get("back_cover")
    bc_src, bc_model, bc_short, bc_ts = _scan_source_and_model(bc_scan)
    eff_bc, _bc_auto = effective_back_cover(back_pick, row)
    if back_pick == "":
        bc_status = "removed"
        bc_src, bc_model, bc_short = "manual", None, None
        bc_matched = 0
    elif back_pick:
        bc_status = "manual"
        bc_src, bc_model, bc_short = "manual", None, None
        bc_matched = 1 if eff_bc else 0
    elif row and row.get("back_cover"):
        bc_status = "complete"
        bc_matched = 1
    elif bc_scan and bc_scan.get("method") == "llm" and not bc_scan.get("found"):
        bc_status = "checked_empty"
        bc_matched = 0
    else:
        bc_status = "missing"
        bc_matched = 0
    out["back_cover"] = {
        "applicable": True,
        "status": bc_status,
        "source": bc_src,
        "model": bc_model,
        "model_short_label": bc_short,
        "matched_count": bc_matched,
        "expected_count": 1,
        "scanned_at": bc_ts,
    }

    if kind != "vinyl":
        for t in ("gatefold", "inner_sleeves"):
            out[t] = {
                "applicable": False,
                "status": "not_applicable",
                "source": "none",
                "model": None,
                "model_short_label": None,
                "matched_count": 0,
                "expected_count": 0,
                "scanned_at": None,
            }
        return out

    gf_scan = scans.get("gatefold")
    gf_src, gf_model, gf_short, gf_ts = _scan_source_and_model(gf_scan)
    eff_gf = effective_gatefold(gatefold_pick, row)
    if gatefold_pick is not None and not gatefold_pick[0]:
        gf_status = "removed"
        gf_src, gf_model, gf_short = "manual", None, None
        gf_matched = 0
    elif gatefold_pick is not None and gatefold_pick[0]:
        gf_status = "manual"
        gf_src, gf_model, gf_short = "manual", None, None
        gf_matched = 1 if eff_gf.image else 0
    elif row and row.get("gatefold"):
        gf_status = "complete"
        gf_matched = 1
    elif gf_scan and gf_scan.get("method") == "llm" and not gf_scan.get("found"):
        gf_status = "checked_empty"
        gf_matched = 0
    else:
        gf_status = "missing"
        gf_matched = 0
    out["gatefold"] = {
        "applicable": True,
        "status": gf_status,
        "source": gf_src,
        "model": gf_model,
        "model_short_label": gf_short,
        "matched_count": gf_matched,
        "expected_count": 1,
        "scanned_at": gf_ts,
    }

    sl_scan = scans.get("inner_sleeves")
    sl_src, sl_model, sl_short, sl_ts = _scan_source_and_model(sl_scan)
    sleeve_count = vinyl_sleeve_count(release, pressing_override)
    eff_sleeves = effective_inner_sleeves(
        sleeve_count,
        inner_picks,
        row,
        jacket_back=eff_bc,
        gatefold_urls=eff_gf.urls(),
    )
    sl_matched = sum(1 for s in eff_sleeves for u in (s.front, s.back) if u)
    sl_expected = 2 * sleeve_count
    has_manual_pick = any(
        (s.front and s.front_override) or (s.back and s.back_override)
        for s in eff_sleeves
    )
    if inner_picks and has_manual_pick:
        sl_status = "manual"
        sl_src, sl_model, sl_short = "manual", None, None
    elif inner_picks and sl_matched == 0 and all(v == "" for v in inner_picks.values()):
        sl_status = "removed"
        sl_src, sl_model, sl_short = "manual", None, None
    elif sl_matched > 0:
        sl_status = "complete"
    elif sl_scan and sl_scan.get("method") == "llm" and not sl_scan.get("found"):
        sl_status = "checked_empty"
    else:
        sl_status = "missing"
    out["inner_sleeves"] = {
        "applicable": True,
        "status": sl_status,
        "source": sl_src,
        "model": sl_model,
        "model_short_label": sl_short,
        "matched_count": sl_matched,
        "expected_count": sl_expected,
        "scanned_at": sl_ts,
    }
    return out


def effective_gatefold(
    chosen: tuple[str, str | None, str | None, int] | tuple[str, str | None] | None,
    media_art_row: dict[str, Any] | None,
) -> EffectiveGatefold:
    """The gatefold/trifold photo(s) to show, panel count, and whether found automatically.

    The owner's pick always wins; an empty left URL ("") means they removed the gatefold.
    """
    if chosen is not None:
        if len(chosen) == 2:
            left, right = chosen
            center: str | None = None
            raw_panels = 2
        else:
            left, center, right, raw_panels = chosen
        clean_left = discogs_image_url(left)
        clean_center = discogs_image_url(center) if center is not None else None
        clean_right = discogs_image_url(right) if right is not None else None
        if not clean_left:
            return EffectiveGatefold()
        if (center is not None and not clean_center) or (right is not None and not clean_right):
            return EffectiveGatefold()
        if clean_center is not None and clean_right is None:
            return EffectiveGatefold()
        urls = [u for u in (clean_left, clean_center, clean_right) if u is not None]
        if len(urls) != len(set(urls)):
            return EffectiveGatefold()
        panels: Literal[2, 3] = (
            3
            if (clean_center is not None or (raw_panels == 3 and clean_right is None))
            else 2
        )
        return EffectiveGatefold(
            image=clean_left,
            center_image=clean_center,
            right_image=clean_right,
            panel_count=panels,
            automatic=False,
        )
    if not media_art_row:
        return EffectiveGatefold()
    raw_left = media_art_row.get("gatefold")
    raw_center = media_art_row.get("gatefold_center")
    raw_right = media_art_row.get("gatefold_right")
    raw_panels = media_art_row.get("gatefold_panels", 2)
    found_left = discogs_image_url(raw_left)
    found_center = discogs_image_url(raw_center) if raw_center is not None else None
    found_right = discogs_image_url(raw_right) if raw_right is not None else None
    if not found_left:
        return EffectiveGatefold()
    if (raw_center is not None and not found_center) or (
        raw_right is not None and not found_right
    ):
        return EffectiveGatefold()
    if found_center is not None and found_right is None:
        return EffectiveGatefold()
    urls = [u for u in (found_left, found_center, found_right) if u is not None]
    if len(urls) != len(set(urls)):
        return EffectiveGatefold()
    panels = (
        3
        if (
            found_center is not None
            or (raw_panels == 3 and not isinstance(raw_panels, bool) and found_right is None)
        )
        else 2
    )
    return EffectiveGatefold(
        image=found_left,
        center_image=found_center,
        right_image=found_right,
        panel_count=panels,
        automatic=True,
    )
