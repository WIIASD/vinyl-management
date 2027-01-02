from __future__ import annotations

import asyncio
import html
import json
import logging
import os
import re
import shutil
import threading
from pathlib import Path
from typing import Any

from app.db import VinylStore, resolve_archive_title, utc_now_iso
from app.models import discogs_image_url
from app.services.cover_service import (
    ALLOWED_THUMB_WIDTHS,
    effective_cover_url,
    ensure_cover_thumbnail,
)
from app.services.media import (
    is_non_vinyl_release,
    is_vinyl_format,
    other_medium,
    release_other_medium,
    shelf_releases,
)
from app.services.media_art import (
    effective_back_cover,
    effective_gatefold,
    effective_inner_sleeves,
    media_art_enabled,
    media_art_files,
    media_art_urls,
    vinyl_sleeve_count,
)
from app.services.palette import (
    TRUE_PALETTES_CACHE_NAME,
    extract_true_cover_colors,
    load_true_palettes_cache,
)
from app.services.plex_service import plex_release_urls
from app.services.preview_service import (
    infer_external_listen_label,
    is_valid_external_listen_url,
    is_valid_preview_url,
)
from app.services.valuation import extract_clean_artists, extract_format_tags
from app.services.year_in_vinyl import compute_year_in_vinyl, is_narrative_public_safe

logger = logging.getLogger(__name__)


def _format_qty(fmt: dict[str, Any]) -> int:
    raw_qty = fmt.get("qty")
    try:
        qty = int(str(raw_qty).strip()) if raw_qty is not None else 1
    except (TypeError, ValueError):
        qty = 1
    return max(1, qty)


def _count_release_discs(
    formats: list[dict[str, Any]],
    pressing_override: dict[str, Any] | None,
) -> int:
    if pressing_override and isinstance(pressing_override.get("discs"), list):
        override_count = len(pressing_override["discs"])
        if override_count > 0:
            return min(override_count, 64)
    medium = release_other_medium(formats)
    counted = (
        [fmt for fmt in formats if other_medium(fmt) == medium]
        if medium
        else [fmt for fmt in formats if is_vinyl_format(fmt)]
    )
    return max(1, sum(_format_qty(fmt) for fmt in counted))


def _atomic_write_bytes(dest: Path, data: bytes) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.parent / f".{dest.name}.tmp.{os.getpid()}.{threading.get_ident()}"
    try:
        with tmp.open("wb") as f:
            f.write(data)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, dest)
    except Exception:
        try:
            tmp.unlink(missing_ok=True)
        except OSError:
            pass
        raise


def _atomic_copy_file(src: Path, dest: Path) -> bool:
    """Copy src to dest atomically if missing or size/mtime differs. Returns True if copied."""
    dest.parent.mkdir(parents=True, exist_ok=True)
    src_stat = src.stat()
    if dest.is_file():
        dest_stat = dest.stat()
        if dest_stat.st_size == src_stat.st_size and int(dest_stat.st_mtime) == int(
            src_stat.st_mtime
        ):
            return False
    tmp = dest.parent / f".{dest.name}.tmp.{os.getpid()}.{threading.get_ident()}"
    try:
        shutil.copy2(src, tmp)
        os.replace(tmp, dest)
        return True
    except Exception:
        try:
            tmp.unlink(missing_ok=True)
        except OSError:
            pass
        raise


def _safe_filename(name: str) -> str | None:
    cleaned = Path(name).name
    if not cleaned or cleaned != name or cleaned in {".", ".."}:
        return None
    return cleaned


def _sanitize_labels(raw_labels: Any) -> list[dict[str, str | None]]:
    out: list[dict[str, str | None]] = []
    if not isinstance(raw_labels, list):
        return out
    for lbl in raw_labels:
        if not isinstance(lbl, dict):
            continue
        name = str(lbl.get("name") or "").strip()
        if not name:
            continue
        raw_catno = lbl.get("catno")
        catno = str(raw_catno).strip() if raw_catno else None
        out.append({"name": name, "catno": catno})
    return out


def _sanitize_formats(raw_formats: Any) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    if not isinstance(raw_formats, list):
        return out
    for fmt in raw_formats:
        if not isinstance(fmt, dict):
            continue
        descs = [str(d).strip() for d in (fmt.get("descriptions") or []) if str(d).strip()]
        out.append(
            {
                "name": str(fmt["name"]).strip() if fmt.get("name") else None,
                "qty": str(fmt["qty"]).strip() if fmt.get("qty") is not None else None,
                "text": str(fmt["text"]).strip() if fmt.get("text") else None,
                "descriptions": descs,
            }
        )
    return out


def _sanitize_tracklist(
    raw_tracklist: Any,
    previews_by_index: dict[int, dict[str, Any]] | None = None,
) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    if not isinstance(raw_tracklist, list):
        return out
    for idx, tr in enumerate(raw_tracklist):
        if not isinstance(tr, dict):
            continue
        title = str(tr.get("title") or "").strip()
        if not title:
            continue
        entry: dict[str, Any] = {
            "position": str(tr.get("position") or "").strip(),
            "title": title,
            "duration": str(tr.get("duration") or "").strip(),
            "type": str(tr.get("type") or "track").strip() or "track",
        }
        if previews_by_index and entry["type"] != "heading":
            pv = previews_by_index.get(idx)
            url = str(pv.get("preview_url") or "").strip() if pv else ""
            if is_valid_preview_url(url):
                entry["preview_url"] = url
        out.append(entry)
    return out


def _sanitize_videos(raw_videos: Any) -> list[dict[str, str]]:
    out: list[dict[str, str]] = []
    if not isinstance(raw_videos, list):
        return out
    for v in raw_videos:
        if not isinstance(v, dict):
            continue
        url = str(v.get("url") or "").strip()
        if not url.startswith(("https://", "http://")):
            continue
        out.append({"title": str(v.get("title") or "").strip() or url, "url": url})
    return out


_VALID_SIDE_ART_MODES = frozenset({"label", "full", "blank"})


def _sanitize_pressing_override(
    release_id: int,
    raw_override: dict[str, Any] | None,
) -> dict[str, Any] | None:
    if not raw_override or not isinstance(raw_override.get("discs"), list):
        return None
    discs: list[dict[str, Any]] = []
    for d in raw_override["discs"]:
        if not isinstance(d, dict):
            continue
        discs.append(
            {
                "label": str(d.get("label") or "").strip(),
                "finish": str(d.get("finish") or "black").strip(),
                "base": str(d.get("base") or "#151619").strip(),
                "secondary": str(d.get("secondary") or "#151619").strip(),
                "tertiary": str(d["tertiary"]).strip() if d.get("tertiary") else None,
                "label_color": str(d["label_color"]).strip() if d.get("label_color") else None,
                "front_image": discogs_image_url(d.get("front_image")),
                "back_image": discogs_image_url(d.get("back_image")),
                "single_sided": bool(d.get("single_sided", False)),
                "front_art_mode": (
                    d.get("front_art_mode")
                    if d.get("front_art_mode") in _VALID_SIDE_ART_MODES
                    else None
                ),
                "back_art_mode": (
                    d.get("back_art_mode")
                    if d.get("back_art_mode") in _VALID_SIDE_ART_MODES
                    else None
                ),
            }
        )
    if not discs:
        return None
    raw_pkg = raw_override.get("packaging")
    return {
        "release_id": release_id,
        "packaging": str(raw_pkg).strip() if raw_pkg else None,
        "discs": discs,
        "updated_at": "",
    }


def _sanitize_edition(raw_edition: dict[str, Any] | None) -> dict[str, Any] | None:
    if not raw_edition or not isinstance(raw_edition, dict):
        return None
    raw_num = raw_edition.get("edition_number")
    num = str(raw_num).strip() if raw_num is not None else ""
    edition_number = num or None
    raw_total = raw_edition.get("edition_total")
    edition_total: int | None = None
    if isinstance(raw_total, int) and not isinstance(raw_total, bool) and raw_total > 0:
        edition_total = raw_total
    if edition_number is None and edition_total is None:
        return None
    return {
        "edition_number": edition_number,
        "edition_total": edition_total,
    }


def _format_stub_edition(edition: Any) -> str | None:
    if not isinstance(edition, dict):
        return None
    raw_num = edition.get("edition_number")
    num = str(raw_num).strip() if raw_num is not None else ""
    raw_total = edition.get("edition_total")
    total = (
        raw_total
        if isinstance(raw_total, int) and not isinstance(raw_total, bool) and raw_total > 0
        else None
    )
    if num and total is not None:
        return f"#{num} / {total}"
    if num:
        return f"#{num}"
    if total is not None:
        return f"Ltd. {total}"
    return None


def _sanitize_public_url(raw: str | None) -> str | None:
    if not raw:
        return None
    cleaned = raw.strip()
    return cleaned if cleaned.startswith(("https://", "http://")) else None


_HEX_COLOR_RE = re.compile(r"^#[0-9a-fA-F]{6}$")
_VARIOUS_ARTIST_NAMES = frozenset({"various", "various artists"})


def _resolve_stub_image_url(cover_url: str | None, public_url: str | None) -> str | None:
    if not cover_url:
        return None
    cleaned = cover_url.strip()
    if cleaned.startswith(("https://", "http://")):
        return cleaned
    if cleaned.startswith("./covers/"):
        rel = cleaned[2:]
        return f"{public_url}/{rel}" if public_url else f"/{rel}"
    return None


def _format_stub_pkg_summary(formats: list[dict[str, Any]], disc_count: int) -> str:
    tags = extract_format_tags(formats)
    is_box = "Box Set" in tags
    medium = release_other_medium(formats)
    if medium is None:
        base = f"{disc_count}×LP" if disc_count > 1 else "LP"
    else:
        base = f"{disc_count}×{medium[1]}" if disc_count > 1 else medium[0]
    return f"{base} Box Set" if is_box else base


def _build_release_stub_html(
    item: dict[str, Any],
    *,
    site_title: str,
    public_url: str | None,
) -> bytes:
    """Render a minimal static HTML page with Open Graph tags and SPA hash redirect."""
    rid = int(item["release_id"])
    raw_title = str(item.get("title") or "").strip() or f"Release {rid}"
    artists = [
        a
        for a in extract_clean_artists(item.get("artists"))
        if a.casefold() not in _VARIOUS_ARTIST_NAMES
    ]
    artist_str = ", ".join(artists)
    og_title = f"{raw_title} — {artist_str}" if artist_str else raw_title

    formats = item.get("formats") if isinstance(item.get("formats"), list) else []
    disc_count = max(1, int(item.get("disc_count") or 1))
    desc_parts = [_format_stub_pkg_summary(formats, disc_count)]

    raw_year = item.get("year")
    if isinstance(raw_year, int) and raw_year > 0:
        desc_parts.append(str(raw_year))

    edition_stamp = _format_stub_edition(item.get("edition"))
    if edition_stamp:
        desc_parts.append(f"Edition {edition_stamp}")

    series_obj = item.get("series") if isinstance(item.get("series"), dict) else None
    series_name = str(series_obj.get("name") or "").strip() if series_obj else ""
    if series_name:
        desc_parts.append(series_name)

    styles = [str(s).strip() for s in (item.get("styles") or []) if str(s).strip()][:2]
    desc_parts.extend(styles)

    raw_tracks = item.get("tracklist") if isinstance(item.get("tracklist"), list) else []
    playable_tracks = [
        t for t in raw_tracks if isinstance(t, dict) and str(t.get("type") or "track") != "heading"
    ]
    track_count = len(playable_tracks)
    if track_count > 0:
        desc_parts.append("1 track" if track_count == 1 else f"{track_count} tracks")

    has_previews = any(
        isinstance(t.get("preview_url"), str) and is_valid_preview_url(t["preview_url"])
        for t in playable_tracks
    )
    if has_previews:
        desc_parts.append("audio previews")

    og_desc = " · ".join(desc_parts)

    palette = item.get("cover_palette") if isinstance(item.get("cover_palette"), dict) else None
    raw_primary = str(palette.get("primary") or "").strip() if palette else ""
    theme_color = raw_primary if _HEX_COLOR_RE.match(raw_primary) else "#171411"

    image_url = _resolve_stub_image_url(
        str(item.get("cover_image") or "").strip() or None,
        public_url,
    )
    clean_site_title = site_title.strip() or "Vinyl Archive"

    esc_title = html.escape(og_title, quote=True)
    esc_site = html.escape(clean_site_title, quote=True)
    esc_desc = html.escape(og_desc, quote=True)
    target_hash = f"../../#/release/{rid}"

    head_lines = [
        "<!doctype html>",
        '<html lang="en">',
        "<head>",
        '<meta charset="utf-8" />',
        '<meta name="viewport" content="width=device-width, initial-scale=1" />',
        f"<title>{esc_title} | {esc_site}</title>",
        f'<meta name="description" content="{esc_desc}" />',
        f'<meta name="theme-color" content="{theme_color}" />',
        '<meta name="referrer" content="no-referrer" />',
        '<meta property="og:type" content="music.album" />',
        f'<meta property="og:site_name" content="{esc_site}" />',
        f'<meta property="og:title" content="{esc_title}" />',
        f'<meta property="og:description" content="{esc_desc}" />',
    ]
    if public_url:
        canonical = html.escape(f"{public_url}/release/{rid}/", quote=True)
        head_lines.append(f'<link rel="canonical" href="{canonical}" />')
        head_lines.append(f'<meta property="og:url" content="{canonical}" />')

    if image_url:
        esc_image = html.escape(image_url, quote=True)
        head_lines.extend(
            [
                f'<meta property="og:image" content="{esc_image}" />',
                f'<meta property="og:image:alt" content="{esc_title}" />',
                '<meta name="twitter:card" content="summary_large_image" />',
                f'<meta name="twitter:image" content="{esc_image}" />',
            ]
        )
    else:
        head_lines.append('<meta name="twitter:card" content="summary" />')

    head_lines.extend(
        [
            f'<meta name="twitter:title" content="{esc_title}" />',
            f'<meta name="twitter:description" content="{esc_desc}" />',
            f'<meta http-equiv="refresh" content="0;url={target_hash}" />',
            (
                '<script>(function(){var p=location.pathname.replace('
                r'/\/release\/\d+\/?(?:index\.html)?$/,"/");'
                f'location.replace(p+"#/release/{rid}"+location.search);}})();</script>'
            ),
            "</head>",
            (
                '<body style="margin:0;min-height:100vh;display:flex;align-items:center;'
                'justify-content:center;background:#171411;color:#f2ece1;'
                'font-family:Georgia,serif;padding:24px;text-align:center;">'
                "<main>"
                f'<h1 style="margin:0 0 8px;font-size:22px;font-weight:500;">{esc_title}</h1>'
                f'<p style="margin:0 0 18px;font-size:13px;color:#a39686;">{esc_desc}</p>'
                f'<a href="{target_hash}" style="color:#d6a054;text-decoration:none;'
                'border-bottom:1px solid #d6a054;font-size:12px;letter-spacing:0.08em;'
                'text-transform:uppercase;">Open in archive</a>'
                "</main></body></html>"
            ),
        ]
    )
    return "\n".join(head_lines).encode("utf-8")


def build_showcase_payload(
    store: VinylStore,
    *,
    covers_dir: Path,
    title: str = "Vinyl Archive",
    github_url: str | None = None,
) -> tuple[dict[str, Any], dict[str, Path]]:
    """Build a strict allowlist public showcase JSON payload and cover file mapping.

    Label, disc and shell photos are mapped under "media/" so they export to covers/media/.
    """
    releases = shelf_releases(
        store.list_releases(),
        show_non_vinyl=bool(store.get_settings().get("show_non_vinyl")),
    )
    purchases = store.list_purchases()
    cover_overrides = store.list_cover_overrides()
    pressing_overrides = store.list_pressing_overrides()
    back_covers = store.list_back_covers()
    gatefold_interiors = store.list_gatefold_interiors()
    sleeve_picks = store.list_inner_sleeve_picks()
    editions_map = store.list_release_editions()
    series_map = store.list_release_series()
    palettes = store.list_cover_palettes()
    true_palettes = load_true_palettes_cache(covers_dir.parent / TRUE_PALETTES_CACHE_NAME)
    previews_map = store.list_all_track_previews()
    meta_map = store.list_release_preview_meta()
    plex_connection = store.get_plex_connection()
    # Plex links only work for friends the server is shared with, so they stay opt-in.
    plex_links = store.list_plex_links() if plex_connection["public_links"] else {}
    thumbs_dir = covers_dir / "thumbs"
    media_dir = covers_dir / "media"
    media_rows = store.list_media_art() if media_art_enabled(store) else {}

    items: list[dict[str, Any]] = []
    covers_to_sync: dict[str, Path] = {}
    genres: set[str] = set()
    styles: set[str] = set()
    formats_set: set[str] = set()
    artists_by_lower: dict[str, str] = {}
    artist_names: set[str] = set()
    series_names: set[str] = set()
    seen_release_ids: set[int] = set()
    non_vinyl_ids: set[int] = set()

    for rel in releases:
        rid = int(rel["release_id"])
        if rid in seen_release_ids:
            continue
        seen_release_ids.add(rid)

        formats = _sanitize_formats(rel.get("formats"))
        labels = _sanitize_labels(rel.get("labels"))
        tracklist = _sanitize_tracklist(rel.get("tracklist"), previews_map.get(rid))
        track_titles = [t["title"] for t in tracklist if t["type"] != "heading"]
        videos = _sanitize_videos(rel.get("videos"))
        artists = [str(a).strip() for a in (rel.get("artists") or []) if str(a).strip()]
        rel_genres = [str(g).strip() for g in (rel.get("genres") or []) if str(g).strip()]
        rel_styles = [str(s).strip() for s in (rel.get("styles") or []) if str(s).strip()]

        pressing_override = _sanitize_pressing_override(rid, pressing_overrides.get(rid))
        edition = _sanitize_edition(editions_map.get(rid))
        disc_count = _count_release_discs(formats, pressing_override)
        if is_non_vinyl_release(formats):
            non_vinyl_ids.add(rid)

        series_row = series_map.get(rid)
        series_tag: dict[str, str] | None = None
        if series_row and str(series_row.get("series_name") or "").strip():
            s_name = str(series_row["series_name"]).strip()
            series_tag = {
                "name": s_name,
                "media_type": str(series_row.get("media_type") or "other").strip() or "other",
            }
            series_names.add(s_name)

        pal_row = palettes.get(rid)
        cover_palette: dict[str, Any] | None = None
        if pal_row:
            cover_palette = {
                "primary": str(pal_row["primary"]),
                "secondary": str(pal_row["secondary"]),
                "accent": str(pal_row["accent"]),
                "is_monochrome": bool(pal_row["is_monochrome"]),
            }

        discogs_cover = str(rel.get("cover_image") or rel.get("thumb") or "").strip() or None
        discogs_thumb = str(rel.get("thumb") or discogs_cover or "").strip() or None
        cover_url = discogs_cover
        thumb_url = discogs_thumb
        cover_thumb_1200: str | None = None
        cover_thumb_512: str | None = None
        cover_thumb_160: str | None = None
        local_src_path: Path | None = None

        override = cover_overrides.get(rid)
        if override:
            raw_fname = str(override.get("local_filename") or "").strip()
            safe_fname = _safe_filename(raw_fname) if raw_fname else None
            if safe_fname:
                src_path = (covers_dir / safe_fname).resolve()
                try:
                    src_path.relative_to(covers_dir.resolve())
                except ValueError:
                    src_path = Path()
                if src_path.is_file():
                    local_src_path = src_path
                    updated = str(override.get("updated_at") or "")
                    version = re.sub(r"[^0-9A-Za-z]", "", updated) or "1"
                    local_url = f"./covers/{safe_fname}?v={version}"
                    cover_url = local_url
                    thumb_url = local_url
                    covers_to_sync[safe_fname] = src_path
                    t1200 = ensure_cover_thumbnail(src_path, thumbs_dir, 1200)
                    t512 = ensure_cover_thumbnail(src_path, thumbs_dir, 512)
                    t160 = ensure_cover_thumbnail(src_path, thumbs_dir, 160)
                    cover_thumb_1200 = (
                        f"./covers/thumbs/{t1200[0].name}?v={version}"
                        if t1200 is not None
                        else None
                    )
                    cover_thumb_512 = (
                        f"./covers/thumbs/{t512[0].name}?v={version}" if t512 is not None else None
                    )
                    cover_thumb_160 = (
                        f"./covers/thumbs/{t160[0].name}?v={version}" if t160 is not None else None
                    )
            elif override.get("source_url"):
                override_url = str(override["source_url"]).strip()
                if override_url.startswith(("https://", "http://")):
                    cover_url = override_url
                    thumb_url = override_url

        expected_source_key, _src = effective_cover_url(rid, discogs_cover, override)
        tp_candidate = true_palettes.get(str(rid))
        tp: dict[str, Any] | None = (
            tp_candidate
            if expected_source_key
            and tp_candidate
            and tp_candidate.get("source_key") == expected_source_key
            else None
        )
        if tp is None and local_src_path is not None:
            try:
                tp = extract_true_cover_colors(local_src_path.read_bytes())
            except OSError:
                tp = None
        if tp is not None:
            if cover_palette is not None:
                cover_palette["raw_primary"] = str(tp["raw_primary"])
                cover_palette["raw_secondary"] = str(tp["raw_secondary"])
                cover_palette["raw_accent"] = str(tp["raw_accent"])
            else:
                cover_palette = {
                    "primary": str(tp["raw_primary"]),
                    "secondary": str(tp["raw_secondary"]),
                    "accent": str(tp["raw_accent"]),
                    "is_monochrome": bool(tp.get("is_monochrome", False)),
                    "raw_primary": str(tp["raw_primary"]),
                    "raw_secondary": str(tp["raw_secondary"]),
                    "raw_accent": str(tp["raw_accent"]),
                }

        raw_year = rel.get("year")
        year: int | None = None
        if isinstance(raw_year, int) and raw_year > 0:
            year = raw_year
        elif isinstance(raw_year, str) and raw_year.strip().isdigit():
            parsed = int(raw_year.strip())
            year = parsed if parsed > 0 else None

        preview_meta = meta_map.get(rid)
        raw_ext_url = preview_meta.get("external_listen_url") if preview_meta else None
        ext_url = (
            str(raw_ext_url).strip()
            if is_valid_external_listen_url(raw_ext_url)
            else None
        )
        raw_ext_label = preview_meta.get("external_listen_label") if preview_meta else None
        ext_label = (
            (str(raw_ext_label).strip() or infer_external_listen_label(ext_url))
            if ext_url
            else None
        )
        plex_link = plex_links.get(rid)
        plex_urls = (
            plex_release_urls(plex_connection.get("server_id"), plex_link["rating_key"])
            if plex_link
            else None
        )

        purchase_row = purchases.get(rid)
        raw_pdate = str(purchase_row.get("purchase_date") or "").strip() if purchase_row else ""
        if not raw_pdate:
            raw_added = str(rel.get("date_added") or "").strip()
            raw_pdate = (
                raw_added[:10]
                if len(raw_added) >= 10 and raw_added[4:5] == "-" and raw_added[7:8] == "-"
                else ""
            )
        purchase_date = raw_pdate or None

        media_row = media_rows.get(rid)
        eff_gf = effective_gatefold(gatefold_interiors.get(rid), media_row)
        back_cover, _ = effective_back_cover(back_covers.get(rid), media_row)
        media_art = media_art_urls(rid, media_row, "./covers/media/", media_dir=media_dir)
        for names in (media_art_files(rid, media_row, media_dir=media_dir) or {}).values():
            for name in names:
                if name:
                    covers_to_sync[f"media/{name}"] = media_dir / name

        # Strict allowlist: purchase_date (YYYY-MM-DD) is included strictly for chronological
        # sort; financial, pricing, retailer, rating, date_added, condition, note, receipt,
        # folder, instance, community, wantlist, and preorder fields remain excluded.
        items.append(
            {
                "release_id": rid,
                "title": str(rel.get("title") or "").strip(),
                "artists": artists,
                "year": year,
                "genres": rel_genres,
                "styles": rel_styles,
                "labels": labels,
                "formats": formats,
                "cover_image": cover_url,
                "back_cover_image": back_cover,
                "thumb": thumb_url,
                "cover_thumb_1200": cover_thumb_1200,
                "cover_thumb_512": cover_thumb_512,
                "cover_thumb_160": cover_thumb_160,
                "gatefold_image": eff_gf.image,
                "gatefold_center_image": eff_gf.center_image,
                "gatefold_right_image": eff_gf.right_image,
                "gatefold_panels": eff_gf.panel_count,
                "inner_sleeves": [
                    {"front": sleeve.front, "back": sleeve.back}
                    for sleeve in effective_inner_sleeves(
                        vinyl_sleeve_count(rel, pressing_override),
                        sleeve_picks.get(rid, {}),
                        media_row,
                        jacket_back=back_cover,
                        gatefold_urls=eff_gf.urls(),
                    )
                ],
                "cover_palette": cover_palette,
                "series": series_tag,
                "pressing_override": pressing_override,
                "media_art": media_art,
                "edition": edition,
                "track_titles": track_titles,
                "tracklist": tracklist,
                "videos": videos,
                "disc_count": disc_count,
                "external_listen_url": ext_url,
                "external_listen_label": ext_label,
                **(plex_urls or {}),
                "purchase_date": purchase_date,
            }
        )

        genres.update(rel_genres)
        styles.update(rel_styles)
        formats_set.update(extract_format_tags(formats))
        for artist in extract_clean_artists(artists):
            artists_by_lower.setdefault(artist.casefold(), artist)
            artist_names.add(artist)

    items.sort(key=lambda r: (r["title"].casefold(), r["release_id"]))
    items.sort(key=lambda r: r["purchase_date"] or "", reverse=True)
    payload = {
        "title": title.strip() or "Vinyl Archive",
        "github_url": _sanitize_public_url(github_url),
        "generated_at": utc_now_iso(),
        "total_records": len(items),
        "pending_details": any(
            not (rel.get("details_fetched_at") or rel.get("tracklist")) for rel in releases
        ),
        "total_discs": sum(
            i["disc_count"] for i in items if i["release_id"] not in non_vinyl_ids
        ),
        "items": items,
        "facets": {
            "genres": sorted(genres, key=str.casefold),
            "styles": sorted(styles, key=str.casefold),
            "formats": sorted(formats_set, key=str.casefold),
            "artists": sorted(artists_by_lower.values(), key=str.casefold),
            "series": sorted(series_names, key=str.casefold),
        },
        # Public MusicBrainz sort names ("Dylan, Bob") for the exported artists only.
        "artist_sort_names": {
            name: sort_name
            for name, sort_name in store.get_artist_sort_names().items()
            if name in artist_names
        },
        # Official websites from MusicBrainz for the exported artists, http/https only.
        "artist_websites": {
            name: cleaned
            for name, url in store.get_artist_websites().items()
            if name in artist_names and (cleaned := _sanitize_public_url(url))
        },
    }
    return payload, covers_to_sync


# Fields needed only once a visitor opens a release's detail view; omitted from
# data/shelf.json and hydrated lazily from data/releases/<release_id>.json.
_DETAIL_ONLY_ITEM_KEYS: frozenset[str] = frozenset(
    {
        "tracklist",
        "videos",
        "inner_sleeves",
        "back_cover_image",
        "gatefold_image",
        "gatefold_center_image",
        "gatefold_right_image",
        "gatefold_panels",
        "media_art",
        "external_listen_url",
        "external_listen_label",
        "plex_url",
        "plex_app_url",
    }
)


def build_showcase_shelf_payload(payload: dict[str, Any]) -> dict[str, Any]:
    """Return the lightweight shelf.json projection of a full showcase payload."""
    shelf_items = [
        {k: v for k, v in item.items() if k not in _DETAIL_ONLY_ITEM_KEYS}
        for item in (payload.get("items") or [])
    ]
    return {
        **payload,
        "items": shelf_items,
    }


def _sanitize_public_year_ref(
    ref: dict[str, Any] | None,
    items_by_rid: dict[int, dict[str, Any]],
) -> dict[str, Any] | None:
    """Return a strict allowlist public release reference with zero financial or rating fields."""
    if not isinstance(ref, dict):
        return None
    raw_rid = ref.get("release_id")
    rid = int(raw_rid) if isinstance(raw_rid, int) and not isinstance(raw_rid, bool) else 0
    exported_item = items_by_rid.get(rid)
    cover_image: str | None = None
    if exported_item is not None:
        candidate = (
            exported_item.get("cover_thumb_160")
            or exported_item.get("cover_thumb_512")
            or exported_item.get("cover_image")
        )
        if isinstance(candidate, str):
            cleaned = candidate.strip()
            if cleaned and not cleaned.startswith("/api/"):
                cover_image = cleaned
    else:
        raw_cover = ref.get("cover_image")
        if isinstance(raw_cover, str):
            cleaned = raw_cover.strip()
            if cleaned and not cleaned.startswith("/api/"):
                cover_image = cleaned

    return {
        "release_id": rid,
        "title": str(ref.get("title") or ""),
        "artists": [str(a) for a in (ref.get("artists") or []) if str(a).strip()],
        "year": ref.get("year")
        if isinstance(ref.get("year"), int) and not isinstance(ref.get("year"), bool)
        else None,
        "cover_image": cover_image,
        "acquired_date": str(ref["acquired_date"]) if ref.get("acquired_date") else None,
        "dominant_color": str(ref["dominant_color"]) if ref.get("dominant_color") else None,
        "hue_bucket": str(ref["hue_bucket"]) if ref.get("hue_bucket") else None,
        "have": ref.get("have")
        if isinstance(ref.get("have"), int) and not isinstance(ref.get("have"), bool)
        else None,
        "want": ref.get("want")
        if isinstance(ref.get("want"), int) and not isinstance(ref.get("want"), bool)
        else None,
        "want_have_ratio": float(ref["want_have_ratio"])
        if isinstance(ref.get("want_have_ratio"), (int, float))
        and not isinstance(ref.get("want_have_ratio"), bool)
        else None,
        "edition_stamp": str(ref["edition_stamp"]) if ref.get("edition_stamp") else None,
        "pressing_label": str(ref["pressing_label"]) if ref.get("pressing_label") else None,
        "is_non_vinyl": bool(ref.get("is_non_vinyl", False)),
    }


def _sanitize_public_year_month(month: dict[str, Any] | None) -> dict[str, Any] | None:
    if not isinstance(month, dict):
        return None
    return {
        "month": str(month.get("month") or ""),
        "label": str(month.get("label") or ""),
        "count": int(month.get("count") or 0),
        "discs": int(month.get("discs") or 0),
    }


def _sanitize_public_pressing(pressing: dict[str, Any] | None) -> dict[str, Any]:
    pr = pressing or {}
    return {
        "colored_count": int(pr.get("colored_count") or 0),
        "classic_black_count": int(pr.get("classic_black_count") or 0),
        "colored_pct": float(pr.get("colored_pct") or 0.0),
        "top_finish": str(pr["top_finish"]) if pr.get("top_finish") else None,
        "by_finish": [
            {
                "label": str(b.get("label") or ""),
                "count": int(b.get("count") or 0),
                "pct": float(b.get("pct") or 0.0),
            }
            for b in (pr.get("by_finish") or [])
            if isinstance(b, dict)
        ],
        "by_disc_config": [
            {
                "label": str(b.get("label") or ""),
                "count": int(b.get("count") or 0),
                "pct": float(b.get("pct") or 0.0),
            }
            for b in (pr.get("by_disc_config") or [])
            if isinstance(b, dict)
        ],
    }


def _sanitize_public_year_recap(
    summary: dict[str, Any],
    *,
    items_by_rid: dict[int, dict[str, Any]],
    narrative: dict[str, Any] | None,
) -> dict[str, Any]:
    """Project a Year in Vinyl summary onto the strict public showcase allowlist."""
    taste_raw = summary.get("taste") or {}
    rarity_raw = summary.get("rarity")
    franchises_raw = summary.get("franchises")
    editions_raw = summary.get("editions")

    rarity_out: dict[str, Any] | None = None
    if isinstance(rarity_raw, dict):
        rarity_out = {
            "tracked_count": int(rarity_raw.get("tracked_count") or 0),
            "median_have": int(rarity_raw.get("median_have") or 0),
            "rarest_pickup": _sanitize_public_year_ref(
                rarity_raw.get("rarest_pickup"), items_by_rid
            ),
            "most_wanted_pickup": _sanitize_public_year_ref(
                rarity_raw.get("most_wanted_pickup"), items_by_rid
            ),
            "off_market_count": int(rarity_raw.get("off_market_count") or 0),
            "off_market_sample": [
                sanitized
                for r in (rarity_raw.get("off_market_sample") or [])
                if (sanitized := _sanitize_public_year_ref(r, items_by_rid)) is not None
            ],
        }

    franchises_out: dict[str, Any] | None = None
    if isinstance(franchises_raw, dict):
        franchises_out = {
            "tagged_count": int(franchises_raw.get("tagged_count") or 0),
            "tagged_pct": float(franchises_raw.get("tagged_pct") or 0.0),
            "media_split": [
                {
                    "label": str(m.get("label") or ""),
                    "count": int(m.get("count") or 0),
                    "is_new": bool(m.get("is_new", False)),
                }
                for m in (franchises_raw.get("media_split") or [])
                if isinstance(m, dict)
            ],
            "top_franchises": [
                {
                    "name": str(f.get("name") or ""),
                    "media_type": str(f.get("media_type") or "other"),
                    "count": int(f.get("count") or 0),
                    "sample_release_ids": [
                        int(rid)
                        for rid in (f.get("sample_release_ids") or [])
                        if isinstance(rid, int) and not isinstance(rid, bool)
                    ],
                }
                for f in (franchises_raw.get("top_franchises") or [])
                if isinstance(f, dict)
            ],
        }

    editions_out: dict[str, Any] | None = None
    if isinstance(editions_raw, dict):
        editions_out = {
            "numbered_count": int(editions_raw.get("numbered_count") or 0),
            "tracked_number_count": int(editions_raw.get("tracked_number_count") or 0),
            "lowest_numbered": _sanitize_public_year_ref(
                editions_raw.get("lowest_numbered"), items_by_rid
            ),
        }

    narrative_out: dict[str, Any] | None = None
    if is_narrative_public_safe(narrative) and isinstance(narrative, dict):
        raw_highlights = narrative.get("highlights")
        narrative_out = {
            "headline": str(narrative.get("headline") or "").strip(),
            "summary": str(narrative.get("summary") or "").strip(),
            "highlights": [
                str(item).strip()
                for item in (raw_highlights if isinstance(raw_highlights, list) else [])
                if str(item or "").strip()
            ],
            "created_at": str(narrative.get("created_at") or "").strip(),
        }

    return {
        "selected_year": summary.get("selected_year"),
        "available_years": [int(y) for y in (summary.get("available_years") or [])],
        "footprint": dict(summary.get("footprint") or {}),
        "first_pickup": _sanitize_public_year_ref(summary.get("first_pickup"), items_by_rid),
        "last_pickup": _sanitize_public_year_ref(summary.get("last_pickup"), items_by_rid),
        "records": [
            sanitized
            for r in (summary.get("records") or [])
            if (sanitized := _sanitize_public_year_ref(r, items_by_rid)) is not None
        ],
        "months": [
            sanitized
            for m in (summary.get("months") or [])
            if (sanitized := _sanitize_public_year_month(m)) is not None
        ],
        "peak_month": _sanitize_public_year_month(summary.get("peak_month")),
        "active_months": int(summary.get("active_months") or 0),
        "longest_month_streak": int(summary.get("longest_month_streak") or 0),
        "longest_dry_spell_days": summary.get("longest_dry_spell_days"),
        "palette_swatches": [
            {
                "key": str(s.get("key") or ""),
                "hex": str(s.get("hex") or ""),
                "label": str(s.get("label") or ""),
                "count": int(s.get("count") or 0),
                "pct": float(s.get("pct") or 0.0),
                "release_ids": [
                    int(rid)
                    for rid in (s.get("release_ids") or [])
                    if isinstance(rid, int) and not isinstance(rid, bool)
                ],
            }
            for s in (summary.get("palette_swatches") or [])
            if isinstance(s, dict)
        ],
        "pressing": _sanitize_public_pressing(summary.get("pressing")),
        "listening": dict(summary.get("listening") or {}),
        "taste": {
            "oldest_release": _sanitize_public_year_ref(
                taste_raw.get("oldest_release"), items_by_rid
            ),
            "newest_release": _sanitize_public_year_ref(
                taste_raw.get("newest_release"), items_by_rid
            ),
            "median_release_year": taste_raw.get("median_release_year"),
            "by_decade": [
                {
                    "label": str(d.get("label") or ""),
                    "count": int(d.get("count") or 0),
                    "is_new": bool(d.get("is_new", False)),
                }
                for d in (taste_raw.get("by_decade") or [])
                if isinstance(d, dict)
            ],
            "top_styles": [
                {
                    "label": str(s.get("label") or ""),
                    "count": int(s.get("count") or 0),
                    "is_new": bool(s.get("is_new", False)),
                }
                for s in (taste_raw.get("top_styles") or [])
                if isinstance(s, dict)
            ],
            "top_genres": [
                {
                    "label": str(g.get("label") or ""),
                    "count": int(g.get("count") or 0),
                    "is_new": bool(g.get("is_new", False)),
                }
                for g in (taste_raw.get("top_genres") or [])
                if isinstance(g, dict)
            ],
            "top_artists": [
                {
                    "label": str(a.get("label") or ""),
                    "count": int(a.get("count") or 0),
                    "is_new": bool(a.get("is_new", False)),
                }
                for a in (taste_raw.get("top_artists") or [])
                if isinstance(a, dict)
            ],
            "top_labels": [
                {
                    "label": str(lb.get("label") or ""),
                    "count": int(lb.get("count") or 0),
                    "is_new": bool(lb.get("is_new", False)),
                }
                for lb in (taste_raw.get("top_labels") or [])
                if isinstance(lb, dict)
            ],
            "new_artists_count": int(taste_raw.get("new_artists_count") or 0),
            "returning_artists_count": int(taste_raw.get("returning_artists_count") or 0),
            "new_artists_sample": [
                str(n) for n in (taste_raw.get("new_artists_sample") or []) if str(n).strip()
            ],
        },
        "rarity": rarity_out,
        "franchises": franchises_out,
        "editions": editions_out,
        "narrative": narrative_out,
    }


def build_showcase_year_in_vinyl_payload(
    store: VinylStore,
    *,
    covers_dir: Path,
    items_by_rid: dict[int, dict[str, Any]],
) -> dict[str, Any]:
    """Build the strictly sanitized public Year in Vinyl JSON payload for all years."""
    app_settings = store.get_settings()
    floor = float(app_settings.get("price_floor_usd", 2.0))
    true_palettes = load_true_palettes_cache(covers_dir.parent / TRUE_PALETTES_CACHE_NAME)
    releases = shelf_releases(
        store.list_releases(),
        show_non_vinyl=bool(app_settings.get("show_non_vinyl")),
    )
    purchases = store.list_purchases()
    release_series = store.list_release_series()
    release_editions = store.list_release_editions()
    pressing_overrides = store.list_pressing_overrides()
    cover_overrides = store.list_cover_overrides()
    cover_palettes = store.list_cover_palettes()

    discovery = compute_year_in_vinyl(
        releases=releases,
        purchases_by_rid=purchases,
        last_known_prices={},
        preorders=[],
        release_series=release_series,
        release_editions=release_editions,
        pressing_overrides=pressing_overrides,
        cover_overrides=cover_overrides,
        cover_palettes=cover_palettes,
        true_palettes=true_palettes,
        year=None,
        confirmed_only=False,
        floor=floor,
    )
    available_years = [int(y) for y in (discovery.get("available_years") or [])]
    years_map: dict[str, dict[str, Any]] = {}
    for y in available_years:
        summary = (
            discovery
            if discovery.get("selected_year") == y
            else compute_year_in_vinyl(
                releases=releases,
                purchases_by_rid=purchases,
                last_known_prices={},
                preorders=[],
                release_series=release_series,
                release_editions=release_editions,
                pressing_overrides=pressing_overrides,
                cover_overrides=cover_overrides,
                cover_palettes=cover_palettes,
                true_palettes=true_palettes,
                year=y,
                confirmed_only=False,
                floor=floor,
            )
        )
        cached_narrative = store.get_year_narrative(y, "all")
        years_map[str(y)] = _sanitize_public_year_recap(
            summary,
            items_by_rid=items_by_rid,
            narrative=cached_narrative,
        )

    return {
        "generated_at": utc_now_iso(),
        "available_years": available_years,
        "default_year": available_years[0] if available_years else None,
        "years": years_map,
    }


class ShowcaseExporter:
    """Exports the zero-API static showcase bundle, covers, and allowlisted metadata."""

    def __init__(
        self,
        store: VinylStore,
        *,
        covers_dir: Path,
        dist_dir: Path,
        export_dir: Path | None,
        title: str = "Vinyl Archive",
        github_url: str | None = None,
        public_url: str | None = None,
    ) -> None:
        self.store = store
        self.covers_dir = covers_dir
        self.dist_dir = dist_dir
        self.export_dir = export_dir
        self.title = title.strip() or "Vinyl Archive"
        self.github_url = _sanitize_public_url(github_url)
        cleaned_public = _sanitize_public_url(public_url)
        self.public_url = cleaned_public.rstrip("/") if cleaned_public else None
        self._lock = threading.Lock()
        self._debounce_task: asyncio.Task[None] | None = None
        self._last_exported_at: str | None = None
        self._record_count = 0
        self._cover_count = 0
        self._stub_count = 0
        self._bundle_synced = False
        self._last_error: str | None = None

    @property
    def enabled(self) -> bool:
        return self.export_dir is not None

    def effective_title(self) -> str:
        return resolve_archive_title(self.store, self.title)

    def status(self) -> dict[str, Any]:
        return {
            "enabled": self.enabled,
            "bundle_synced": self._bundle_synced,
            "record_count": self._record_count,
            "cover_count": self._cover_count,
            "stub_count": self._stub_count,
            "last_exported_at": self._last_exported_at,
            "last_error": self._last_error,
        }

    def _sync_bundle(self, target_dir: Path) -> bool:
        index_src = self.dist_dir / "index.html"
        if not index_src.is_file():
            return False

        assets_src = self.dist_dir / "assets"
        assets_dst = target_dir / "assets"
        expected_assets: set[str] = set()
        if assets_src.is_dir():
            assets_dst.mkdir(parents=True, exist_ok=True)
            for entry in sorted(assets_src.iterdir()):
                if not entry.is_file():
                    continue
                expected_assets.add(entry.name)
                _atomic_copy_file(entry, assets_dst / entry.name)

        # Copy any additional top-level static files before replacing index.html
        for entry in sorted(self.dist_dir.iterdir()):
            if entry.is_file() and entry.name != "index.html":
                _atomic_copy_file(entry, target_dir / entry.name)

        # Atomically flip index.html last so new assets exist before references go live
        _atomic_copy_file(index_src, target_dir / "index.html")

        # Prune stale asset chunks only after index.html points to the new ones
        if assets_dst.is_dir():
            for existing in list(assets_dst.iterdir()):
                if existing.is_file() and existing.name not in expected_assets:
                    try:
                        existing.unlink()
                    except OSError:
                        pass
        return True

    def _sync_covers(self, target_dir: Path, covers_to_sync: dict[str, Path]) -> int:
        covers_dst = target_dir / "covers"
        covers_dst.mkdir(parents=True, exist_ok=True)
        media = {k[len("media/"):]: v for k, v in covers_to_sync.items() if k.startswith("media/")}
        covers_to_sync = {k: v for k, v in covers_to_sync.items() if not k.startswith("media/")}
        media_dst = covers_dst / "media"
        for fname, src_path in media.items():
            _atomic_copy_file(src_path, media_dst / fname)
        if media_dst.is_dir():
            for existing in list(media_dst.iterdir()):
                if existing.is_file() and existing.name not in media:
                    try:
                        existing.unlink()
                    except OSError:
                        pass
        for fname, src_path in covers_to_sync.items():
            _atomic_copy_file(src_path, covers_dst / fname)
        for existing in list(covers_dst.iterdir()):
            if existing.is_file() and existing.name not in covers_to_sync:
                try:
                    existing.unlink()
                except OSError:
                    pass

        src_thumbs_dir = self.covers_dir / "thumbs"
        thumbs_dst = covers_dst / "thumbs"
        expected_thumbs: set[str] = set()
        for src_path in covers_to_sync.values():
            for width in sorted(ALLOWED_THUMB_WIDTHS):
                thumb = ensure_cover_thumbnail(src_path, src_thumbs_dir, width)
                if thumb is not None:
                    thumb_path, _ct = thumb
                    _atomic_copy_file(thumb_path, thumbs_dst / thumb_path.name)
                    expected_thumbs.add(thumb_path.name)
        if thumbs_dst.is_dir():
            for existing in list(thumbs_dst.iterdir()):
                if existing.is_file() and existing.name not in expected_thumbs:
                    try:
                        existing.unlink()
                    except OSError:
                        pass
        return len(covers_to_sync)

    def _sync_release_stubs(
        self,
        target_dir: Path,
        payload: dict[str, Any],
        *,
        site_title: str | None = None,
    ) -> int:
        resolved_title = site_title if site_title is not None else self.effective_title()
        release_root = target_dir / "release"
        release_root.mkdir(parents=True, exist_ok=True)
        expected_ids: set[str] = set()
        for item in payload.get("items") or []:
            rid = int(item["release_id"])
            rid_key = str(rid)
            expected_ids.add(rid_key)
            stub_bytes = _build_release_stub_html(
                item,
                site_title=resolved_title,
                public_url=self.public_url,
            )
            dest = release_root / rid_key / "index.html"
            if not dest.is_file() or dest.read_bytes() != stub_bytes:
                _atomic_write_bytes(dest, stub_bytes)

        for existing in list(release_root.iterdir()):
            if existing.name in expected_ids:
                continue
            try:
                if existing.is_dir() and not existing.is_symlink():
                    shutil.rmtree(existing)
                else:
                    existing.unlink(missing_ok=True)
            except OSError:
                pass
        return len(expected_ids)

    def _sync_release_details(
        self,
        target_dir: Path,
        payload: dict[str, Any],
    ) -> int:
        details_root = target_dir / "data" / "releases"
        details_root.mkdir(parents=True, exist_ok=True)
        expected_files: set[str] = set()
        for item in payload.get("items") or []:
            rid = int(item["release_id"])
            fname = f"{rid}.json"
            expected_files.add(fname)
            detail_bytes = json.dumps(
                item,
                ensure_ascii=False,
                separators=(",", ":"),
            ).encode("utf-8")
            dest = details_root / fname
            if not dest.is_file() or dest.read_bytes() != detail_bytes:
                _atomic_write_bytes(dest, detail_bytes)

        for existing in list(details_root.iterdir()):
            if existing.name in expected_files:
                continue
            try:
                if existing.is_dir() and not existing.is_symlink():
                    shutil.rmtree(existing)
                else:
                    existing.unlink(missing_ok=True)
            except OSError:
                pass
        return len(expected_files)

    def export_now(self) -> dict[str, Any]:
        if self.export_dir is None:
            return self.status()
        with self._lock:
            try:
                target_dir = self.export_dir
                target_dir.mkdir(parents=True, exist_ok=True)
                (target_dir / "data").mkdir(parents=True, exist_ok=True)
                (target_dir / "covers").mkdir(parents=True, exist_ok=True)

                bundle_synced = self._sync_bundle(target_dir)
                effective_title = self.effective_title()
                payload, covers_to_sync = build_showcase_payload(
                    self.store,
                    covers_dir=self.covers_dir,
                    title=effective_title,
                    github_url=self.github_url,
                )
                cover_count = self._sync_covers(target_dir, covers_to_sync)
                stub_count = self._sync_release_stubs(
                    target_dir,
                    payload,
                    site_title=effective_title,
                )
                self._sync_release_details(target_dir, payload)
                shelf_payload = build_showcase_shelf_payload(payload)
                shelf_encoded = json.dumps(
                    shelf_payload,
                    ensure_ascii=False,
                    separators=(",", ":"),
                ).encode("utf-8")
                _atomic_write_bytes(target_dir / "data" / "shelf.json", shelf_encoded)

                encoded = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode(
                    "utf-8"
                )
                _atomic_write_bytes(target_dir / "data" / "collection.json", encoded)

                items_by_rid = {int(i["release_id"]): i for i in payload["items"]}
                year_payload = build_showcase_year_in_vinyl_payload(
                    self.store,
                    covers_dir=self.covers_dir,
                    items_by_rid=items_by_rid,
                )
                year_encoded = json.dumps(
                    year_payload,
                    ensure_ascii=False,
                    separators=(",", ":"),
                ).encode("utf-8")
                _atomic_write_bytes(target_dir / "data" / "year-in-vinyl.json", year_encoded)

                self._bundle_synced = bundle_synced
                self._record_count = int(payload["total_records"])
                self._cover_count = cover_count
                self._stub_count = stub_count
                self._last_exported_at = str(payload["generated_at"])
                self._last_error = None
                logger.info(
                    "Exported static showcase: %d records, %d covers, %d stubs, bundle_synced=%s",
                    self._record_count,
                    self._cover_count,
                    self._stub_count,
                    self._bundle_synced,
                )
            except Exception as exc:
                self._last_error = str(exc)[:300]
                logger.exception("Static showcase export failed")
            return self.status()

    async def export_async(self) -> dict[str, Any]:
        return await asyncio.to_thread(self.export_now)

    def schedule_export(self, delay_seconds: float = 2.0) -> None:
        if not self.enabled:
            return
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            return
        if self._debounce_task is not None and not self._debounce_task.done():
            self._debounce_task.cancel()

        async def _runner() -> None:
            try:
                await asyncio.sleep(max(0.0, delay_seconds))
                await self.export_async()
            except asyncio.CancelledError:
                return
            except Exception:
                logger.exception("Scheduled static showcase export failed")

        self._debounce_task = loop.create_task(_runner())

    async def stop(self) -> None:
        if self._debounce_task is not None and not self._debounce_task.done():
            self._debounce_task.cancel()
            try:
                await self._debounce_task
            except asyncio.CancelledError:
                pass
        self._debounce_task = None
