from __future__ import annotations

import asyncio
import json
import logging
import os
import re
import shutil
import threading
from pathlib import Path
from typing import Any

from app.db import VinylStore, utc_now_iso
from app.services.preview_service import (
    infer_external_listen_label,
    is_valid_external_listen_url,
    is_valid_preview_url,
)
from app.services.valuation import extract_clean_artists, extract_format_tags

logger = logging.getLogger(__name__)


def _count_release_discs(
    formats: list[dict[str, Any]],
    pressing_override: dict[str, Any] | None,
) -> int:
    if pressing_override and isinstance(pressing_override.get("discs"), list):
        override_count = len(pressing_override["discs"])
        if override_count > 0:
            return min(override_count, 8)
    total = 0
    for fmt in formats:
        name = str(fmt.get("name") or "").lower()
        descs = [str(d).lower() for d in (fmt.get("descriptions") or [])]
        is_vinyl = (
            "vinyl" in name
            or "lp" in descs
            or '12"' in descs
            or '7"' in descs
            or '10"' in descs
        )
        if not is_vinyl:
            continue
        raw_qty = fmt.get("qty")
        try:
            qty = int(str(raw_qty).strip()) if raw_qty is not None else 1
        except (TypeError, ValueError):
            qty = 1
        total += max(1, qty)
    return max(1, total)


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


def _sanitize_public_url(raw: str | None) -> str | None:
    if not raw:
        return None
    cleaned = raw.strip()
    return cleaned if cleaned.startswith(("https://", "http://")) else None


def build_showcase_payload(
    store: VinylStore,
    *,
    covers_dir: Path,
    title: str = "Vinyl Archive",
    github_url: str | None = None,
) -> tuple[dict[str, Any], dict[str, Path]]:
    """Build a strict allowlist public showcase JSON payload and cover file mapping."""
    releases = store.list_releases()
    cover_overrides = store.list_cover_overrides()
    pressing_overrides = store.list_pressing_overrides()
    series_map = store.list_release_series()
    palettes = store.list_cover_palettes()
    previews_map = store.list_all_track_previews()
    meta_map = store.list_release_preview_meta()

    items: list[dict[str, Any]] = []
    covers_to_sync: dict[str, Path] = {}
    genres: set[str] = set()
    styles: set[str] = set()
    formats_set: set[str] = set()
    artists_by_lower: dict[str, str] = {}
    series_names: set[str] = set()
    seen_release_ids: set[int] = set()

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
        disc_count = _count_release_discs(formats, pressing_override)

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
                    updated = str(override.get("updated_at") or "")
                    version = re.sub(r"[^0-9A-Za-z]", "", updated) or "1"
                    local_url = f"./covers/{safe_fname}?v={version}"
                    cover_url = local_url
                    thumb_url = local_url
                    covers_to_sync[safe_fname] = src_path
            elif override.get("source_url"):
                override_url = str(override["source_url"]).strip()
                if override_url.startswith(("https://", "http://")):
                    cover_url = override_url
                    thumb_url = override_url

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

        # Strict allowlist: zero financial, pricing, rating, date_added, condition, note,
        # receipt, folder, instance, community, wantlist, or preorder fields.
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
                "thumb": thumb_url,
                "cover_palette": cover_palette,
                "series": series_tag,
                "pressing_override": pressing_override,
                "track_titles": track_titles,
                "tracklist": tracklist,
                "videos": videos,
                "disc_count": disc_count,
                "external_listen_url": ext_url,
                "external_listen_label": ext_label,
            }
        )

        genres.update(rel_genres)
        styles.update(rel_styles)
        formats_set.update(extract_format_tags(formats))
        for artist in extract_clean_artists(artists):
            artists_by_lower.setdefault(artist.casefold(), artist)

    items.sort(key=lambda r: (r["title"].casefold(), r["release_id"]))
    payload = {
        "title": title.strip() or "Vinyl Archive",
        "github_url": _sanitize_public_url(github_url),
        "generated_at": utc_now_iso(),
        "total_records": len(items),
        "total_discs": sum(i["disc_count"] for i in items),
        "items": items,
        "facets": {
            "genres": sorted(genres, key=str.casefold),
            "styles": sorted(styles, key=str.casefold),
            "formats": sorted(formats_set, key=str.casefold),
            "artists": sorted(artists_by_lower.values(), key=str.casefold),
            "series": sorted(series_names, key=str.casefold),
        },
    }
    return payload, covers_to_sync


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
    ) -> None:
        self.store = store
        self.covers_dir = covers_dir
        self.dist_dir = dist_dir
        self.export_dir = export_dir
        self.title = title.strip() or "Vinyl Archive"
        self.github_url = _sanitize_public_url(github_url)
        self._lock = threading.Lock()
        self._debounce_task: asyncio.Task[None] | None = None
        self._last_exported_at: str | None = None
        self._record_count = 0
        self._cover_count = 0
        self._bundle_synced = False
        self._last_error: str | None = None

    @property
    def enabled(self) -> bool:
        return self.export_dir is not None

    def status(self) -> dict[str, Any]:
        return {
            "enabled": self.enabled,
            "bundle_synced": self._bundle_synced,
            "record_count": self._record_count,
            "cover_count": self._cover_count,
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
        for fname, src_path in covers_to_sync.items():
            _atomic_copy_file(src_path, covers_dst / fname)
        for existing in list(covers_dst.iterdir()):
            if existing.is_file() and existing.name not in covers_to_sync:
                try:
                    existing.unlink()
                except OSError:
                    pass
        return len(covers_to_sync)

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
                payload, covers_to_sync = build_showcase_payload(
                    self.store,
                    covers_dir=self.covers_dir,
                    title=self.title,
                    github_url=self.github_url,
                )
                cover_count = self._sync_covers(target_dir, covers_to_sync)
                encoded = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode(
                    "utf-8"
                )
                _atomic_write_bytes(target_dir / "data" / "collection.json", encoded)

                self._bundle_synced = bundle_synced
                self._record_count = int(payload["total_records"])
                self._cover_count = cover_count
                self._last_exported_at = str(payload["generated_at"])
                self._last_error = None
                logger.info(
                    "Exported static showcase: %d records, %d covers, bundle_synced=%s",
                    self._record_count,
                    self._cover_count,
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
