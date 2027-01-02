"""Opt-in Vision LLM helpers for classifying and cropping Discogs gallery photos.

Builds 4x3 mid-grey contact sheets with numbered white headers, constructs the v2
classify-each-tile-first prompt, enforces category/aspect/uniqueness guards, and crops
full-resolution photos using the polished v2 circle/label detectors.
"""

from __future__ import annotations

import io
import math
import re
from collections.abc import Sequence
from typing import Any

from PIL import Image, ImageDraw, ImageFilter, ImageFont

from app.services.llm_client import LLM_DEFAULT_MODEL, validate_llm_model_id
from app.services.media import is_vinyl_format, other_medium

MEDIA_ART_AI_DEFAULT_MODEL = "google/gemini-3.5-flash-lite"
MEDIA_ART_AI_BUDGET_MODEL = "google/gemini-2.5-flash-lite"

MEDIA_ART_AI_MODEL_COST_USD: dict[str, float] = {
    MEDIA_ART_AI_DEFAULT_MODEL: 0.0016,
    MEDIA_ART_AI_BUDGET_MODEL: 0.00025,
}


def estimate_media_art_ai_cost_usd(model_id: str, count: int) -> float | None:
    """Return estimated Vision LLM cost in USD for `count` releases, or None if unknown."""
    if count <= 0:
        return 0.0
    per_release = MEDIA_ART_AI_MODEL_COST_USD.get((model_id or "").strip())
    if per_release is None:
        return None
    return round(per_release * count, 4)


MEDIA_ART_AI_MODEL_PRESETS: tuple[dict[str, str], ...] = (
    {
        "id": MEDIA_ART_AI_DEFAULT_MODEL,
        "label": "Gemini 3.5 Flash-Lite",
        "short_label": "3.5 Flash-Lite",
        "tier": "recommended",
        "hint": "Best accuracy (~$0.0016/release)",
    },
    {
        "id": MEDIA_ART_AI_BUDGET_MODEL,
        "label": "Gemini 2.5 Flash-Lite",
        "short_label": "2.5 Flash-Lite",
        "tier": "budget",
        "hint": "Lower cost (~$0.00025/release)",
    },
)

ALL_CATEGORIES = (
    "round_vinyl_disc",
    "round_label_closeup",
    "picture_disc",
    "optical_disc",
    "cassette_shell",
    "outer_back_cover",
    "gatefold_spread",
    "trifold_spread",
    "gatefold_panel",
    "inner_sleeve",
    "insert_or_booklet",
    "sticker_or_obi",
    "other",
)
VINYL_MEDIA_CATEGORIES = frozenset({"round_vinyl_disc", "round_label_closeup", "picture_disc"})
OPTICAL_COMPATIBLE_CATEGORIES = frozenset(
    {"optical_disc", "round_vinyl_disc", "round_label_closeup", "picture_disc"}
)
CASSETTE_MEDIA_CATEGORIES = frozenset({"cassette_shell"})

GRID_COLS = 4
GRID_ROWS = 3
TILES_PER_SHEET = GRID_COLS * GRID_ROWS
MAX_TILES = 72
CELL_IMG = 150
HEADER_H = 22
GUTTER = 12
BG_COLOR = (107, 114, 128)  # #6b7280
BORDER_COLOR = (31, 41, 55)  # #1f2937
SAVED_MAX_PX = 640
FONT_MONO_BOLD = "/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf"
MAX_DISCS = 64

_DISCOGS_DIM_RE = re.compile(r"/h:(\d+)/w:(\d+)/")
_OPTICAL_MEDIA = frozenset({"CD", "SACD", "DVD", "Blu-ray", "MiniDisc"})

_ANGLES = 64
_COS = [math.cos(2 * math.pi * k / _ANGLES) for k in range(_ANGLES)]
_SIN = [math.sin(2 * math.pi * k / _ANGLES) for k in range(_ANGLES)]


def format_media_art_model_short_label(model_id: str) -> str:
    """Return a compact display label for a preset or custom Vision LLM model slug."""
    cleaned = (model_id or "").strip()
    for preset in MEDIA_ART_AI_MODEL_PRESETS:
        if preset["id"] == cleaned:
            return preset["short_label"]
    return cleaned.rsplit("/", 1)[-1][:24]


def available_media_art_ai_models(server_default_model: str | None) -> list[dict[str, str]]:
    """Return selectable model presets plus any distinct configured LLM_MODEL."""
    models = [dict(preset) for preset in MEDIA_ART_AI_MODEL_PRESETS]
    preset_ids = {m["id"] for m in models}
    cleaned = (server_default_model or "").strip()
    if cleaned and cleaned not in preset_ids:
        models.append(
            {
                "id": cleaned,
                "label": f"Server default ({cleaned})",
                "short_label": "Server default",
                "tier": "custom",
                "hint": "Configured via LLM_MODEL",
            }
        )
    return models


def resolve_media_art_ai_model(
    requested: str | None,
    *,
    saved_model: str | None = None,
    saved_default_model: str | None = None,
    server_default_model: str | None = None,
) -> str:
    """Resolve and validate the target Vision LLM model identifier.

    Resolution order:
    1. Explicit per-request model (if provided and non-empty)
    2. Saved ``media_art_ai_model`` override (if non-empty)
    3. Saved global ``llm_model`` default (if non-empty)
    4. Environment ``LLM_MODEL`` (``server_default_model``, if non-empty)
    5. Built-in default model fallback
    """
    if requested is not None:
        cleaned_req = validate_llm_model_id(requested, field_name="model")
        if cleaned_req:
            return cleaned_req
    cleaned_saved = (saved_model or "").strip()
    if cleaned_saved:
        return validate_llm_model_id(cleaned_saved, field_name="media_art_ai_model")
    cleaned_global = (saved_default_model or "").strip()
    if cleaned_global:
        return validate_llm_model_id(cleaned_global, field_name="llm_model")
    cleaned_env = (server_default_model or "").strip()
    if cleaned_env:
        return cleaned_env
    return LLM_DEFAULT_MODEL


def side_letter(idx: int) -> str:
    """Bijective base-26 side label: 0->A, 25->Z, 26->AA, 27->AB, ..."""
    out = ""
    n = max(0, idx)
    while True:
        out = chr(ord("A") + (n % 26)) + out
        n = n // 26 - 1
        if n < 0:
            break
    return out


def _format_qty(fmt: dict[str, Any]) -> int:
    try:
        return max(1, int(str(fmt.get("qty") or 1).strip()))
    except (TypeError, ValueError):
        return 1


def _format_desc(fmt: dict[str, Any]) -> str:
    parts: list[str] = []
    text = str(fmt.get("text") or "").strip()
    if text:
        parts.append(text)
    for item in fmt.get("descriptions") or []:
        cleaned = str(item or "").strip()
        if cleaned:
            parts.append(cleaned)
    return ", ".join(parts)


def describe_release_discs(
    formats: list[dict[str, Any]] | None,
    kind: str,
    *,
    pressing_override: dict[str, Any] | None = None,
) -> list[dict[str, Any]]:
    """Enumerate expected physical discs (up to 64) for the prompt and validator."""
    valid = [fmt for fmt in (formats or []) if isinstance(fmt, dict)]
    discs: list[dict[str, Any]] = []
    side_idx = 0
    disc_num = 1

    for fmt in valid:
        if len(discs) >= MAX_DISCS:
            break
        name = str(fmt.get("name") or "").strip()
        desc = _format_desc(fmt)
        qty = _format_qty(fmt)

        if kind == "vinyl":
            if not is_vinyl_format(fmt):
                continue
            is_pic = "picture disc" in desc.lower()
            for _ in range(qty):
                if len(discs) >= MAX_DISCS:
                    break
                s1, s2 = side_letter(side_idx), side_letter(side_idx + 1)
                side_idx += 2
                label = (
                    f"Disc {disc_num}: Vinyl ({desc}) (Sides {s1}/{s2})"
                    if desc
                    else f"Disc {disc_num}: Vinyl (Sides {s1}/{s2})"
                )
                discs.append(
                    {
                        "disc": disc_num,
                        "medium": "vinyl",
                        "sides": [s1, s2],
                        "label": label,
                        "desc": desc,
                        "is_picture_disc": is_pic,
                    }
                )
                disc_num += 1
        elif kind == "optical":
            medium = other_medium(fmt)
            if medium is None or medium[0] not in _OPTICAL_MEDIA:
                continue
            med_name = name or medium[0]
            for _ in range(qty):
                if len(discs) >= MAX_DISCS:
                    break
                label = (
                    f"Disc {disc_num}: {med_name} ({desc}) (single printed face)"
                    if desc
                    else f"Disc {disc_num}: {med_name} (single printed face)"
                )
                discs.append(
                    {
                        "disc": disc_num,
                        "medium": "optical",
                        "sides": ["face"],
                        "label": label,
                        "desc": desc,
                        "is_picture_disc": False,
                    }
                )
                disc_num += 1
        elif kind == "cassette":
            medium = other_medium(fmt)
            if medium is None or medium[0] != "Cassette":
                continue
            for _ in range(qty):
                if len(discs) >= MAX_DISCS:
                    break
                s1, s2 = side_letter(side_idx), side_letter(side_idx + 1)
                side_idx += 2
                label = (
                    f"Disc {disc_num}: Cassette ({desc}) (Sides {s1}/{s2} shell)"
                    if desc
                    else f"Disc {disc_num}: Cassette (Sides {s1}/{s2} shell)"
                )
                discs.append(
                    {
                        "disc": disc_num,
                        "medium": "cassette",
                        "sides": [s1, s2],
                        "label": label,
                        "desc": desc,
                        "is_picture_disc": False,
                    }
                )
                disc_num += 1

    if kind == "vinyl" and isinstance(pressing_override, dict):
        ov_discs = [d for d in (pressing_override.get("discs") or []) if isinstance(d, dict)]
        if ov_discs:
            merged: list[dict[str, Any]] = []
            for d_idx, ov in enumerate(ov_discs[:MAX_DISCS]):
                dnum = d_idx + 1
                s1, s2 = side_letter(d_idx * 2), side_letter(d_idx * 2 + 1)
                base_desc = str(discs[d_idx]["desc"]) if d_idx < len(discs) else ""
                is_pic = ov.get("finish") == "picture"
                if is_pic and "picture disc" not in base_desc.lower():
                    desc = f"{base_desc}, Picture Disc" if base_desc else "Picture Disc"
                elif not is_pic and "picture disc" in base_desc.lower():
                    desc = re.sub(r"(?i),?\s*\bpicture disc\b", "", base_desc).strip(" ,")
                else:
                    desc = base_desc
                label = (
                    f"Disc {dnum}: Vinyl ({desc}) (Sides {s1}/{s2})"
                    if desc
                    else f"Disc {dnum}: Vinyl (Sides {s1}/{s2})"
                )
                merged.append(
                    {
                        "disc": dnum,
                        "medium": "vinyl",
                        "sides": [s1, s2],
                        "label": label,
                        "desc": desc,
                        "is_picture_disc": is_pic,
                    }
                )
            return merged

    return discs


def _load_header_font(size: int = 15) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    try:
        return ImageFont.truetype(FONT_MONO_BOLD, size)
    except OSError:
        return ImageFont.load_default(size=size)


def _parse_url_aspect(url: str) -> float | None:
    match = _DISCOGS_DIM_RE.search(url or "")
    if not match:
        return None
    h, w = int(match.group(1)), int(match.group(2))
    if h > 0 and w > 0:
        return w / h
    return None


def _aspect_label(ar: float) -> str:
    if ar >= 2.55:
        return f"{ar:.2f} panoramic (3-panel)"
    if ar >= 1.60:
        return f"{ar:.2f} very wide"
    if ar > 1.18:
        return f"{ar:.2f} wide"
    if ar <= 0.5:
        return f"{ar:.2f} very tall"
    if ar < 0.85:
        return f"{ar:.2f} tall"
    return f"{ar:.2f} square"


def _photo_attr(photo: Any, key: str, default: Any = None) -> Any:
    if isinstance(photo, dict):
        return photo.get(key, default)
    return getattr(photo, key, default)


def build_contact_sheets(
    photos: Sequence[Any],
    thumb_bytes_list: Sequence[bytes],
) -> tuple[list[bytes], list[dict[str, Any]]]:
    """Pack up to 72 thumbnails into 4x3 mid-grey contact sheets with white numbered headers."""
    count = min(len(photos), len(thumb_bytes_list), MAX_TILES)
    if count == 0:
        return [], []

    font_num = _load_header_font(15)
    tiles_meta: list[dict[str, Any]] = []
    sheets_jpeg: list[bytes] = []

    for i in range(count):
        photo = photos[i]
        raw = thumb_bytes_list[i]
        with Image.open(io.BytesIO(raw)) as im:
            tw, th = im.size
        meta_ar = _photo_attr(photo, "aspect")
        url = str(_photo_attr(photo, "url", "") or "")
        thumb_url = str(_photo_attr(photo, "thumbnail", "") or "")
        if isinstance(meta_ar, (int, float)) and meta_ar > 0:
            ar = float(meta_ar)
            ar_source = "metadata"
        else:
            url_ar = _parse_url_aspect(url)
            if url_ar is not None:
                ar = url_ar
                ar_source = "url"
            else:
                ar = tw / th if th > 0 else 1.0
                ar_source = "thumb"
        tiles_meta.append(
            {
                "tile": i + 1,
                "url": url,
                "thumbnail": thumb_url,
                "thumb_w": tw,
                "thumb_h": th,
                "aspect": round(ar, 3),
                "aspect_desc": _aspect_label(ar),
                "aspect_source": ar_source,
            }
        )

    cell_h = HEADER_H + CELL_IMG
    for s_idx in range(0, count, TILES_PER_SHEET):
        chunk = list(range(s_idx, min(s_idx + TILES_PER_SHEET, count)))
        rows_needed = math.ceil(len(chunk) / GRID_COLS)
        canvas_w = GUTTER + GRID_COLS * (CELL_IMG + GUTTER)
        canvas_h = GUTTER + rows_needed * (cell_h + GUTTER)
        canvas = Image.new("RGB", (canvas_w, canvas_h), BG_COLOR)
        draw = ImageDraw.Draw(canvas)

        for local_idx, global_idx in enumerate(chunk):
            r, c = divmod(local_idx, GRID_COLS)
            x = GUTTER + c * (CELL_IMG + GUTTER)
            y = GUTTER + r * (cell_h + GUTTER)
            tile_num = global_idx + 1

            draw.rectangle(
                [x - 1, y - 1, x + CELL_IMG, y + cell_h],
                outline=BORDER_COLOR,
                fill=BG_COLOR,
            )
            draw.rectangle([x, y, x + CELL_IMG - 1, y + HEADER_H - 1], fill=(255, 255, 255))
            draw.line(
                [x, y + HEADER_H - 1, x + CELL_IMG - 1, y + HEADER_H - 1],
                fill=BORDER_COLOR,
            )

            txt = str(tile_num)
            bb = draw.textbbox((0, 0), txt, font=font_num)
            tx = x + (CELL_IMG - (bb[2] - bb[0])) // 2 - bb[0]
            ty = y + (HEADER_H - (bb[3] - bb[1])) // 2 - bb[1]
            draw.text((tx, ty), txt, fill=(0, 0, 0), font=font_num)

            with Image.open(io.BytesIO(thumb_bytes_list[global_idx])) as raw_im:
                im = raw_im.convert("RGB")
                if im.width > CELL_IMG or im.height > CELL_IMG:
                    im.thumbnail((CELL_IMG, CELL_IMG), Image.Resampling.LANCZOS)
                px = x + (CELL_IMG - im.width) // 2
                py = y + HEADER_H + (CELL_IMG - im.height) // 2
                canvas.paste(im, (px, py))

        buf = io.BytesIO()
        canvas.save(buf, "JPEG", quality=90)
        sheets_jpeg.append(buf.getvalue())

    return sheets_jpeg, tiles_meta


_SIDE_PREFIX_RE = re.compile(r"^([A-Za-z]{1,2})\d+$")
_TRIFOLD_TAG_RE = re.compile(r"\btri[- ]?fold\b", re.IGNORECASE)
GATEFOLD_SPREAD_ASPECT = (1.50, 2.55)
TRIFOLD_SPREAD_ASPECT = (2.55, 3.85)
TRIFOLD_AUTO_UPGRADE_MIN_ASPECT = 2.65
GATEFOLD_PANEL_ASPECT = (0.85, 1.18)
INNER_SLEEVE_ASPECT = (0.88, 1.14)


def extract_format_descriptions(formats: Sequence[dict[str, Any]] | None) -> list[str]:
    """Collect deduplicated format text and packaging descriptions (e.g. Gatefold, Box Set)."""
    out: list[str] = []
    seen: set[str] = set()
    for fmt in formats or ():
        if not isinstance(fmt, dict):
            continue
        candidates: list[Any] = []
        if fmt.get("text"):
            candidates.append(fmt["text"])
        candidates.extend(fmt.get("descriptions") or ())
        for raw in candidates:
            cleaned = str(raw or "").strip()
            if not cleaned:
                continue
            key = cleaned.casefold()
            if key not in seen:
                seen.add(key)
                out.append(cleaned)
    return out


def trim_notes_excerpt(notes: str | None, max_chars: int = 500) -> str:
    """Collapse whitespace and trim public Discogs release notes to at most max_chars."""
    if not isinstance(notes, str):
        return ""
    collapsed = re.sub(r"\s+", " ", notes).strip()
    if len(collapsed) <= max_chars:
        return collapsed
    cutoff = max(0, max_chars - 3)
    trimmed = collapsed[:cutoff]
    last_space = trimmed.rfind(" ")
    if last_space >= cutoff // 2:
        trimmed = trimmed[:last_space]
    return trimmed.rstrip(" ,;:-") + "..."


def extract_tracklist_side_headers(tracklist: Sequence[dict[str, Any]] | None) -> list[str]:
    """Extract tracklist heading lines and vinyl side prefixes (e.g. Side A, Side B)."""
    headings: list[str] = []
    seen_headings: set[str] = set()
    sides: list[str] = []
    seen_sides: set[str] = set()
    for item in tracklist or ():
        if not isinstance(item, dict):
            continue
        entry_type = str(item.get("type_") or item.get("type") or "track").strip().lower()
        if entry_type == "heading":
            title = re.sub(r"\s+", " ", str(item.get("title") or "")).strip()
            if title and title.casefold() not in seen_headings:
                seen_headings.add(title.casefold())
                headings.append(title[:80])
            continue
        pos = str(item.get("position") or "").strip()
        match = _SIDE_PREFIX_RE.match(pos)
        if match:
            label = f"Side {match.group(1).upper()}"
            if label.casefold() not in seen_sides:
                seen_sides.add(label.casefold())
                sides.append(label)
    combined: list[str] = []
    for entry in (*headings, *sides):
        if entry.casefold() not in {c.casefold() for c in combined}:
            combined.append(entry)
        if len(combined) >= 24:
            break
    return combined


def build_media_art_prompt(
    *,
    title: str,
    artists: Sequence[str],
    discs: Sequence[dict[str, Any]],
    tiles_meta: Sequence[dict[str, Any]],
    num_sheets: int,
    format_descriptions: Sequence[str] | None = None,
    notes: str | None = None,
    tracklist: Sequence[dict[str, Any]] | None = None,
) -> str:
    """Build the two-step classify-each-tile-first Vision LLM prompt."""
    discs_lines = "\n".join(f"- {d['label']}" for d in discs)
    aspect_lines = "\n".join(f"#{t['tile']}: {t['aspect_desc']}" for t in tiles_meta)
    artist_str = ", ".join(str(a) for a in artists if a) or "Unknown"
    n = len(tiles_meta)
    sheet_note = (
        "You are given 1 contact sheet image containing numbered gallery photos from Discogs "
        "(excluding the primary front cover)."
        if num_sheets == 1
        else f"You are given {num_sheets} contact sheet images containing numbered gallery "
        "photos from Discogs (excluding the primary front cover). Tile numbers run continuously "
        "across sheets."
    )
    context_lines: list[str] = []
    fmt_list = [str(f).strip() for f in (format_descriptions or ()) if str(f).strip()]
    if fmt_list:
        context_lines.append(f"Release formats/packaging: {', '.join(fmt_list)}")
    side_headers = extract_tracklist_side_headers(tracklist)
    if side_headers:
        context_lines.append(f"Tracklist side headers: {', '.join(side_headers)}")
    notes_excerpt = trim_notes_excerpt(notes, max_chars=500)
    if notes_excerpt:
        context_lines.append(f"Discogs notes excerpt: {notes_excerpt}")
    context_block = ("\n".join(context_lines) + "\n\n") if context_lines else ""

    return (
        f"{sheet_note}\n"
        f"Read each tile's white header number (1 to {n}) carefully.\n\n"
        f"Release: {title} — {artist_str}\n"
        "Expected physical discs:\n"
        f"{discs_lines}\n"
        f"{context_block}"
        "Aspect ratios (width/height from Discogs image dimensions):\n"
        f"{aspect_lines}\n\n"
        "Use the release format descriptions, notes excerpt, and tracklist side headers above "
        "to disambiguate gatefold interiors and printed inner sleeves from loose inserts or "
        "booklets.\n\n"
        "Perform a TWO-STEP classification and return a single strict JSON object "
        "(no markdown fences):\n\n"
        'STEP 1 — Classify EVERY tile independently in `"tiles"` '
        f"(one entry for every tile 1..{n}):\n"
        'Use ONLY these exact `"category"` values:\n'
        '- `"round_vinyl_disc"`: full circular vinyl record visible from outer rim to center '
        "label — there MUST be a wide band of vinyl grooves (at least half the radius, "
        "black/colored/splatter vinyl) surrounding a much smaller distinct inner circle "
        "(the center paper label, ~25–45% of the disc width) with a tiny pinpoint spindle "
        "hole (~2% of the disc width).\n"
        '- `"round_label_closeup"`: zoomed-in photo of the center paper label itself filling '
        ">55% (often 80–98%) of the frame width, with only a narrow vinyl border or dark vinyl "
        "corners outside it — NO wide vinyl groove band surrounds a smaller inner paper label. "
        'Text, logos, side markers ("-A", "Side A", tracklist), or full-bleed label artwork '
        "reach out toward the circle's outer edge, and the center spindle hole is noticeably "
        "large (~6–10% of the label width). A circular embossed pressing ring in the paper or "
        "an illustrated textless label is STILL `round_label_closeup`, NOT `round_vinyl_disc`. "
        "If one side of a release is a tight label close-up, sibling sides shot at the same "
        "zoom are also `round_label_closeup`.\n"
        '- `"picture_disc"`: full circular vinyl record with artwork printed across the grooved '
        "surface up to the rim (or release format specifies Picture Disc).\n"
        '- `"optical_disc"`: printed face of a CD/SACD/DVD/Blu-ray/MiniDisc.\n'
        '- `"cassette_shell"`: photo of the cassette tape shell itself (not the J-card/case).\n'
        '- `"outer_back_cover"`: full roughly-square outer back jacket/slipcase clearly showing '
        "tracklist, credits, or barcode across the full outer jacket (NOT zoomed barcode crops, "
        "spines, obi strips, promo cards, download cards, or plain front/inner art).\n"
        '- `"gatefold_spread"`: wide open horizontal spread across the interior fold of a '
        "2-panel gatefold jacket (two joined panels side-by-side with a center crease/spine, "
        "aspect ~1.50–2.54). Do NOT tag a 3-panel panoramic spread (>=2.55), a single square "
        "panel, a cassette shell, or a wide CD tray card as `gatefold_spread`.\n"
        '- `"trifold_spread"`: panoramic open horizontal spread across all 3 interior panels '
        "of a trifold jacket (three joined panels side-by-side with two vertical creases, "
        "aspect ~2.55–3.85). Do NOT tag narrow spines, obi strips (>3.85), or 2-panel spreads "
        "(<2.55) as `trifold_spread`.\n"
        '- `"gatefold_panel"`: single roughly-square left, center, OR right interior panel of '
        "an open gatefold or trifold jacket photographed separately (aspect ~0.85–1.18).\n"
        '- `"inner_sleeve"`: printed paper inner sleeve that holds a vinyl record (front or '
        "back face, roughly square aspect ~0.88–1.14), often showing lyrics, credits, artwork, "
        'or tracklist — **even if it has "SIDE A" / "SIDE B" / "DISC 1" printed on it!** '
        "Tag plain/generic white or black sleeves as `other`.\n"
        '- `"insert_or_booklet"`: loose lyric sheet, booklet page/spread, folded poster, '
        "art print, postcard, or promo insert (NOT a record-holding inner sleeve and NOT an "
        "attached gatefold jacket interior).\n"
        '- `"sticker_or_obi"`: hype/barcode/promo stickers, obi strips, download cards, or '
        "cropped barcode strips.\n"
        '- `"other"`: felt slipmats, plain/generic inner sleeves, front-cover duplicates, '
        "spines, boxes, loose packaging, or ambiguous non-disc photos.\n\n"
        'STEP 2 — Build `"assignments"` keeping EVERY tile strictly disjoint across ALL roles '
        "(`discs`, `back_cover`, `gatefold`, `inner_sleeves` — NEVER assign the same tile "
        "number to more than one role):\n"
        "- `discs`: use **ONLY** tiles classified in Step 1 as physical media "
        "(`round_vinyl_disc`, `round_label_closeup`, `picture_disc`, `optical_disc`, "
        "`cassette_shell`). Map each disc's `front` (first side: A, C, E, ...) and `back` "
        "(second side: B, D, F, ...) to an integer tile number or literal `null`. Never assign "
        "a `gatefold_spread`, `trifold_spread`, `gatefold_panel`, `inner_sleeve`, "
        "`insert_or_booklet`, "
        "`sticker_or_obi`, `outer_back_cover`, or `other` tile to a disc side.\n"
        "- **Duplicate-side rule:** Never assign both a `round_vinyl_disc` and a "
        "`round_label_closeup` of the **same side** (e.g., both Side A) as `front` and `back` "
        "— prefer `round_label_closeup` when both exist for the same side!\n"
        '- `back_cover`: set to an integer tile number classified as `"outer_back_cover"`, '
        "or literal `null` if none exists. Do NOT assume tile #1 is the back cover; return "
        "`null` unless a tile clearly shows tracklist, credits, or barcode across a full outer "
        "jacket.\n"
        '- `gatefold`: `{"spread": <int|null>, "left": <int|null>, "center": <int|null>, '
        '"right": <int|null>}`. '
        'If Step 1 classified a wide tile as `"trifold_spread"` (2.55–3.85) or '
        '`"gatefold_spread"` (1.50–2.54), assign that wide tile to `spread` (prefer '
        '`"trifold_spread"` if present; never pick a square tile) and leave '
        "`left`/`center`/`right` as `null`. Only when NO spread tile exists, use "
        "`left`+`right` (with `center: null`) for a 2-panel gatefold or "
        "`left`+`center`+`right` for a 3-panel trifold made of separate square "
        '`"gatefold_panel"` tiles (0.85–1.18), and leave `spread` as `null`. Never assign a '
        "lone single panel or an incomplete set without `right`; leave all four `null` ONLY "
        "if there is neither a spread tile nor a complete 2- or 3-panel set.\n"
        '- `inner_sleeves` (vinyl only; return `[]` for CD/cassette): '
        '`[{"disc": 1, "front": <int|null>, "back": <int|null>}, ...]` using ONLY square '
        '`"inner_sleeve"` tiles (0.88–1.14). Do NOT use `"insert_or_booklet"` or '
        '`"gatefold_panel"` tiles here. Return `[]` if notes say generic/plain inner sleeves '
        "only or no printed inner sleeve photos exist.\n"
        f'- Return `"tiles"` covering ALL {n} tiles (1..{n}) and `"assignments"` strictly '
        "matching this schema:\n\n"
        "{\n"
        '  "tiles": [\n'
        '    {"tile": 1, "category": "outer_back_cover"},\n'
        '    {"tile": 2, "category": "gatefold_spread"},\n'
        '    {"tile": 3, "category": "inner_sleeve"},\n'
        '    {"tile": 4, "category": "round_vinyl_disc"}\n'
        "  ],\n"
        '  "assignments": {\n'
        '    "discs": [\n'
        '      {"disc": 1, "front": 4, "back": null}\n'
        "    ],\n"
        '    "back_cover": 1,\n'
        '    "gatefold": {"spread": 2, "left": null, "center": null, "right": null},\n'
        '    "inner_sleeves": [\n'
        '      {"disc": 1, "front": 3, "back": null}\n'
        "    ]\n"
        "  }\n"
        "}"
    )


def _normalize_tile_slot(val: Any) -> int | None:
    if val is None:
        return None
    if isinstance(val, dict):
        t = val.get("tile")
        if t is None:
            return None
        if isinstance(t, int) and not isinstance(t, bool):
            return t
        return -999
    if isinstance(val, int) and not isinstance(val, bool):
        return val
    return -999


def validate_llm_assignments(
    parsed: dict[str, Any],
    *,
    kind: str,
    discs: Sequence[dict[str, Any]],
    tiles_meta: Sequence[dict[str, Any]],
    format_descriptions: Sequence[str] | None = None,
) -> dict[str, Any]:
    """Enforce Step-1 category, uniqueness, aspect-ratio, and format-override guards."""
    num_tiles = len(tiles_meta)
    expected_discs = len(discs)
    disc_by_num = {int(d["disc"]): d for d in discs}
    tmap = {int(t["tile"]): t for t in tiles_meta}

    tile_cats: dict[int, str] = {}
    raw_tiles = parsed.get("tiles")
    if isinstance(raw_tiles, list):
        for entry in raw_tiles:
            if not isinstance(entry, dict):
                continue
            t = entry.get("tile")
            cat = entry.get("category")
            if (
                isinstance(t, int)
                and not isinstance(t, bool)
                and 1 <= t <= num_tiles
                and isinstance(cat, str)
                and cat in ALL_CATEGORIES
            ):
                tile_cats[t] = cat

    assign = parsed.get("assignments")
    if not isinstance(assign, dict):
        assign = {}

    dropped: list[dict[str, Any]] = []
    overridden: list[dict[str, Any]] = []
    used: dict[int, str] = {}
    out_discs: list[dict[str, Any]] = []

    raw_discs = assign.get("discs")
    if isinstance(raw_discs, list):
        for entry in raw_discs:
            if not isinstance(entry, dict):
                continue
            dnum = entry.get("disc")
            if (
                not isinstance(dnum, int)
                or isinstance(dnum, bool)
                or not (1 <= dnum <= expected_discs)
            ):
                dropped.append({"where": f"disc={dnum}", "reason": "disc_out_of_range"})
                continue
            row: dict[str, Any] = {"disc": dnum, "front": None, "back": None}
            disc_meta = disc_by_num[dnum]
            for side in ("front", "back"):
                val = _normalize_tile_slot(entry.get(side))
                if val is None:
                    continue
                if val < 1 or val > num_tiles:
                    dropped.append(
                        {"where": f"d{dnum}.{side}", "tile": val, "reason": "tile_out_of_range"}
                    )
                    continue
                if val in used:
                    dropped.append(
                        {
                            "where": f"d{dnum}.{side}",
                            "tile": val,
                            "reason": f"duplicate_of_{used[val]}",
                        }
                    )
                    continue
                cat = tile_cats.get(val)
                if kind == "vinyl":
                    if cat not in VINYL_MEDIA_CATEGORIES:
                        dropped.append(
                            {
                                "where": f"d{dnum}.{side}",
                                "tile": val,
                                "reason": f"incompatible_category:{cat}",
                            }
                        )
                        continue
                elif kind == "optical":
                    if cat not in OPTICAL_COMPATIBLE_CATEGORIES:
                        dropped.append(
                            {
                                "where": f"d{dnum}.{side}",
                                "tile": val,
                                "reason": f"incompatible_category:{cat}",
                            }
                        )
                        continue
                    cat = "optical_disc"
                elif kind == "cassette":
                    if cat not in CASSETTE_MEDIA_CATEGORIES:
                        dropped.append(
                            {
                                "where": f"d{dnum}.{side}",
                                "tile": val,
                                "reason": f"incompatible_category:{cat}",
                            }
                        )
                        continue
                else:
                    continue

                ar = float(tmap[val]["aspect"])
                if cat == "round_label_closeup":
                    lo, hi = 0.68, 1.45
                elif cat in ("round_vinyl_disc", "picture_disc", "optical_disc"):
                    lo, hi = 0.72, 1.35
                elif cat == "cassette_shell":
                    lo, hi = 1.20, 1.95
                else:
                    lo, hi = 0.0, 99.0
                if not (lo <= ar <= hi):
                    dropped.append(
                        {
                            "where": f"d{dnum}.{side}",
                            "tile": val,
                            "reason": f"aspect_gate({cat},ar={ar:.2f})",
                        }
                    )
                    continue

                if (
                    kind == "vinyl"
                    and cat == "round_vinyl_disc"
                    and disc_meta.get("is_picture_disc")
                ):
                    cat = "picture_disc"
                    overridden.append(
                        {
                            "where": f"d{dnum}.{side}",
                            "tile": val,
                            "from": "round_vinyl_disc",
                            "to": "picture_disc",
                        }
                    )

                used[val] = f"d{dnum}.{side}"
                row[side] = {"tile": val, "kind": cat}
            out_discs.append(row)

    bc_val = _normalize_tile_slot(assign.get("back_cover"))
    out_bc: int | None = None
    if bc_val is not None:
        if bc_val < 1 or bc_val > num_tiles:
            dropped.append({"where": "back_cover", "tile": bc_val, "reason": "tile_out_of_range"})
        elif bc_val in used:
            dropped.append(
                {
                    "where": "back_cover",
                    "tile": bc_val,
                    "reason": f"duplicate_of_{used[bc_val]}",
                }
            )
        else:
            bc_cat = tile_cats.get(bc_val)
            ar = float(tmap[bc_val]["aspect"])
            if bc_cat != "outer_back_cover":
                dropped.append(
                    {"where": "back_cover", "tile": bc_val, "reason": f"bc_cat:{bc_cat}"}
                )
            elif not (0.70 <= ar <= 1.40):
                dropped.append(
                    {
                        "where": "back_cover",
                        "tile": bc_val,
                        "reason": f"aspect_gate(bc,ar={ar:.2f})",
                    }
                )
            else:
                used[bc_val] = "back_cover"
                out_bc = bc_val

    is_trifold_likely = kind == "vinyl" and (
        len(discs) >= 3
        or any(_TRIFOLD_TAG_RE.search(str(d.get("desc") or "")) for d in discs)
        or any(_TRIFOLD_TAG_RE.search(str(f or "")) for f in (format_descriptions or ()))
    )
    out_gatefold: dict[str, int | None] = {
        "spread": None,
        "left": None,
        "center": None,
        "right": None,
        "panels": 2,
    }
    raw_gf = assign.get("gatefold")
    if isinstance(raw_gf, dict):
        spread_val = _normalize_tile_slot(raw_gf.get("spread"))
        if spread_val is not None:
            if spread_val < 1 or spread_val > num_tiles:
                dropped.append(
                    {"where": "gatefold.spread", "tile": spread_val, "reason": "tile_out_of_range"}
                )
            elif spread_val in used:
                dropped.append(
                    {
                        "where": "gatefold.spread",
                        "tile": spread_val,
                        "reason": f"duplicate_of_{used[spread_val]}",
                    }
                )
            else:
                gf_cat = tile_cats.get(spread_val)
                ar = float(tmap[spread_val]["aspect"])
                if gf_cat == "trifold_spread":
                    if TRIFOLD_SPREAD_ASPECT[0] <= ar <= TRIFOLD_SPREAD_ASPECT[1]:
                        used[spread_val] = "gatefold.spread"
                        out_gatefold["spread"] = spread_val
                        out_gatefold["panels"] = 3
                    else:
                        dropped.append(
                            {
                                "where": "gatefold.spread",
                                "tile": spread_val,
                                "reason": f"aspect_gate(trifold_spread,ar={ar:.2f})",
                            }
                        )
                elif gf_cat == "gatefold_spread":
                    if GATEFOLD_SPREAD_ASPECT[0] <= ar < GATEFOLD_SPREAD_ASPECT[1]:
                        used[spread_val] = "gatefold.spread"
                        out_gatefold["spread"] = spread_val
                        out_gatefold["panels"] = 2
                    elif (
                        is_trifold_likely
                        and TRIFOLD_AUTO_UPGRADE_MIN_ASPECT <= ar <= TRIFOLD_SPREAD_ASPECT[1]
                    ):
                        overridden.append(
                            {
                                "where": "gatefold.spread",
                                "tile": spread_val,
                                "from": "gatefold_spread",
                                "to": "trifold_spread",
                            }
                        )
                        used[spread_val] = "gatefold.spread"
                        out_gatefold["spread"] = spread_val
                        out_gatefold["panels"] = 3
                    else:
                        dropped.append(
                            {
                                "where": "gatefold.spread",
                                "tile": spread_val,
                                "reason": f"aspect_gate(gatefold_spread,ar={ar:.2f})",
                            }
                        )
                else:
                    dropped.append(
                        {
                            "where": "gatefold.spread",
                            "tile": spread_val,
                            "reason": f"incompatible_category:{gf_cat}",
                        }
                    )

        for panel in ("left", "center", "right"):
            pval = _normalize_tile_slot(raw_gf.get(panel))
            if pval is None:
                continue
            if out_gatefold["spread"] is not None:
                dropped.append(
                    {
                        "where": f"gatefold.{panel}",
                        "tile": pval,
                        "reason": "mutually_exclusive_with_spread",
                    }
                )
                continue
            if pval < 1 or pval > num_tiles:
                dropped.append(
                    {"where": f"gatefold.{panel}", "tile": pval, "reason": "tile_out_of_range"}
                )
                continue
            if pval in used:
                dropped.append(
                    {
                        "where": f"gatefold.{panel}",
                        "tile": pval,
                        "reason": f"duplicate_of_{used[pval]}",
                    }
                )
                continue
            pcat = tile_cats.get(pval)
            ar = float(tmap[pval]["aspect"])
            if pcat != "gatefold_panel":
                dropped.append(
                    {
                        "where": f"gatefold.{panel}",
                        "tile": pval,
                        "reason": f"incompatible_category:{pcat}",
                    }
                )
                continue
            if not (GATEFOLD_PANEL_ASPECT[0] <= ar <= GATEFOLD_PANEL_ASPECT[1]):
                dropped.append(
                    {
                        "where": f"gatefold.{panel}",
                        "tile": pval,
                        "reason": f"aspect_gate(gatefold_panel,ar={ar:.2f})",
                    }
                )
                continue
            used[pval] = f"gatefold.{panel}"
            out_gatefold[panel] = pval

        if out_gatefold["spread"] is None:
            left_t = out_gatefold["left"]
            center_t = out_gatefold["center"]
            right_t = out_gatefold["right"]
            if left_t is not None and center_t is not None and right_t is not None:
                out_gatefold["panels"] = 3
            elif left_t is not None and center_t is None and right_t is not None:
                out_gatefold["panels"] = 2
            elif left_t is not None or center_t is not None or right_t is not None:
                # Reject incomplete/orphaned panel sets so lone square panels are never saved.
                orphan_reason = (
                    "right_without_left"
                    if (left_t is None and center_t is None and right_t is not None)
                    else "incomplete_gatefold_panels"
                )
                for panel in ("left", "center", "right"):
                    orphan_tile = out_gatefold[panel]
                    if orphan_tile is not None:
                        out_gatefold[panel] = None
                        used.pop(orphan_tile, None)
                        dropped.append(
                            {
                                "where": f"gatefold.{panel}",
                                "tile": orphan_tile,
                                "reason": orphan_reason,
                            }
                        )
                out_gatefold["panels"] = 2

    raw_gf_empty = not isinstance(raw_gf, dict) or all(
        _normalize_tile_slot(raw_gf.get(k)) is None for k in ("spread", "left", "center", "right")
    )
    out_gf_empty = all(out_gatefold[k] is None for k in ("spread", "left", "center", "right"))
    gf_spread_aspect_dropped = any(
        d.get("where") == "gatefold.spread"
        and str(d.get("reason") or "").startswith("aspect_gate(")
        for d in dropped
    )
    if kind == "vinyl" and out_gf_empty and (raw_gf_empty or gf_spread_aspect_dropped):
        trifold_candidates: list[int] = []
        gatefold_candidates: list[int] = []
        for t in sorted(tile_cats):
            if t in used:
                continue
            cat = tile_cats[t]
            ar = float(tmap[t]["aspect"])
            if (
                cat == "trifold_spread"
                and TRIFOLD_SPREAD_ASPECT[0] <= ar <= TRIFOLD_SPREAD_ASPECT[1]
            ):
                trifold_candidates.append(t)
            elif (
                cat == "gatefold_spread"
                and is_trifold_likely
                and TRIFOLD_AUTO_UPGRADE_MIN_ASPECT <= ar <= TRIFOLD_SPREAD_ASPECT[1]
            ):
                trifold_candidates.append(t)
            elif (
                cat == "gatefold_spread"
                and GATEFOLD_SPREAD_ASPECT[0] <= ar < GATEFOLD_SPREAD_ASPECT[1]
            ):
                gatefold_candidates.append(t)
        origin = "null" if raw_gf_empty else "dropped"
        if len(trifold_candidates) == 1:
            t = trifold_candidates[0]
            used[t] = "gatefold.spread"
            out_gatefold["spread"] = t
            out_gatefold["panels"] = 3
            overridden.append(
                {
                    "where": "gatefold.spread",
                    "tile": t,
                    "from": origin,
                    "to": "trifold_spread",
                }
            )
        elif not trifold_candidates and len(gatefold_candidates) == 1:
            t = gatefold_candidates[0]
            used[t] = "gatefold.spread"
            out_gatefold["spread"] = t
            out_gatefold["panels"] = 2
            overridden.append(
                {
                    "where": "gatefold.spread",
                    "tile": t,
                    "from": origin,
                    "to": "gatefold_spread",
                }
            )

    out_inner_sleeves: list[dict[str, Any]] = []
    raw_sleeves = assign.get("inner_sleeves")
    if kind == "vinyl" and isinstance(raw_sleeves, list):
        seen_sleeve_discs: set[int] = set()
        for entry in raw_sleeves:
            if not isinstance(entry, dict):
                continue
            dnum = entry.get("disc")
            if (
                not isinstance(dnum, int)
                or isinstance(dnum, bool)
                or not (1 <= dnum <= expected_discs)
            ):
                dropped.append(
                    {"where": f"inner_sleeves.disc={dnum}", "reason": "disc_out_of_range"}
                )
                continue
            if dnum in seen_sleeve_discs:
                dropped.append(
                    {"where": f"inner_sleeves.d{dnum}", "reason": "duplicate_disc_entry"}
                )
                continue
            seen_sleeve_discs.add(dnum)
            srow: dict[str, Any] = {"disc": dnum, "front": None, "back": None}
            for face in ("front", "back"):
                sval = _normalize_tile_slot(entry.get(face))
                if sval is None:
                    continue
                if sval < 1 or sval > num_tiles:
                    dropped.append(
                        {
                            "where": f"inner_sleeves.d{dnum}.{face}",
                            "tile": sval,
                            "reason": "tile_out_of_range",
                        }
                    )
                    continue
                if sval in used:
                    dropped.append(
                        {
                            "where": f"inner_sleeves.d{dnum}.{face}",
                            "tile": sval,
                            "reason": f"duplicate_of_{used[sval]}",
                        }
                    )
                    continue
                scat = tile_cats.get(sval)
                ar = float(tmap[sval]["aspect"])
                if scat != "inner_sleeve":
                    dropped.append(
                        {
                            "where": f"inner_sleeves.d{dnum}.{face}",
                            "tile": sval,
                            "reason": f"incompatible_category:{scat}",
                        }
                    )
                    continue
                if not (INNER_SLEEVE_ASPECT[0] <= ar <= INNER_SLEEVE_ASPECT[1]):
                    dropped.append(
                        {
                            "where": f"inner_sleeves.d{dnum}.{face}",
                            "tile": sval,
                            "reason": f"aspect_gate(inner_sleeve,ar={ar:.2f})",
                        }
                    )
                    continue
                used[sval] = f"inner_sleeves.d{dnum}.{face}"
                srow[face] = sval
            if srow["front"] is not None or srow["back"] is not None:
                out_inner_sleeves.append(srow)
        out_inner_sleeves.sort(key=lambda item: item["disc"])
    elif kind != "vinyl" and isinstance(raw_sleeves, list) and raw_sleeves:
        dropped.append({"where": "inner_sleeves", "reason": "vinyl_only"})

    return {
        "tile_cats": tile_cats,
        "discs": out_discs,
        "back_cover": out_bc,
        "gatefold": out_gatefold,
        "inner_sleeves": out_inner_sleeves,
        "dropped": dropped,
        "overridden": overridden,
    }


def _det_im(data: bytes) -> Image.Image:
    with Image.open(io.BytesIO(data)) as raw:
        im = raw.convert("RGB")
    im.thumbnail((128, 128), Image.Resampling.BILINEAR)
    return im.filter(ImageFilter.BoxBlur(1))


def _ring_cov(
    px: Any,
    size: tuple[int, int],
    cx: float,
    cy: float,
    r: int,
    edge_dist2: int = 36 * 36,
) -> float:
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
        if (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2 > edge_dist2:
            hits += 1
    return hits / _ANGLES if valid >= _ANGLES * 0.80 else 0.0


def _ring_mean_grad(px: Any, size: tuple[int, int], cx: float, cy: float, r: int) -> float:
    w, h = size
    total = valid = 0.0
    for c, s in zip(_COS, _SIN, strict=True):
        xi, yi = cx + (r - 2) * c, cy + (r - 2) * s
        xo, yo = cx + (r + 2) * c, cy + (r + 2) * s
        if not (0 <= xi < w and 0 <= yi < h and 0 <= xo < w and 0 <= yo < h):
            continue
        a = px[int(xi), int(yi)]
        b = px[int(xo), int(yo)]
        total += math.sqrt((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2)
        valid += 1
    return total / valid if valid >= _ANGLES * 0.80 else 0.0


def _best_ring(
    im: Image.Image,
    center: tuple[float, float],
    radii: tuple[float, float],
    span: int,
    step: int,
    edge_dist2: int = 36 * 36,
) -> tuple[float, int, float, float]:
    px = im.load()
    best = (0.0, 0, center[0], center[1])
    for dy in range(-span, span + 1, step):
        for dx in range(-span, span + 1, step):
            cx, cy = center[0] + dx, center[1] + dy
            for r in range(max(2, int(radii[0])), int(radii[1]) + 1):
                cov = _ring_cov(px, im.size, cx, cy, r, edge_dist2=edge_dist2)
                if (cov, r) > best[:2]:
                    best = (cov, r, cx, cy)
    return best


def _best_outermost_ring(
    im: Image.Image,
    center: tuple[float, float],
    radii: tuple[float, float],
    span: int,
    step: int,
    *,
    min_cov: float = 0.55,
    strong_floor: float = 0.65,
    edge_dist2: int = 32 * 32,
) -> tuple[float, int, float, float] | None:
    """Among inner-label rings meeting coverage thresholds, prefer the outermost strong edge."""
    px = im.load()
    candidates: list[tuple[float, int, float, float]] = []
    for dy in range(-span, span + 1, step):
        for dx in range(-span, span + 1, step):
            cx, cy = center[0] + dx, center[1] + dy
            for r in range(max(2, int(radii[0])), int(radii[1]) + 1):
                cov = _ring_cov(px, im.size, cx, cy, r, edge_dist2=edge_dist2)
                if cov >= min_cov:
                    candidates.append((cov, r, cx, cy))
    if not candidates:
        return None
    best_cov = max(c[0] for c in candidates)
    if best_cov >= strong_floor:
        cutoff = max(strong_floor, best_cov - 0.10)
        strong = [c for c in candidates if c[0] >= cutoff]
        return max(strong, key=lambda c: (c[1], c[0]))
    return max(candidates, key=lambda c: (c[0], c[1]))


def _plain_bg_disc(im: Image.Image, diff_tol: int = 10) -> tuple[float, float, float] | None:
    w, h = im.size
    m = min(w, h)
    px = im.load()
    corners = [px[x, y] for x, y in ((1, 1), (w - 2, 1), (1, h - 2), (w - 2, h - 2))]
    bg = tuple(sorted(c[i] for c in corners)[1] for i in range(3))
    if any(max(abs(c[i] - bg[i]) for i in range(3)) > 24 for c in corners):
        return None
    cx, cy = w / 2, h / 2
    radii: list[float] = []
    for c, s in zip(_COS, _SIN, strict=True):
        r = m * 0.50
        while r > m * 0.28:
            x, y = cx + r * c, cy + r * s
            if 0 <= x < w and 0 <= y < h:
                p = px[int(x), int(y)]
                if max(abs(p[i] - bg[i]) for i in range(3)) > diff_tol:
                    break
            r -= 0.5
        else:
            return None
        radii.append(r)
    core = sorted(radii)[8:-8]
    mean = sum(core) / len(core)
    if mean < m * 0.36 or (core[-1] - core[0]) / mean > 0.14:
        return None
    return (cx / w, cy / h, mean / min(w, h))


def _looks_like_closeup_not_whole_lp(
    det: Image.Image,
    data: bytes,
    cx: float,
    cy: float,
    r: float,
    lcov: float,
) -> bool:
    """Guard against mistaking a tight label close-up (e.g. pressing ring) for a whole LP."""
    dm = min(det.size)
    if r < dm * 0.41 or lcov >= 0.85:
        return False
    # Import lazily to avoid circular imports with app.services.media_art.
    from app.services.media_art import _ring_edge_density, find_disc

    fd = find_disc(data)
    if fd is not None and fd.label is not None:
        return False
    radii = (0.55 * r, 0.65 * r, 0.75 * r, 0.85 * r)
    outer_density = _ring_edge_density(det.load(), det.size, cx, cy, radii)
    if r >= dm * 0.45:
        if (
            fd is not None
            and fd.face is not None
            and fd.face[2] >= 0.45
            and outer_density >= 0.05
        ):
            return True
        return outer_density >= 0.10
    return outer_density >= 0.11


def _encode_jpeg(im: Image.Image) -> bytes:
    out_im = im.copy()
    out_im.thumbnail((SAVED_MAX_PX, SAVED_MAX_PX), Image.Resampling.LANCZOS)
    buf = io.BytesIO()
    out_im.save(buf, "JPEG", quality=88, optimize=True)
    return buf.getvalue()


def _clamp_circle_meta(cx_n: float, cy_n: float, r_n_min: float) -> tuple[float, float, float]:
    return (
        max(0.0, min(1.0, float(cx_n))),
        max(0.0, min(1.0, float(cy_n))),
        max(0.03, min(1.0, float(r_n_min))),
    )


def _crop_llm_media_image_core(
    data: bytes, kind: str
) -> tuple[bytes, tuple[int, int, int, int], str, tuple[float, float, float]]:
    """Crop a Vision-LLM-classified media photo; returns (jpeg, box, method, (cx, cy, r))."""
    with Image.open(io.BytesIO(data)) as raw:
        full = raw.convert("RGB")
    fw, fh = full.size
    fm = min(fw, fh)

    if kind in ("cassette_shell", "outer_back_cover", "back_cover"):
        return _encode_jpeg(full), (0, 0, fw, fh), "full", (0.5, 0.5, 0.5)

    det = _det_im(data)
    dw, dh = det.size
    dm = min(dw, dh)
    min_lbl_r = max(2, math.ceil(dm * 0.145))

    def circle_to_box(cx_n: float, cy_n: float, r_n_min: float) -> tuple[int, int, int, int]:
        cx = cx_n * fw
        cy = cy_n * fh
        r = r_n_min * fm
        x1 = max(0, round(cx - r))
        y1 = max(0, round(cy - r))
        x2 = min(fw, round(cx + r))
        y2 = min(fh, round(cy + r))
        return (x1, y1, x2, y2)

    if kind == "round_label_closeup":
        cov, r, cx, cy = _best_ring(
            det,
            (dw / 2, dh / 2),
            (dm * 0.33, dm * 0.50),
            max(3, int(dm * 0.10)),
            2,
            edge_dist2=30 * 30,
        )
        if cov >= 0.45:
            meta = _clamp_circle_meta(cx / dw, cy / dh, r / dm)
            box = circle_to_box(*meta)
            return _encode_jpeg(full.crop(box)), box, f"lbl_ring({cov:.2f},r={r / dm:.2f})", meta
        side = fm
        x1 = (fw - side) // 2
        y1 = (fh - side) // 2
        box = (x1, y1, x1 + side, y1 + side)
        return _encode_jpeg(full.crop(box)), box, f"lbl_sq({cov:.2f})", (0.5, 0.5, 0.5)

    if kind in ("picture_disc", "optical_disc"):
        cov, r, cx, cy = _best_ring(
            det,
            (dw / 2, dh / 2),
            (dm * 0.35, dm * 0.50),
            max(3, int(dm * 0.10)),
            2,
            edge_dist2=28 * 28,
        )
        # Polish 4: raise outer r floor when coverage is weak on dark picture discs.
        if cov >= 0.65 or (cov >= 0.45 and r >= dm * 0.42):
            meta = _clamp_circle_meta(cx / dw, cy / dh, r / dm)
            box = circle_to_box(*meta)
            return (
                _encode_jpeg(full.crop(box)),
                box,
                f"outer_ring({cov:.2f},r={r / dm:.2f})",
                meta,
            )
        plain = _plain_bg_disc(det, diff_tol=10)
        if plain is not None:
            meta = _clamp_circle_meta(*plain)
            box = circle_to_box(*meta)
            return _encode_jpeg(full.crop(box)), box, f"plain_bg(r={plain[2]:.2f})", meta
        meta = (0.5, 0.5, 0.48)
        box = circle_to_box(*meta)
        return _encode_jpeg(full.crop(box)), box, f"fb_r48({cov:.2f})", meta

    # round_vinyl_disc:
    cov, r, cx, cy = _best_ring(
        det,
        (dw / 2, dh / 2),
        (dm * 0.38, dm * 0.50),
        max(3, int(dm * 0.10)),
        2,
        edge_dist2=28 * 28,
    )
    outer_ok = cov >= 0.42
    outer_src = f"or{cov:.2f}"
    if not outer_ok:
        plain = _plain_bg_disc(det, diff_tol=10)
        if plain is not None:
            cx, cy, r = plain[0] * dw, plain[1] * dh, plain[2] * dm
            outer_ok = True
            outer_src = "obg"

    if outer_ok:
        lo_r = max(min_lbl_r, int(r * 0.27))
        hi_r = max(lo_r + 1, int(r * 0.45))
        # Polish 1: prefer the outermost strong label edge so decorative rings don't clip labels.
        inner = _best_outermost_ring(
            det,
            (cx, cy),
            (lo_r, hi_r),
            max(2, int(dm * 0.04)),
            1,
            min_cov=0.55,
            strong_floor=0.65,
            edge_dist2=32 * 32,
        )
        lcov = inner[0] if inner is not None else 0.0
        if _looks_like_closeup_not_whole_lp(det, data, cx, cy, r, lcov):
            meta = _clamp_circle_meta(cx / dw, cy / dh, r / dm)
            box = circle_to_box(*meta)
            return (
                _encode_jpeg(full.crop(box)),
                box,
                f"auto_cu_guard({outer_src},lc={lcov:.2f},r={r / dm:.2f})",
                meta,
            )
        if inner is not None:
            lcov, lr, lcx, lcy = inner
            meta = _clamp_circle_meta(lcx / dw, lcy / dh, lr / dm)
            box = circle_to_box(*meta)
            return (
                _encode_jpeg(full.crop(box)),
                box,
                f"{outer_src}->ir({lcov:.2f},r={lr / dm:.2f})",
                meta,
            )
        # Polish 3: tighten high-contrast inner-label center drift to +/-2px around outer center.
        px = det.load()
        best = (0.0, 0, cx, cy)
        for dy in range(-2, 3, 1):
            for dx in range(-2, 3, 1):
                x0, y0 = cx + dx, cy + dy
                for rr in range(lo_r, hi_r + 1):
                    g = _ring_mean_grad(px, det.size, x0, y0, rr)
                    if g > best[0]:
                        best = (g, rr, x0, y0)
        if best[0] >= 28.0:
            meta = _clamp_circle_meta(best[2] / dw, best[3] / dh, best[1] / dm)
            box = circle_to_box(*meta)
            return (
                _encode_jpeg(full.crop(box)),
                box,
                f"{outer_src}->hc({best[0]:.0f},r={best[1] / dm:.2f})",
                meta,
            )

    # Direct centered inner-label search with min_lbl_r floor (avoids spindle glare).
    dcov, dr, dcx, dcy = _best_ring(
        det,
        (dw / 2, dh / 2),
        (min_lbl_r, dm * 0.30),
        max(3, int(dm * 0.06)),
        1,
        edge_dist2=32 * 32,
    )
    if dcov >= 0.55:
        meta = _clamp_circle_meta(dcx / dw, dcy / dh, dr / dm)
        box = circle_to_box(*meta)
        return _encode_jpeg(full.crop(box)), box, f"dir_ir({dcov:.2f},r={dr / dm:.2f})", meta

    # If no outer rim exists and a huge circle fills the frame, treat as a label closeup.
    if not outer_ok:
        hcov, hr, hcx, hcy = _best_ring(
            det,
            (dw / 2, dh / 2),
            (dm * 0.35, dm * 0.50),
            max(3, int(dm * 0.10)),
            2,
            edge_dist2=30 * 30,
        )
        if hcov >= 0.45:
            meta = _clamp_circle_meta(hcx / dw, hcy / dh, hr / dm)
            box = circle_to_box(*meta)
            return _encode_jpeg(full.crop(box)), box, f"auto_lbl({hcov:.2f},r={hr / dm:.2f})", meta

    # Polish 2: center fallback crop on detected outer disc (cx, cy) when outer_ok is True.
    if outer_ok:
        meta = _clamp_circle_meta(cx / dw, cy / dh, 0.175 * (r / (0.48 * dm)))
        box = circle_to_box(*meta)
        return _encode_jpeg(full.crop(box)), box, f"fb175_outer({outer_src})", meta
    meta = (0.5, 0.5, 0.175)
    box = circle_to_box(*meta)
    return _encode_jpeg(full.crop(box)), box, f"fb175({outer_src})", meta


def crop_llm_media_image_debug(
    data: bytes, kind: str
) -> tuple[bytes, tuple[int, int, int, int], str]:
    """Crop a Vision-LLM-classified media photo; returns (jpeg_bytes, full_res_box, method)."""
    jpeg, box, method, _meta = _crop_llm_media_image_core(data, kind)
    return jpeg, box, method


def crop_llm_media_image_with_meta(
    data: bytes, kind: str
) -> tuple[bytes, tuple[float, float, float]]:
    """Crop a Vision-LLM-classified media photo; returns (jpeg_bytes, (cx, cy, r_min))."""
    jpeg, _box, _method, meta = _crop_llm_media_image_core(data, kind)
    return jpeg, meta


def crop_llm_media_image(data: bytes, kind: str) -> bytes:
    """Crop a Vision-LLM-classified media photo and return JPEG bytes (max 640px, q=88)."""
    jpeg, _box, _method, _meta = _crop_llm_media_image_core(data, kind)
    return jpeg


def build_circle_autofit_prompt(target: str) -> str:
    """Build the 1-pass Vision LLM prompt returning a normalized 0..1000 bounding box."""
    if target == "label":
        subject = (
            "the circular printed CENTER LABEL of the vinyl record "
            "(NOT the outer vinyl grooves, NOT the black/colored/clear vinyl edge, and NOT an "
            "inner logo or pressing ring — capture the full circular paper label right up to its "
            "outer boundary including all rim text and artwork)"
        )
    elif target == "disc":
        subject = (
            "the FULL circular picture disc edge-to-edge "
            "(NOT an inner mask/artwork circle or inner contour — capture the entire outer round "
            "edge of the disc itself)"
        )
    else:
        raise ValueError(f"Unsupported autofit target: {target}")
    return (
        f"Locate {subject} in this photograph.\n"
        "Return a tight square-ish bounding box in normalized 0..1000 coordinates "
        "(0=top/left, 1000=bottom/right).\n"
        "Respond with a single strict JSON object only (no markdown fences):\n"
        '{"box_2d": [ymin, xmin, ymax, xmax], "confidence": 0.0, "note": "short reason"}'
    )


def encode_autofit_jpeg(
    raw_bytes: bytes,
    max_px: int = 512,
    quality: int = 85,
) -> tuple[bytes, int, int]:
    """Encode an RGB thumbnail JPEG for Vision LLM autofit; returns (jpeg, orig_w, orig_h)."""
    with Image.open(io.BytesIO(raw_bytes)) as opened:
        im = opened.convert("RGB")
        orig_w, orig_h = im.size
        if orig_w <= 0 or orig_h <= 0:
            raise ValueError("Source image has invalid dimensions")
        im.thumbnail((max_px, max_px), Image.Resampling.LANCZOS)
        buf = io.BytesIO()
        im.save(buf, "JPEG", quality=quality, optimize=True)
    return buf.getvalue(), orig_w, orig_h


def _is_finite_number(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def parse_circle_autofit_box(
    parsed: dict[str, Any],
    fw: int,
    fh: int,
) -> tuple[float, float, float, float, str]:
    """Parse flat or single-nested box_2d into (cx, cy, r_min, confidence, note)."""
    if not isinstance(parsed, dict) or fw <= 0 or fh <= 0:
        raise ValueError("AI returned an unusable crop box; adjust manually")
    box = parsed.get("box_2d")
    # Unwrap single-nested [[ymin, xmin, ymax, xmax]] returned intermittently by Gemini Flash-Lite.
    if isinstance(box, list) and len(box) == 1 and isinstance(box[0], list):
        box = box[0]
    if not isinstance(box, list) or len(box) != 4 or not all(_is_finite_number(v) for v in box):
        raise ValueError("AI returned an unusable crop box; adjust manually")

    y0 = max(0.0, min(1000.0, float(box[0])))
    x0 = max(0.0, min(1000.0, float(box[1])))
    y1 = max(0.0, min(1000.0, float(box[2])))
    x1 = max(0.0, min(1000.0, float(box[3])))
    ymin, ymax = sorted((y0, y1))
    xmin, xmax = sorted((x0, x1))

    bw_px = (xmax - xmin) / 1000.0 * fw
    bh_px = (ymax - ymin) / 1000.0 * fh
    if bw_px <= 0.0 or bh_px <= 0.0:
        raise ValueError("AI returned an unusable crop box; adjust manually")
    if max(bw_px, bh_px) / min(bw_px, bh_px) > 1.75:
        raise ValueError("AI returned an unusable crop box; adjust manually")

    cx_px = (xmin + xmax) / 2000.0 * fw
    cy_px = (ymin + ymax) / 2000.0 * fh
    r_px = (bw_px + bh_px) / 4.0
    cx = cx_px / fw
    cy = cy_px / fh
    r = r_px / min(fw, fh)
    if r < 0.03 or r > 0.95:
        raise ValueError("AI returned an unusable crop box; adjust manually")

    raw_conf = parsed.get("confidence")
    confidence = max(0.0, min(1.0, float(raw_conf))) if _is_finite_number(raw_conf) else 0.0
    raw_note = parsed.get("note")
    note = raw_note.strip()[:200] if isinstance(raw_note, str) else ""
    return (
        round(cx, 4),
        round(cy, 4),
        round(r, 4),
        round(confidence, 3),
        note,
    )


def snap_circle_to_edge(
    raw_bytes: bytes,
    cx_norm: float,
    cy_norm: float,
    r_norm: float,
    *,
    min_cov: float = 0.55,
) -> dict[str, Any]:
    """Refine a rough AI circle via a constrained ring search around its perimeter."""
    with Image.open(io.BytesIO(raw_bytes)) as opened:
        fw, fh = opened.size
    det = _det_im(raw_bytes)
    dw, dh = det.size
    if fw <= 0 or fh <= 0 or dw <= 0 or dh <= 0:
        return {
            "snapped": False,
            "cov": 0.0,
            "cx": round(cx_norm, 4),
            "cy": round(cy_norm, 4),
            "r": round(r_norm, 4),
        }

    sx = dw / fw
    sy = dh / fh
    sm = (sx + sy) / 2.0
    min_f = min(fw, fh)
    cx_d = cx_norm * fw * sx
    cy_d = cy_norm * fh * sy
    r_d = r_norm * min_f * sm

    span = max(2, min(8, round(r_d * 0.10)))
    lo_r = max(4, round(r_d * 0.88))
    hi_r = max(lo_r + 1, round(r_d * 1.12))
    cov, sr, scx, scy = _best_ring(
        det,
        (cx_d, cy_d),
        (lo_r, hi_r),
        span,
        1,
        edge_dist2=32 * 32,
    )

    out_cx = max(0.0, min(1.0, (scx / sx) / fw))
    out_cy = max(0.0, min(1.0, (scy / sy) / fh))
    out_r = max(0.03, min(1.0, (sr / sm) / min_f))
    return {
        "snapped": cov >= min_cov,
        "cov": round(float(cov), 3),
        "cx": round(out_cx, 4),
        "cy": round(out_cy, 4),
        "r": round(out_r, 4),
    }
