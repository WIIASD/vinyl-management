from __future__ import annotations

import json
from typing import Any, Literal

from app.db import VinylStore
from app.services.llm_client import LLMClient, get_effective_default_llm_model
from app.services.valuation import extract_clean_artists

BATCH_SIZE = 20
_VALID_MEDIA_TYPES = frozenset({"anime", "game", "movie", "tv", "other"})
_VALID_CONFIDENCES = frozenset({"high", "medium", "low"})
_NULL_SENTINELS = frozenset({"", "null", "none", "n/a", "na", "standalone"})

_SYSTEM_PROMPT = (
    "You classify vinyl records by the broad media franchise / IP they belong to "
    "(anime, video game, movie, or TV series).\n"
    "Rules:\n"
    "- Prefer broad canonical English franchise umbrella names rather than splitting "
    "seasons, arcs, subtitles, or spin-offs into separate franchises (for example: "
    '"Mobile Suit Gundam", "Demon Slayer", "NieR", "The Legend of Zelda", '
    '"Attack on Titan", "Hollow Knight", "Monster Hunter", "Celeste", '
    '"Death Stranding", "Evangelion", "Ori", "Minecraft", "Cowboy Bebop", "Aria").\n'
    "- Include movie/film soundtracks and original scores under their film/franchise name "
    "(for example, a song album and an original score for the same movie share the same "
    "franchise name).\n"
    "- Include anime/game opening & ending theme singles, character-band albums, "
    "and tribute/piano/orchestral arrangement albums under their parent anime or game "
    "franchise even when the franchise name does not appear in the album title. "
    "Use artist, track titles, year, and styles to recognize them.\n"
    "- For OP/ED theme singles (styles containing \"Anison\" or \"Theme\"), NEVER use "
    "the song/single's own title (or its romanization) as `series_name` — name the parent "
    "anime or game franchise, or return null if unsure.\n"
    "- Return series_name: null for regular studio pop/rock/folk albums, artist "
    "greatest-hits compilations spanning unrelated works, and multi-movie composer "
    "anthologies. Never use a recording artist's or film director's name as a franchise name.\n"
    "- Always reuse the EXACT spelling from `existing_series` when a release belongs "
    "to one of those franchises.\n"
    "- Emit one entry for every 1-based `idx` (1..N) provided in `releases`, copying the "
    "exact integer `idx`. Set `media_type` to one of anime, game, movie, tv, or other "
    '(use "other" when series_name is null). Set `confidence` to high, medium, or low.\n'
    "- Output strictly a JSON object matching the schema."
)

_SERIES_JSON_SCHEMA: dict[str, Any] = {
    "name": "release_series_classification",
    "strict": True,
    "schema": {
        "type": "object",
        "properties": {
            "assignments": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {
                        "idx": {"type": "integer"},
                        "series_name": {"type": ["string", "null"]},
                        "media_type": {
                            "type": "string",
                            "enum": ["anime", "game", "movie", "tv", "other"],
                        },
                        "confidence": {
                            "type": "string",
                            "enum": ["high", "medium", "low"],
                        },
                    },
                    "required": ["idx", "series_name", "media_type", "confidence"],
                    "additionalProperties": False,
                },
            }
        },
        "required": ["assignments"],
        "additionalProperties": False,
    },
}


def _normalize_series_name(
    raw_name: Any,
    canonical_names: dict[str, str],
) -> str | None:
    if raw_name is None:
        return None
    text = str(raw_name).strip()[:120]
    if text.casefold() in _NULL_SENTINELS:
        return None
    key = text.casefold()
    existing = canonical_names.get(key)
    if existing is not None:
        return existing
    canonical_names[key] = text
    return text


def _build_release_payload(rel: dict[str, Any], idx: int) -> dict[str, Any]:
    track_titles = [
        str(t.get("title", "")).strip()
        for t in (rel.get("tracklist") or [])
        if isinstance(t, dict) and str(t.get("title", "")).strip()
    ][:6]
    return {
        "idx": idx,
        "title": str(rel.get("title") or "").strip(),
        "artists": extract_clean_artists(rel.get("artists") or []),
        "year": rel.get("year"),
        "styles": [str(s).strip() for s in (rel.get("styles") or []) if str(s).strip()][:6],
        "tracks": track_titles,
    }


def _sum_optional_int(a: int | None, b: int | None) -> int | None:
    if a is None and b is None:
        return None
    return (a or 0) + (b or 0)


def _sum_optional_float(a: float | None, b: float | None) -> float | None:
    if a is None and b is None:
        return None
    return round((a or 0.0) + (b or 0.0), 8)


async def auto_tag_collection_series(
    store: VinylStore,
    llm_client: LLMClient,
    *,
    mode: Literal["untagged", "retag_ai"] = "untagged",
    batch_size: int = BATCH_SIZE,
    model: str | None = None,
) -> dict[str, Any]:
    """Classify collection releases into canonical broad media franchises using an LLM."""
    target_model = (model or "").strip() or get_effective_default_llm_model(store, llm_client)
    all_releases = store.list_releases()
    unique_releases: dict[int, dict[str, Any]] = {}
    for rel in all_releases:
        rid = int(rel["release_id"])
        if rid not in unique_releases:
            unique_releases[rid] = rel

    existing_rows = store.list_release_series()
    skipped_manual = sum(
        1
        for rid in unique_releases
        if rid in existing_rows and str(existing_rows[rid].get("source")) == "manual"
    )

    targets: list[dict[str, Any]] = []
    for rid, rel in unique_releases.items():
        row = existing_rows.get(rid)
        if row is None:
            targets.append(rel)
        elif mode == "retag_ai" and str(row.get("source")) != "manual":
            targets.append(rel)

    if not targets:
        return {
            "processed": 0,
            "tagged": 0,
            "standalone": 0,
            "skipped_manual": skipped_manual,
            "series_count": len(store.list_distinct_series()),
            "usage": {
                "model": target_model,
                "prompt_tokens": None,
                "completion_tokens": None,
                "total_tokens": None,
                "cost_usd": None,
            },
            "assignments": [],
        }

    # Seed canonical names so new items snap to existing naming
    canonical_names: dict[str, str] = {}
    for rid, row in existing_rows.items():
        if rid not in unique_releases:
            continue
        if mode == "retag_ai" and str(row.get("source")) != "manual":
            continue
        raw_name = row.get("series_name")
        if raw_name and str(raw_name).strip():
            name = str(raw_name).strip()
            canonical_names.setdefault(name.casefold(), name)

    # Sort deterministically by title so batch boundaries are stable
    targets.sort(key=lambda r: (str(r.get("title") or "").casefold(), int(r["release_id"])))
    effective_batch_size = max(1, int(batch_size))

    all_entries: list[dict[str, Any]] = []
    assignments_out: list[dict[str, Any]] = []
    prompt_tokens: int | None = None
    completion_tokens: int | None = None
    total_tokens: int | None = None
    cost_usd: float | None = None
    model_used = target_model

    for start in range(0, len(targets), effective_batch_size):
        chunk = targets[start : start + effective_batch_size]
        user_payload = {
            "existing_series": sorted(canonical_names.values(), key=str.casefold),
            "releases": [
                _build_release_payload(rel, idx) for idx, rel in enumerate(chunk, start=1)
            ],
        }
        messages = [
            {"role": "system", "content": _SYSTEM_PROMPT},
            {"role": "user", "content": json.dumps(user_payload, ensure_ascii=False)},
        ]
        parsed, usage = await llm_client.chat_json(
            messages,
            max_tokens=4096,
            temperature=0.0,
            model=target_model,
            json_schema=_SERIES_JSON_SCHEMA,
        )
        model_used = str(usage.get("model") or model_used)
        prompt_tokens = _sum_optional_int(prompt_tokens, usage.get("prompt_tokens"))
        completion_tokens = _sum_optional_int(completion_tokens, usage.get("completion_tokens"))
        total_tokens = _sum_optional_int(total_tokens, usage.get("total_tokens"))
        cost_usd = _sum_optional_float(cost_usd, usage.get("cost_usd"))

        raw_assignments = parsed.get("assignments")
        if not isinstance(raw_assignments, list):
            raw_assignments = []

        seen_in_chunk: set[int] = set()
        for item in raw_assignments:
            if not isinstance(item, dict):
                continue
            try:
                idx = int(item.get("idx"))  # type: ignore[arg-type]
            except (TypeError, ValueError):
                continue
            if idx < 1 or idx > len(chunk) or idx in seen_in_chunk:
                continue
            seen_in_chunk.add(idx)
            rel = chunk[idx - 1]
            rid = int(rel["release_id"])

            series_name = _normalize_series_name(item.get("series_name"), canonical_names)
            raw_media = str(item.get("media_type") or "other").strip().lower()
            media_type = raw_media if raw_media in _VALID_MEDIA_TYPES else "other"
            if series_name is None:
                media_type = "other"
            raw_conf = str(item.get("confidence") or "medium").strip().lower()
            confidence = raw_conf if raw_conf in _VALID_CONFIDENCES else "medium"

            entry = {
                "release_id": rid,
                "series_name": series_name,
                "media_type": media_type,
                "confidence": confidence,
            }
            all_entries.append(entry)
            assignments_out.append(
                {
                    **entry,
                    "title": str(rel.get("title") or ""),
                }
            )

    tagged_count, standalone_count = store.bulk_upsert_ai_series(
        all_entries,
        overwrite_ai=(mode == "retag_ai"),
    )

    return {
        "processed": len(all_entries),
        "tagged": tagged_count,
        "standalone": standalone_count,
        "skipped_manual": skipped_manual,
        "series_count": len(store.list_distinct_series()),
        "usage": {
            "model": model_used,
            "prompt_tokens": prompt_tokens,
            "completion_tokens": completion_tokens,
            "total_tokens": total_tokens,
            "cost_usd": cost_usd,
        },
        "assignments": assignments_out,
    }
