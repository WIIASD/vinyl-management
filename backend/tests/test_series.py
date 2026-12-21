from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from fastapi.testclient import TestClient

from app.config import Settings
from app.db import VinylStore
from app.main import create_app
from app.services.llm_client import LLMError
from app.services.series_tagger import auto_tag_collection_series
from app.services.valuation import clean_artist_name, extract_clean_artists


class FakeLLMClient:
    def __init__(
        self,
        responses: list[dict[str, Any]] | None = None,
        *,
        configured: bool = True,
        fail_with: Exception | None = None,
        model: str = "google/gemini-2.5-flash-lite",
    ) -> None:
        self._responses = list(responses or [])
        self._configured = configured
        self._fail_with = fail_with
        self.default_model = model
        self.calls: list[dict[str, Any]] = []

    @property
    def is_configured(self) -> bool:
        return self._configured

    async def chat_json(
        self,
        messages: list[dict[str, Any]],
        *,
        max_tokens: int = 1200,
        temperature: float = 0.0,
        model: str | None = None,
        json_schema: dict[str, Any] | None = None,
        plugins: list[dict[str, Any]] | None = None,
    ) -> tuple[dict[str, Any], dict[str, Any]]:
        self.calls.append(
            {
                "messages": messages,
                "max_tokens": max_tokens,
                "temperature": temperature,
                "json_schema": json_schema,
            }
        )
        if self._fail_with is not None:
            raise self._fail_with
        if not self._responses:
            return {"assignments": []}, {
                "model": self.default_model,
                "prompt_tokens": 100,
                "completion_tokens": 50,
                "total_tokens": 150,
                "cost_usd": 0.0005,
            }
        parsed = self._responses.pop(0)
        return parsed, {
            "model": self.default_model,
            "prompt_tokens": 200,
            "completion_tokens": 100,
            "total_tokens": 300,
            "cost_usd": 0.001,
        }


def _make_release(
    release_id: int,
    title: str,
    artists: list[str],
    *,
    styles: list[str] | None = None,
    tracks: list[str] | None = None,
) -> dict[str, Any]:
    return {
        "instance_id": release_id * 10,
        "release_id": release_id,
        "folder_id": 1,
        "date_added": "2026-10-01T00:00:00Z",
        "rating": 0,
        "title": title,
        "artists": artists,
        "year": 2024,
        "genres": ["Stage & Screen"],
        "styles": styles or ["Soundtrack"],
        "labels": [],
        "formats": [{"name": "Vinyl", "qty": "1", "descriptions": ["LP"]}],
        "cover_image": None,
        "thumb": None,
        "tracklist": [
            {"position": f"A{i + 1}", "title": t, "duration": "3:00", "type": "track"}
            for i, t in enumerate(tracks or [])
        ],
        "identifiers": [],
        "community": {},
        "videos": [],
        "notes": [],
        "lowest_price": 50.0,
        "num_for_sale": 2,
    }


def _build_app(tmp_path: Path, llm_client: FakeLLMClient):
    store = VinylStore(tmp_path / "vinyl.db")
    settings = Settings(
        data_dir=tmp_path,
        db_path=tmp_path / "vinyl.db",
        static_dir=tmp_path / "nonexistent",
        discogs_token=None,
        discogs_username="demo",
        discogs_env_file=None,
        legacy_vinyl_dir=None,
        enable_scheduler=False,
    )
    app = create_app(settings=settings, store=store, llm_client=llm_client)  # type: ignore[arg-type]
    return TestClient(app), store


def test_artist_name_cleaning_and_collection_facets(tmp_path: Path):
    assert clean_artist_name("Lisa (68)") == "Lisa"
    assert clean_artist_name("Hiroyuki Sawano") == "Hiroyuki Sawano"
    assert extract_clean_artists(["Hiroyuki Sawano", "hiroyuki sawano", "Lisa (68)", " "]) == [
        "Hiroyuki Sawano",
        "Lisa",
    ]

    client, store = _build_app(tmp_path, FakeLLMClient())
    store.upsert_release(_make_release(101, "Best Vol 1", ["Ado (18)", "ado"]))
    store.upsert_release(
        _make_release(102, "UC OST", ["Hiroyuki Sawano", "Hiroyuki Sawano"])
    )

    resp = client.get("/api/collection")
    assert resp.status_code == 200
    data = resp.json()
    assert data["facets"]["artists"] == ["Ado", "Hiroyuki Sawano"]
    assert data["facets"]["series"] == []
    assert data["items"][0]["series"] is None


def test_manual_series_set_rename_merge_and_clear(tmp_path: Path):
    client, store = _build_app(tmp_path, FakeLLMClient())
    store.upsert_release(_make_release(1, "Demon Slayer OST", ["Yuki Kajiura"]))
    store.upsert_release(_make_release(2, "Gurenge", ["Lisa (68)"]))
    store.upsert_release(_make_release(3, "Cantopop Album", ["Eason Chan"]))

    # Missing release returns 404
    assert (
        client.put("/api/series/releases/999", json={"series_name": "Nope", "media_type": "anime"})
        .status_code
        == 404
    )

    # Set manual tags with inconsistent casing/names
    r1 = client.put(
        "/api/series/releases/1",
        json={"series_name": "Demon Slayer", "media_type": "anime"},
    )
    assert r1.status_code == 200
    assert r1.json()["series"] == {
        "name": "Demon Slayer",
        "media_type": "anime",
        "source": "manual",
        "confidence": "high",
    }

    r2 = client.put(
        "/api/series/releases/2",
        json={"series_name": "Kimetsu no Yaiba", "media_type": "other"},
    )
    assert r2.status_code == 200

    # Collection + detail reflect series tags and facets
    col = client.get("/api/collection").json()
    assert col["facets"]["series"] == ["Demon Slayer", "Kimetsu no Yaiba"]
    detail = client.get("/api/collection/1").json()
    assert detail["series"]["name"] == "Demon Slayer"

    # Merge Kimetsu no Yaiba into Demon Slayer (case-insensitive)
    merge = client.post(
        "/api/series/rename",
        json={
            "old_name": "kimetsu no yaiba",
            "new_name": "Demon Slayer",
            "media_type": "anime",
        },
    )
    assert merge.status_code == 200
    assert merge.json() == {
        "old_name": "kimetsu no yaiba",
        "new_name": "Demon Slayer",
        "updated": 1,
    }

    status = client.get("/api/series/status").json()
    assert status["total_releases"] == 3
    assert status["tagged_count"] == 2
    assert status["standalone_count"] == 0
    assert status["untagged_count"] == 1
    assert status["manual_count"] == 2
    assert status["series"] == [
        {"name": "Demon Slayer", "media_type": "anime", "count": 2, "manual_count": 2}
    ]

    # Clear one release manually
    clr = client.put(
        "/api/series/releases/2",
        json={"series_name": None, "media_type": "other"},
    )
    assert clr.status_code == 200
    assert clr.json() == {"release_id": 2, "series": None}
    assert store.get_release_series(2)["source"] == "manual"  # type: ignore[index]

    # Clear an entire franchise via rename with empty new_name
    clr_all = client.post(
        "/api/series/rename",
        json={"old_name": "Demon Slayer", "new_name": ""},
    )
    assert clr_all.status_code == 200
    assert clr_all.json()["updated"] == 1
    assert client.get("/api/series/status").json()["series"] == []
    assert (
        client.post("/api/series/rename", json={"old_name": "Unknown", "new_name": "X"}).status_code
        == 404
    )


def test_auto_tag_errors_when_unconfigured_or_llm_fails(tmp_path: Path):
    unconf_client, _store = _build_app(tmp_path / "u", FakeLLMClient(configured=False))
    assert unconf_client.post("/api/series/auto-tag", json={"mode": "untagged"}).status_code == 503

    fail_client, fail_store = _build_app(
        tmp_path / "f",
        FakeLLMClient(fail_with=LLMError("upstream boom")),
    )
    fail_store.upsert_release(_make_release(10, "Celeste OST", ["Lena Raine"]))
    r = fail_client.post("/api/series/auto-tag", json={"mode": "untagged"})
    assert r.status_code == 502
    assert "upstream boom" in r.json()["detail"]


def test_auto_tag_preserves_manual_and_skips_checked_standalone(tmp_path: Path):
    # Titles sorted alphabetically: "Cantopop Solo" (idx=1, rid=3), "Celeste B-Sides" (idx=2, rid=2)
    llm = FakeLLMClient(
        responses=[
            {
                "assignments": [
                    {
                        "idx": 2,
                        "series_name": "celeste",
                        "media_type": "game",
                        "confidence": "high",
                    },
                    {
                        "idx": 1,
                        "series_name": None,
                        "media_type": "other",
                        "confidence": "high",
                    },
                ]
            },
            {
                "assignments": [
                    {
                        "idx": 2,
                        "series_name": "Celeste Updated",
                        "media_type": "game",
                        "confidence": "high",
                    },
                    {
                        "idx": 1,
                        "series_name": None,
                        "media_type": "other",
                        "confidence": "high",
                    },
                ]
            },
        ]
    )
    client, store = _build_app(tmp_path, llm)
    store.upsert_release(_make_release(1, "Manual Tagged", ["Artist A"]))
    store.upsert_release(_make_release(2, "Celeste B-Sides", ["Lena Raine"]))
    store.upsert_release(_make_release(3, "Cantopop Solo", ["Eason Chan"]))
    store.upsert_release(_make_release(4, "Manual Cleared", ["Artist B"]))

    # Manual tag and manual clear must never be overwritten
    store.upsert_release_series(1, series_name="Celeste", media_type="game", source="manual")
    store.upsert_release_series(4, series_name=None, media_type="other", source="manual")

    r1 = client.post("/api/series/auto-tag", json={"mode": "untagged"})
    assert r1.status_code == 200
    body1 = r1.json()
    assert body1["processed"] == 2
    assert body1["tagged"] == 1
    assert body1["standalone"] == 1
    assert body1["skipped_manual"] == 2
    assert body1["usage"]["total_tokens"] == 300
    assert body1["usage"]["cost_usd"] == 0.001

    # Verify prompt uses 1-based idx and does not expose Discogs release_id
    first_prompt = json.loads(llm.calls[0]["messages"][1]["content"])
    assert [item["idx"] for item in first_prompt["releases"]] == [1, 2]
    assert all("release_id" not in item for item in first_prompt["releases"])

    # Verify case-insensitive canonical snap to "Celeste"
    assert store.get_release_series(2)["series_name"] == "Celeste"  # type: ignore[index]
    assert store.get_release_series(3)["series_name"] is None  # type: ignore[index]
    assert store.get_release_series(4)["series_name"] is None  # type: ignore[index]
    assert store.get_release_series(4)["source"] == "manual"  # type: ignore[index]

    # Incremental run should skip standalone (release 3) and manual entries (1, 4)
    r_noop = client.post("/api/series/auto-tag", json={"mode": "untagged"})
    assert r_noop.status_code == 200
    assert r_noop.json()["processed"] == 0
    assert len(llm.calls) == 1

    # retag_ai updates AI entries (2, 3) while keeping manual (1, 4) untouched
    r_retag = client.post("/api/series/auto-tag", json={"mode": "retag_ai"})
    assert r_retag.status_code == 200
    assert r_retag.json()["processed"] == 2
    assert r_retag.json()["skipped_manual"] == 2
    assert store.get_release_series(1)["series_name"] == "Celeste"  # type: ignore[index]
    assert store.get_release_series(1)["source"] == "manual"  # type: ignore[index]
    assert store.get_release_series(2)["series_name"] == "Celeste Updated"  # type: ignore[index]
    assert store.get_release_series(4)["series_name"] is None  # type: ignore[index]
    assert store.get_release_series(4)["source"] == "manual"  # type: ignore[index]


async def test_auto_tag_batching_propagates_canonical_names(tmp_path: Path):
    store = VinylStore(tmp_path / "batch.db")
    store.upsert_release(_make_release(10, "Alpha Gundam", ["Hiroyuki Sawano"]))
    store.upsert_release(_make_release(20, "Beta Gundam", ["Toshihiko Sahashi"]))
    store.upsert_release(_make_release(30, "Gamma NieR", ["Keiichi Okabe"]))

    llm = FakeLLMClient(
        responses=[
            {
                "assignments": [
                    {
                        "idx": 1,
                        "series_name": "Mobile Suit Gundam",
                        "media_type": "anime",
                        "confidence": "high",
                    },
                    {
                        "idx": 2,
                        "series_name": "mobile suit gundam",
                        "media_type": "anime",
                        "confidence": "high",
                    },
                ]
            },
            {
                "assignments": [
                    {
                        "idx": 1,
                        "series_name": "NieR",
                        "media_type": "game",
                        "confidence": "high",
                    }
                ]
            },
        ]
    )

    result = await auto_tag_collection_series(store, llm, mode="untagged", batch_size=2)  # type: ignore[arg-type]
    assert len(llm.calls) == 2
    first_prompt = json.loads(llm.calls[0]["messages"][1]["content"])
    assert [item["idx"] for item in first_prompt["releases"]] == [1, 2]
    assert all("release_id" not in item for item in first_prompt["releases"])
    second_prompt = json.loads(llm.calls[1]["messages"][1]["content"])
    assert second_prompt["existing_series"] == ["Mobile Suit Gundam"]
    assert [item["idx"] for item in second_prompt["releases"]] == [1]
    assert all("release_id" not in item for item in second_prompt["releases"])
    assert result["tagged"] == 3
    assert result["usage"]["total_tokens"] == 600
    assert result["usage"]["cost_usd"] == 0.002
    assert store.get_release_series(20)["series_name"] == "Mobile Suit Gundam"  # type: ignore[index]
