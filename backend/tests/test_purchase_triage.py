from __future__ import annotations

import base64
import json
import struct
from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient

from app.config import Settings, load_settings
from app.db import VinylStore
from app.main import create_app
from app.services.cover_service import CoverError
from app.services.llm_client import (
    LLMClient,
    LLMError,
    LLMNotConfiguredError,
    extract_json_object,
)
from app.services.purchase_triage import (
    _PREORDER_SYSTEM_PROMPT,
    _RECEIPT_METADATA_SYSTEM_PROMPT,
    _SYSTEM_PROMPT,
    decode_receipt_data_url_bytes,
    normalize_iso_date,
)


class DummyDiscogs:
    is_configured = False

    async def get_collection_folders(self, username):
        return []

    async def get_collection_fields(self, username):
        return []

    async def get_collection_releases(self, username):
        return []

    async def get_wantlist(self, username):
        return []

    async def get_collection_value(self, username):
        return {}


def _make_png_data_url(width: int = 16, height: int = 16) -> str:
    ihdr = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    raw = b"\x89PNG\r\n\x1a\n" + struct.pack(">I", len(ihdr)) + b"IHDR" + ihdr + b"\x00\x00\x00\x00"
    return f"data:image/png;base64,{base64.b64encode(raw).decode('ascii')}"


def _seed_releases(store: VinylStore) -> None:
    store.upsert_releases_bulk(
        [
            {
                "instance_id": 1,
                "release_id": 201,
                "folder_id": 1,
                "date_added": "2026-06-10T00:00:00Z",
                "rating": 0,
                "title": "Fog Hill OST",
                "artists": ["Composer A"],
                "year": 2026,
                "genres": ["Stage & Screen"],
                "styles": ["Soundtrack"],
                "labels": [],
                "formats": [],
                "cover_image": None,
                "thumb": None,
                "master_id": None,
                "tracklist": [],
                "identifiers": [],
                "community": {},
                "videos": [],
                "notes": [],
                "media_condition": None,
                "sleeve_condition": None,
                "notes_text": "Order #XY12345",
                "lowest_price": 60.0,
                "num_for_sale": 1,
                "price_updated_at": None,
                "details_fetched_at": None,
                "synced_at": None,
            },
            {
                "instance_id": 2,
                "release_id": 202,
                "folder_id": 1,
                "date_added": "2026-07-01T00:00:00Z",
                "rating": 0,
                "title": "Already Dated LP",
                "artists": ["Artist B"],
                "year": 2025,
                "genres": ["Pop"],
                "styles": [],
                "labels": [],
                "formats": [],
                "cover_image": None,
                "thumb": None,
                "master_id": None,
                "tracklist": [],
                "identifiers": [],
                "community": {},
                "videos": [],
                "notes": [],
                "media_condition": None,
                "sleeve_condition": None,
                "notes_text": None,
                "lowest_price": 30.0,
                "num_for_sale": 2,
                "price_updated_at": None,
                "details_fetched_at": None,
                "synced_at": None,
            },
        ],
        delete_missing=True,
    )
    store.upsert_purchase(
        201,
        price_usd=57.3,
        retailer="Xianyu",
        purchase_date=None,
        currency="CNY",
        original_amount=399.0,
        notes="Order #XY12345",
    )
    store.upsert_purchase(
        202,
        price_usd=30.0,
        retailer="Amazon",
        purchase_date="2026-01-10",
        currency="USD",
        original_amount=30.0,
        notes=None,
    )


def _build_client(
    tmp_path: Path,
    *,
    llm_client: LLMClient | None = None,
    read_only: bool = False,
) -> TestClient:
    settings = Settings(
        data_dir=tmp_path,
        db_path=tmp_path / "vinyl.db",
        static_dir=tmp_path / "static",
        discogs_token=None,
        discogs_username="demo",
        discogs_env_file=None,
        legacy_vinyl_dir=None,
        enable_scheduler=False,
        read_only=read_only,
    )
    store = VinylStore(settings.db_path)
    _seed_releases(store)
    app = create_app(
        settings=settings,
        store=store,
        discogs_client=DummyDiscogs(),
        llm_client=llm_client,
    )
    return TestClient(app)


def test_load_settings_reads_openrouter_env_file(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    env_file = tmp_path / "openrouter.env"
    env_file.write_text(
        "OPENROUTER_API_KEY='sk-or-test-123'\nOPENROUTER_API_URL=https://proxy.example/api/v1/\n",
        encoding="utf-8",
    )
    for var in (
        "LLM_API_KEY",
        "OPENROUTER_API_KEY",
        "LLM_BASE_URL",
        "OPENROUTER_API_URL",
        "LLM_MODEL",
        "LLM_TIMEOUT_SECONDS",
    ):
        monkeypatch.delenv(var, raising=False)
    monkeypatch.setenv("LLM_ENV_FILE", str(env_file))
    monkeypatch.setenv("LLM_MODEL", "openai/gpt-4.1-nano")

    settings = load_settings()
    assert settings.llm_configured is True
    assert settings.llm_api_key == "sk-or-test-123"
    assert settings.llm_base_url == "https://proxy.example/api/v1"
    assert settings.llm_model == "openai/gpt-4.1-nano"


def test_extract_json_object_and_normalize_date() -> None:
    assert extract_json_object('```json\n{"ok": true}\n```') == {"ok": True}
    assert extract_json_object('Sure! Result:\n{"matches": []}\nHope that helps.') == {
        "matches": []
    }
    # Trailing comma
    assert extract_json_object('{"matches": [{"release_id": 1,}], "unmatched": [],}') == {
        "matches": [{"release_id": 1}],
        "unmatched": [],
    }
    # Raw newline inside string (strict=False)
    assert extract_json_object('{"matches": [], "note": "line1\nline2"}') == {
        "matches": [],
        "note": "line1\nline2",
    }
    # Trailing commentary containing braces (raw_decode)
    assert extract_json_object('{"matches": [], "unmatched": []} (note: {extra})') == {
        "matches": [],
        "unmatched": [],
    }
    # Top-level array of match objects
    assert extract_json_object('[{"release_id": 201, "purchase_date": "2026-06-05"}]') == {
        "matches": [{"release_id": 201, "purchase_date": "2026-06-05"}],
        "unmatched": [],
    }
    with pytest.raises(LLMError):
        extract_json_object("no json here")

    assert normalize_iso_date("2026-06-05") == "2026-06-05"
    assert normalize_iso_date("2026/6/5") == "2026-06-05"
    assert normalize_iso_date("6/5/2026") == "2026-06-05"
    assert normalize_iso_date("2026年6月5日") == "2026-06-05"
    assert normalize_iso_date("2026-02-30") is None
    assert normalize_iso_date("1899-01-01") is None
    assert normalize_iso_date("not-a-date") is None


@pytest.mark.asyncio
async def test_llm_client_chat_json_strips_fences_and_parses_usage() -> None:
    captured: dict = {}

    def handler(request: httpx.Request) -> httpx.Response:
        captured["url"] = str(request.url)
        captured["auth"] = request.headers.get("Authorization")
        captured["title"] = request.headers.get("X-Title")
        captured["body"] = json.loads(request.content.decode("utf-8"))
        return httpx.Response(
            200,
            json={
                "model": "google/gemini-2.5-flash-lite",
                "choices": [{"message": {"content": '```json\n{"ok": true}\n```'}}],
                "usage": {
                    "prompt_tokens": 120,
                    "completion_tokens": 15,
                    "total_tokens": 135,
                    "cost": 0.000018,
                },
            },
        )

    client = LLMClient(
        "sk-test",
        base_url="https://openrouter.example/api/v1",
        transport=httpx.MockTransport(handler),
    )
    parsed, usage = await client.chat_json([{"role": "user", "content": "ping"}])
    assert parsed == {"ok": True}
    assert usage == {
        "model": "google/gemini-2.5-flash-lite",
        "prompt_tokens": 120,
        "completion_tokens": 15,
        "total_tokens": 135,
        "cost_usd": 0.000018,
    }
    assert captured["url"] == "https://openrouter.example/api/v1/chat/completions"
    assert captured["auth"] == "Bearer sk-test"
    assert captured["title"] == "Vinyl Management"
    assert captured["body"]["response_format"] == {"type": "json_object"}

    unconfigured = LLMClient(None)
    with pytest.raises(LLMNotConfiguredError):
        await unconfigured.chat_json([{"role": "user", "content": "ping"}])


@pytest.mark.asyncio
async def test_llm_client_json_schema_fallback_and_truncation() -> None:
    schema = {
        "name": "test_schema",
        "strict": True,
        "schema": {
            "type": "object",
            "properties": {"ok": {"type": "boolean"}},
            "required": ["ok"],
            "additionalProperties": False,
        },
    }

    # 1. Sends json_schema when provided
    sent_formats: list[dict] = []

    def schema_ok_handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8"))
        sent_formats.append(body["response_format"])
        return httpx.Response(
            200,
            json={
                "model": "google/gemini-2.5-flash-lite",
                "choices": [{"message": {"content": '{"ok": true}'}, "finish_reason": "stop"}],
                "usage": {"total_tokens": 10},
            },
        )

    client_ok = LLMClient("sk-test", transport=httpx.MockTransport(schema_ok_handler))
    parsed, _usage = await client_ok.chat_json(
        [{"role": "user", "content": "ping"}], json_schema=schema
    )
    assert parsed == {"ok": True}
    assert sent_formats == [{"type": "json_schema", "json_schema": schema}]

    # 2. Falls back once to json_object on HTTP 400
    fallback_formats: list[dict] = []

    def fallback_handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8"))
        fallback_formats.append(body["response_format"])
        if len(fallback_formats) == 1:
            return httpx.Response(400, json={"error": {"message": "schema unsupported"}})
        return httpx.Response(
            200,
            json={
                "model": "google/gemini-2.5-flash-lite",
                "choices": [{"message": {"content": '{"ok": true}'}, "finish_reason": "stop"}],
                "usage": {"total_tokens": 12},
            },
        )

    client_fb = LLMClient("sk-test", transport=httpx.MockTransport(fallback_handler))
    parsed_fb, _usage_fb = await client_fb.chat_json(
        [{"role": "user", "content": "ping"}], json_schema=schema
    )
    assert parsed_fb == {"ok": True}
    assert fallback_formats == [
        {"type": "json_schema", "json_schema": schema},
        {"type": "json_object"},
    ]

    # 3. Reports truncation clearly when finish_reason == "length"
    def truncated_handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={
                "model": "google/gemini-2.5-flash-lite",
                "choices": [
                    {
                        "message": {"content": '{"matches": [{"release_id": 201'},
                        "finish_reason": "length",
                    }
                ],
                "usage": {"completion_tokens": 4096},
            },
        )

    client_trunc = LLMClient("sk-test", transport=httpx.MockTransport(truncated_handler))
    with pytest.raises(LLMError, match="truncated"):
        await client_trunc.chat_json([{"role": "user", "content": "ping"}], json_schema=schema)


def test_triage_endpoints_full_matrix(tmp_path: Path) -> None:
    # 1. Unconfigured returns llm_configured=False and POST -> 503
    unconf_client = _build_client(tmp_path / "unconf", llm_client=LLMClient(None))
    st = unconf_client.get("/api/purchases/triage/status")
    assert st.status_code == 200
    assert st.json()["llm_configured"] is False

    res_503 = unconf_client.post(
        "/api/purchases/triage/screenshot",
        json={"image_data_url": _make_png_data_url()},
    )
    assert res_503.status_code == 503

    # 2. Configured happy path + hallucinated ID + duplicate ID keeps highest confidence
    captured_payload: dict = {}

    def ok_handler(request: httpx.Request) -> httpx.Response:
        captured_payload.update(json.loads(request.content.decode("utf-8")))
        model_reply = {
            "matches": [
                {
                    "release_id": 201,
                    "purchase_date": "2026-06-01",
                    "confidence": "low",
                    "evidence": "weak line",
                },
                {
                    "release_id": 201,
                    "purchase_date": "2026/06/05",
                    "confidence": "high",
                    "evidence": "Ordered 2026/06/05 XY12345",
                },
                {
                    "release_id": 999999,
                    "title": "Hallucinated Album",
                    "purchase_date": "2026-04-02",
                    "confidence": "medium",
                    "evidence": "Order #BAD",
                },
            ],
            "unmatched": [
                {
                    "label": "Other Vinyl",
                    "purchase_date": "2026年5月1日",
                    "evidence": "2026年5月1日",
                }
            ],
        }
        return httpx.Response(
            200,
            json={
                "model": "google/gemini-2.5-flash-lite",
                "choices": [{"message": {"content": f"```json\n{json.dumps(model_reply)}\n```"}}],
                "usage": {
                    "prompt_tokens": 500,
                    "completion_tokens": 90,
                    "total_tokens": 590,
                    "cost": 0.000086,
                },
            },
        )

    llm_ok = LLMClient("sk-test", transport=httpx.MockTransport(ok_handler))
    client = _build_client(tmp_path / "ok", llm_client=llm_ok)

    st_ok = client.get("/api/purchases/triage/status")
    assert st_ok.status_code == 200
    assert st_ok.json() == {
        "llm_configured": True,
        "llm_model": "google/gemini-2.5-flash-lite",
    }

    # Invalid base64 -> 400
    bad_res = client.post(
        "/api/purchases/triage/screenshot",
        json={"image_data_url": "data:image/png;base64,!!!not-base64!!!"},
    )
    assert bad_res.status_code == 400

    # Non-image payload -> 400
    not_img = base64.b64encode(b"<html>fake</html>").decode("ascii")
    bad_img_res = client.post(
        "/api/purchases/triage/screenshot",
        json={"image_data_url": f"data:image/png;base64,{not_img}"},
    )
    assert bad_img_res.status_code == 400

    # Cross-origin blocked -> 403
    csrf_res = client.post(
        "/api/purchases/triage/screenshot",
        json={"image_data_url": _make_png_data_url()},
        headers={"Origin": "https://evil.example"},
    )
    assert csrf_res.status_code == 403

    # Valid request -> 200
    ok_res = client.post(
        "/api/purchases/triage/screenshot",
        json={"image_data_url": _make_png_data_url()},
    )
    assert ok_res.status_code == 200
    body = ok_res.json()
    assert body["candidates_considered"] == 1
    assert len(body["matches"]) == 1
    assert body["matches"][0]["release_id"] == 201
    assert body["matches"][0]["purchase_date"] == "2026-06-05"
    assert body["matches"][0]["confidence"] == "high"
    assert body["matches"][0]["retailer"] == "Xianyu"
    assert len(body["unmatched"]) == 2
    assert body["unmatched"][0]["label"] == "Hallucinated Album"
    assert body["unmatched"][0]["purchase_date"] == "2026-04-02"
    assert body["unmatched"][1]["label"] == "Other Vinyl"
    assert body["unmatched"][1]["purchase_date"] == "2026-05-01"
    assert body["usage"]["cost_usd"] == 0.000086
    assert captured_payload["response_format"]["type"] == "json_schema"
    assert captured_payload["max_tokens"] == 4096
    # Verify already-dated release 202 was not sent to LLM and duplicate notes were deduped
    user_text = captured_payload["messages"][1]["content"][0]["text"]
    assert "Fog Hill OST" in user_text
    assert "Already Dated LP" not in user_text
    assert "Order #XY12345 | Order #XY12345" not in user_text

    # 3. read_only=True -> 403
    ro_client = _build_client(tmp_path / "ro", llm_client=llm_ok, read_only=True)
    ro_res = ro_client.post(
        "/api/purchases/triage/screenshot",
        json={"image_data_url": _make_png_data_url()},
    )
    assert ro_res.status_code == 403

    # 4. Upstream LLM error -> 502
    def err_handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(429, json={"error": {"message": "Rate limited"}})

    err_client = _build_client(
        tmp_path / "err",
        llm_client=LLMClient("sk-test", transport=httpx.MockTransport(err_handler)),
    )
    err_res = err_client.post(
        "/api/purchases/triage/screenshot",
        json={"image_data_url": _make_png_data_url()},
    )
    assert err_res.status_code == 502


def _wait_for_queue_idle(client: TestClient, timeout_s: float = 5.0) -> dict:
    import time

    deadline = time.monotonic() + timeout_s
    while time.monotonic() < deadline:
        res = client.get("/api/purchases/triage/queue")
        assert res.status_code == 200
        body = res.json()
        if not body["running"]:
            return body
        time.sleep(0.05)
    raise AssertionError("Triage queue did not become idle in time")


def test_triage_queue_micro_batches_persistence_dismiss_and_auto_prune(tmp_path: Path) -> None:
    call_image_counts: list[int] = []

    def batch_handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8"))
        user_parts = body["messages"][1]["content"]
        img_count = sum(1 for p in user_parts if p.get("type") == "image_url")
        call_image_counts.append(img_count)
        if len(call_image_counts) == 1:
            reply = {
                "matches": [
                    {
                        "release_id": 201,
                        "purchase_date": "2026-06-01",
                        "confidence": "medium",
                        "evidence": "First batch",
                    }
                ],
                "unmatched": [
                    {"label": "Extra Vinyl", "purchase_date": "2026-05-01", "evidence": "x"}
                ],
            }
            usage = {
                "prompt_tokens": 600,
                "completion_tokens": 90,
                "total_tokens": 690,
                "cost": 0.00009,
            }
        else:
            reply = {
                "matches": [
                    {
                        "release_id": 201,
                        "purchase_date": "2026-06-05",
                        "confidence": "high",
                        "evidence": "Clearer second batch",
                    }
                ],
                "unmatched": [
                    {"label": "Extra Vinyl", "purchase_date": "2026-05-01", "evidence": "dup"}
                ],
            }
            usage = {
                "prompt_tokens": 300,
                "completion_tokens": 40,
                "total_tokens": 340,
                "cost": 0.00004,
            }
        return httpx.Response(
            200,
            json={
                "model": "google/gemini-2.5-flash-lite",
                "choices": [{"message": {"content": json.dumps(reply)}, "finish_reason": "stop"}],
                "usage": usage,
            },
        )

    llm = LLMClient("sk-test", transport=httpx.MockTransport(batch_handler))
    png = _make_png_data_url()
    with _build_client(tmp_path / "queue", llm_client=llm) as client:
        # Enqueue 4 images -> expects 2 LLM calls: 3 + 1
        enq = client.post(
            "/api/purchases/triage/queue",
            json={
                "images": [{"filename": f"s{i}.png", "image_data_url": png} for i in range(1, 5)]
            },
        )
        assert enq.status_code == 202
        final_state = _wait_for_queue_idle(client)

        assert sorted(call_image_counts, reverse=True) == [3, 1]
        assert final_state["counts"] == {
            "queued": 0,
            "scanning": 0,
            "done": 4,
            "error": 0,
            "total": 4,
        }
        assert len(final_state["matches"]) == 1
        assert final_state["matches"][0]["release_id"] == 201
        assert final_state["matches"][0]["purchase_date"] == "2026-06-05"
        assert final_state["matches"][0]["confidence"] == "high"
        assert len(final_state["unmatched"]) == 1
        assert final_state["usage"]["prompt_tokens"] == 900
        assert final_state["usage"]["completion_tokens"] == 130
        assert final_state["usage"]["total_tokens"] == 1030
        assert final_state["usage"]["cost_usd"] == pytest.approx(0.00013, abs=1e-8)

        # Archived file lives under receipts/ (SHA-256 deduplicated)
        receipts_dir = tmp_path / "queue" / "receipts"
        assert len(list(receipts_dir.iterdir())) == 1

        # Dismiss match
        dismiss = client.delete("/api/purchases/triage/queue/matches/201")
        assert dismiss.status_code == 204
        assert client.delete("/api/purchases/triage/queue/matches/201").status_code == 404
        assert client.get("/api/purchases/triage/queue").json()["matches"] == []

        # Re-enqueue one image and confirm applying purchase_date auto-prunes match & links receipt
        enq2 = client.post(
            "/api/purchases/triage/queue",
            json={"images": [{"filename": "s5.png", "image_data_url": png}]},
        )
        assert enq2.status_code == 202
        state2 = _wait_for_queue_idle(client)
        assert len(state2["matches"]) == 1

        save_res = client.put(
            "/api/collection/201/purchase",
            json={
                "price_usd": 57.3,
                "retailer": "Xianyu",
                "purchase_date": "2026-06-05",
                "currency": "CNY",
                "original_amount": 399.0,
                "notes": "Order #XY12345",
            },
        )
        assert save_res.status_code == 200
        assert client.get("/api/purchases/triage/queue").json()["matches"] == []
        assert len(client.get("/api/collection/201").json()["receipts"]) == 1

        # Clear removes queue items & unmatched, while preserving linked receipt
        cleared = client.delete("/api/purchases/triage/queue")
        assert cleared.status_code == 200
        assert cleared.json()["counts"]["total"] == 0
        assert cleared.json()["unmatched"] == []
        assert len(list(receipts_dir.iterdir())) == 1


def _make_pdf_data_url() -> tuple[bytes, str]:
    raw = b"%PDF-1.4\n1 0 obj <<>> endobj\n%%EOF\n"
    return raw, f"data:application/pdf;base64,{base64.b64encode(raw).decode('ascii')}"


def test_triage_queue_pdf_archive_order_details_and_serving(tmp_path: Path) -> None:
    pdf_bytes, pdf_url = _make_pdf_data_url()
    png_url = _make_png_data_url()
    captured_calls: list[dict] = []

    def mixed_handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8"))
        captured_calls.append(body)
        user_parts = body["messages"][1]["content"]
        has_pdf = any(p.get("type") == "file" for p in user_parts)
        if has_pdf:
            reply = {
                "matches": [
                    {
                        "release_id": 201,
                        "purchase_date": "2026-06-05",
                        "confidence": "high",
                        "evidence": "Order #XY12345 total 399 CNY",
                        "source_file_index": 1,
                        "order_number": "XY12345",
                        "retailer_detected": "Xianyu",
                        "currency": "cny",
                        "item_price": 350.0,
                        "shipping_cost": 49.0,
                        "tax_amount": 0.0,
                        "order_total": 399.0,
                    },
                    {
                        "release_id": 202,
                        "purchase_date": "2026-01-09",
                        "confidence": "high",
                        "evidence": "Already Dated LP receipt",
                        "source_file_index": 1,
                        "order_number": "AMZ-202",
                        "retailer_detected": "Amazon",
                        "currency": "USD",
                        "item_price": 25.0,
                        "shipping_cost": 0.0,
                        "tax_amount": 5.0,
                        "order_total": 30.0,
                    },
                ],
                "unmatched": [
                    {
                        "label": "Ghost Echo",
                        "purchase_date": None,
                        "evidence": "echoed note",
                        "source_file_index": 0,
                    },
                    {
                        "label": "Fog Hill OST",
                        "purchase_date": None,
                        "evidence": "duplicate",
                        "source_file_index": 1,
                    },
                    {
                        "label": "Other Vinyl",
                        "purchase_date": "2026-03-01",
                        "evidence": "Order #O1",
                        "source_file_index": 1,
                    },
                ],
            }
            usage = {
                "prompt_tokens": 500,
                "completion_tokens": 90,
                "total_tokens": 590,
                "cost": 0.00009,
            }
        else:
            reply = {"matches": [], "unmatched": []}
            usage = {
                "prompt_tokens": 200,
                "completion_tokens": 10,
                "total_tokens": 210,
                "cost": 0.00002,
            }
        return httpx.Response(
            200,
            json={
                "model": "google/gemini-2.5-flash-lite",
                "choices": [{"message": {"content": json.dumps(reply)}, "finish_reason": "stop"}],
                "usage": usage,
            },
        )

    llm = LLMClient("sk-test", transport=httpx.MockTransport(mixed_handler))
    with _build_client(tmp_path / "pdfq", llm_client=llm) as client:
        enq = client.post(
            "/api/purchases/triage/queue",
            json={
                "scope": "missing_receipts",
                "images": [
                    {"filename": "blank.png", "image_data_url": png_url},
                    {"filename": "receipt.pdf", "image_data_url": pdf_url},
                ],
            },
        )
        assert enq.status_code == 202
        state = _wait_for_queue_idle(client)

        assert len(captured_calls) == 2
        pdf_call = next(c for c in captured_calls if c.get("plugins"))
        png_call = next(c for c in captured_calls if not c.get("plugins"))
        assert pdf_call["plugins"] == [{"id": "file-parser", "pdf": {"engine": "native"}}]
        assert sum(1 for p in pdf_call["messages"][1]["content"] if p.get("type") == "file") == 1
        assert (
            sum(1 for p in pdf_call["messages"][1]["content"] if p.get("type") == "image_url") == 0
        )
        assert (
            sum(1 for p in png_call["messages"][1]["content"] if p.get("type") == "image_url") == 1
        )

        pdf_user_text = pdf_call["messages"][1]["content"][0]["text"]
        assert "Already Dated LP" in pdf_user_text
        assert '"existing_date": "2026-01-10"' in pdf_user_text

        assert [u["label"] for u in state["unmatched"]] == ["Other Vinyl"]
        assert state["coverage"] == {
            "total_priced": 2,
            "with_receipt": 0,
            "no_receipt": 0,
            "missing_receipt": 2,
            "missing_date": 1,
            "unpriced_missing_receipt": 0,
        }

        by_id = {m["release_id"]: m for m in state["matches"]}
        assert set(by_id) == {201, 202}
        m = by_id[201]
        assert m["receipt_filename"] == "receipt.pdf"
        assert m["order_number"] == "XY12345"
        assert m["currency"] == "CNY"
        assert m["item_price"] == 350.0
        assert m["shipping_cost"] == 49.0
        assert m["tax_amount"] == 0.0
        assert m["order_total"] == 399.0
        assert m["already_dated"] is False
        receipt_id = m["receipt_id"]
        assert receipt_id is not None

        m2 = by_id[202]
        assert m2["already_dated"] is True
        assert m2["existing_purchase_date"] == "2026-01-10"
        assert m2["purchase_date"] == "2026-01-09"

        receipts_dir = tmp_path / "pdfq" / "receipts"
        assert len(list(receipts_dir.iterdir())) == 2

        applied = client.post(
            "/api/purchases/triage/queue/apply",
            json={
                "items": [
                    {"release_id": 201, "purchase_date": "2026-06-04"},
                    {"release_id": 202, "purchase_date": "2026-01-10"},
                ]
            },
        )
        assert applied.status_code == 200
        assert applied.json()["matches"] == []
        assert applied.json()["coverage"] == {
            "total_priced": 2,
            "with_receipt": 2,
            "no_receipt": 0,
            "missing_receipt": 0,
            "missing_date": 0,
            "unpriced_missing_receipt": 0,
        }

        detail = client.get("/api/collection/201").json()
        assert len(detail["receipts"]) == 1
        rr = detail["receipts"][0]
        assert rr["filename"] == "receipt.pdf"
        assert rr["content_type"] == "application/pdf"
        assert rr["purchase_date"] == "2026-06-04"
        assert rr["order_number"] == "XY12345"
        assert rr["order_total"] == 399.0
        assert rr["file_url"] == f"/api/receipts/{receipt_id}/file"

        file_res = client.get(rr["file_url"])
        assert file_res.status_code == 200
        assert file_res.headers["content-type"] == "application/pdf"
        assert file_res.headers["x-content-type-options"] == "nosniff"
        assert file_res.content == pdf_bytes

        assert client.delete("/api/purchases/triage/queue").status_code == 200
        remaining_files = [p.name for p in receipts_dir.iterdir()]
        assert len(remaining_files) == 1
        assert remaining_files[0].endswith(".pdf")

        # Unlink from 201: PDF stays because 202 still links it
        assert client.delete(f"/api/collection/201/receipts/{receipt_id}").status_code == 204
        assert len(list(receipts_dir.iterdir())) == 1
        # Unlink from 202: PDF is now orphaned and deleted
        assert client.delete(f"/api/collection/202/receipts/{receipt_id}").status_code == 204
        assert client.delete(f"/api/collection/202/receipts/{receipt_id}").status_code == 404
        assert list(receipts_dir.iterdir()) == []
        assert client.get("/api/collection/201").json()["receipts"] == []


def test_triage_queue_fallback_on_batch_error_and_security_matrix(tmp_path: Path) -> None:
    attempts: list[int] = []

    def fallback_handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8"))
        user_parts = body["messages"][1]["content"]
        img_count = sum(1 for p in user_parts if p.get("type") == "image_url")
        attempts.append(img_count)
        if img_count > 1:
            return httpx.Response(500, json={"error": {"message": "multi-image failed"}})
        # First single fallback succeeds, second fails
        if attempts.count(1) == 1:
            reply = {
                "matches": [
                    {
                        "release_id": 201,
                        "purchase_date": "2026-06-05",
                        "confidence": "high",
                        "evidence": "Fallback ok",
                    }
                ],
                "unmatched": [],
            }
            return httpx.Response(
                200,
                json={
                    "model": "google/gemini-2.5-flash-lite",
                    "choices": [
                        {"message": {"content": json.dumps(reply)}, "finish_reason": "stop"}
                    ],
                    "usage": {
                        "prompt_tokens": 100,
                        "completion_tokens": 20,
                        "total_tokens": 120,
                        "cost": 0.00002,
                    },
                },
            )
        return httpx.Response(502, json={"error": {"message": "bad image"}})

    png = _make_png_data_url()
    llm = LLMClient("sk-test", transport=httpx.MockTransport(fallback_handler))
    with _build_client(tmp_path / "fb", llm_client=llm) as client:
        enq = client.post(
            "/api/purchases/triage/queue",
            json={
                "images": [
                    {"filename": "good.png", "image_data_url": png},
                    {"filename": "bad.png", "image_data_url": png},
                ]
            },
        )
        assert enq.status_code == 202
        final_state = _wait_for_queue_idle(client)
        assert attempts == [2, 1, 1]
        assert final_state["counts"]["done"] == 1
        assert final_state["counts"]["error"] == 1
        assert len(final_state["matches"]) == 1
        assert final_state["matches"][0]["release_id"] == 201

        # Cross-origin POST & DELETE blocked
        assert (
            client.post(
                "/api/purchases/triage/queue",
                json={"images": [{"filename": "x.png", "image_data_url": png}]},
                headers={"Origin": "https://evil.example"},
            ).status_code
            == 403
        )
        assert (
            client.delete(
                "/api/purchases/triage/queue",
                headers={"Origin": "https://evil.example"},
            ).status_code
            == 403
        )
        # Invalid image -> 400
        assert (
            client.post(
                "/api/purchases/triage/queue",
                json={
                    "images": [
                        {"filename": "bad.png", "image_data_url": "data:image/png;base64,!!!"}
                    ]
                },
            ).status_code
            == 400
        )

    # Unconfigured -> 503
    with _build_client(tmp_path / "unconf_q", llm_client=LLMClient(None)) as unconf_client:
        assert (
            unconf_client.post(
                "/api/purchases/triage/queue",
                json={"images": [{"filename": "x.png", "image_data_url": png}]},
            ).status_code
            == 503
        )

    # read_only=True -> 403
    with _build_client(tmp_path / "ro_q", llm_client=llm, read_only=True) as ro_client:
        assert (
            ro_client.post(
                "/api/purchases/triage/queue",
                json={"images": [{"filename": "x.png", "image_data_url": png}]},
            ).status_code
            == 403
        )
        assert ro_client.delete("/api/purchases/triage/queue").status_code == 403


def test_list_triage_unmatched_suppresses_archived_receipts(tmp_path: Path) -> None:
    with _build_client(tmp_path / "suppress", llm_client=LLMClient(None)) as client:
        store: VinylStore = client.app.state.store
        store.upsert_releases_bulk(
            [
                {
                    "instance_id": 10,
                    "release_id": 301,
                    "folder_id": 1,
                    "date_added": "2025-12-01T00:00:00Z",
                    "rating": 0,
                    "title": "NieR: Become As Gods",
                    "artists": ["Keiichi Okabe"],
                    "year": 2024,
                    "genres": ["Stage & Screen"],
                    "styles": ["Soundtrack"],
                    "labels": [],
                    "formats": [],
                    "cover_image": None,
                    "thumb": None,
                    "master_id": None,
                    "tracklist": [],
                    "identifiers": [],
                    "community": {},
                    "videos": [],
                    "notes": [],
                    "media_condition": None,
                    "sleeve_condition": None,
                    "notes_text": None,
                    "lowest_price": 40.0,
                    "num_for_sale": 2,
                    "price_updated_at": None,
                    "details_fetched_at": None,
                    "synced_at": None,
                },
                {
                    "instance_id": 11,
                    "release_id": 302,
                    "folder_id": 1,
                    "date_added": "2025-12-01T00:00:00Z",
                    "rating": 0,
                    "title": "Aria",
                    "artists": ["Artist"],
                    "year": 2024,
                    "genres": [],
                    "styles": [],
                    "labels": [],
                    "formats": [],
                    "cover_image": None,
                    "thumb": None,
                    "master_id": None,
                    "tracklist": [],
                    "identifiers": [],
                    "community": {},
                    "videos": [],
                    "notes": [],
                    "media_condition": None,
                    "sleeve_condition": None,
                    "notes_text": None,
                    "lowest_price": 40.0,
                    "num_for_sale": 1,
                    "price_updated_at": None,
                    "details_fetched_at": None,
                    "synced_at": None,
                },
            ]
        )
        receipt = store.get_or_create_purchase_receipt(
            sha256="abc123",
            filename="order.pdf",
            content_type="application/pdf",
            file_ext="pdf",
            local_filename="abc123.pdf",
            byte_size=1234,
        )
        store.upsert_release_receipt(301, int(receipt["id"]), purchase_date="2024-12-02")
        store.upsert_release_receipt(302, int(receipt["id"]), purchase_date="2024-12-02")

        store.upsert_triage_unmatched(
            [
                {
                    "label": "nier - become as gods!",
                    "purchase_date": "2024-12-02",
                    "evidence": "exact normalized match",
                },
                {
                    "label": "Square Enix - NieR: Become As Gods (Vinyl LP)",
                    "purchase_date": "2024-12-02",
                    "evidence": "wrapped title match",
                },
                {
                    "label": "NieR: Glory To Mankind",
                    "purchase_date": "2024-12-02",
                    "evidence": "different release",
                },
                {
                    "label": "Mariah Carey Holiday",
                    "purchase_date": "2024-12-02",
                    "evidence": "short title Aria must not substring match",
                },
                {
                    "label": "Aria",
                    "purchase_date": "2024-12-02",
                    "evidence": "exact short title match",
                },
            ]
        )

        direct = store.list_triage_unmatched()
        assert [item["label"] for item in direct] == [
            "NieR: Glory To Mankind",
            "Mariah Carey Holiday",
        ]

        res = client.get("/api/purchases/triage/queue")
        assert res.status_code == 200
        assert [item["label"] for item in res.json()["unmatched"]] == [
            "NieR: Glory To Mankind",
            "Mariah Carey Holiday",
        ]


def test_manual_triage_match_edit_bundle_link_and_receipt_patch(tmp_path: Path) -> None:
    llm = LLMClient(None)
    with _build_client(tmp_path / "manual", llm_client=llm) as client:
        store: VinylStore = client.app.state.store
        receipt = store.get_or_create_purchase_receipt(
            sha256="bundle123",
            filename="bundle.jpg",
            content_type="image/jpeg",
            file_ext="jpg",
            local_filename="bundle123.jpg",
            byte_size=2048,
        )
        rid = int(receipt["id"])

        # Link first record (201) manually to receipt
        created_1 = client.post(
            "/api/purchases/triage/queue/matches",
            json={
                "release_id": 201,
                "receipt_id": rid,
                "purchase_date": "2026-01-14",
                "order_number": "ORD-850",
                "retailer_detected": "Xianyu",
                "currency": "CNY",
                "item_price": 850.0,
                "shipping_cost": 10.0,
                "order_total": 860.0,
            },
        )
        assert created_1.status_code == 201
        matches_1 = created_1.json()["matches"]
        assert len(matches_1) == 1
        assert matches_1[0]["release_id"] == 201
        assert matches_1[0]["item_price"] == 850.0
        assert matches_1[0]["confidence"] == "high"

        # Link sibling record (202) to same receipt without purchase_date -> copies sibling date
        created_2 = client.post(
            "/api/purchases/triage/queue/matches",
            json={
                "release_id": 202,
                "receipt_id": rid,
                "order_number": "ORD-850",
                "currency": "CNY",
                "order_total": 860.0,
            },
        )
        assert created_2.status_code == 201
        by_id = {m["release_id"]: m for m in created_2.json()["matches"]}
        assert set(by_id) == {201, 202}
        assert by_id[202]["purchase_date"] == "2026-01-14"
        assert by_id[202]["item_price"] is None

        # Unknown release / receipt -> 404
        assert (
            client.post(
                "/api/purchases/triage/queue/matches",
                json={"release_id": 999999, "receipt_id": rid},
            ).status_code
            == 404
        )
        assert (
            client.post(
                "/api/purchases/triage/queue/matches",
                json={"release_id": 201, "receipt_id": 999999},
            ).status_code
            == 404
        )

        # Cross-origin blocked -> 403
        assert (
            client.post(
                "/api/purchases/triage/queue/matches",
                json={"release_id": 201, "receipt_id": rid},
                headers={"Origin": "https://evil.example"},
            ).status_code
            == 403
        )

        # Edit 201: split prices + edit order number + clear tax_amount to null
        patched_201 = client.patch(
            "/api/purchases/triage/queue/matches/201",
            json={
                "item_price": 425.0,
                "shipping_cost": 5.0,
                "order_number": "ORD-850-FIXED",
                "currency": "cny",
                "tax_amount": None,
            },
        )
        assert patched_201.status_code == 200
        m201 = next(m for m in patched_201.json()["matches"] if m["release_id"] == 201)
        assert m201["item_price"] == 425.0
        assert m201["shipping_cost"] == 5.0
        assert m201["order_number"] == "ORD-850-FIXED"
        assert m201["currency"] == "CNY"
        assert m201["order_total"] == 860.0  # untouched omitted field preserved

        # Edit 202
        patched_202 = client.patch(
            "/api/purchases/triage/queue/matches/202",
            json={"item_price": 425.0, "shipping_cost": 5.0},
        )
        assert patched_202.status_code == 200

        # Invalid date / missing match / CSRF
        assert (
            client.patch(
                "/api/purchases/triage/queue/matches/201",
                json={"purchase_date": "not-a-date"},
            ).status_code
            == 400
        )
        assert (
            client.patch(
                "/api/purchases/triage/queue/matches/999999",
                json={"item_price": 10.0},
            ).status_code
            == 404
        )
        assert (
            client.patch(
                "/api/purchases/triage/queue/matches/201",
                json={"item_price": 10.0},
                headers={"Origin": "https://evil.example"},
            ).status_code
            == 403
        )

        # Apply both matches and confirm corrected values persist into release_receipts
        applied = client.post(
            "/api/purchases/triage/queue/apply",
            json={
                "items": [
                    {"release_id": 201, "purchase_date": "2026-01-14"},
                    {"release_id": 202, "purchase_date": "2026-01-14"},
                ]
            },
        )
        assert applied.status_code == 200
        assert applied.json()["matches"] == []

        col_items = {
            item["release_id"]: item for item in client.get("/api/collection").json()["items"]
        }
        assert col_items[201]["receipt_count"] == 1
        assert col_items[202]["receipt_count"] == 1

        detail_201 = client.get("/api/collection/201").json()
        assert len(detail_201["receipts"]) == 1
        rc = detail_201["receipts"][0]
        assert rc["item_price"] == 425.0
        assert rc["shipping_cost"] == 5.0
        assert rc["order_number"] == "ORD-850-FIXED"

        # Post-apply PATCH on archived receipt
        rc_patch = client.patch(
            f"/api/collection/201/receipts/{rid}",
            json={"item_price": 430.0, "order_number": "ORD-850-POST", "tax_amount": 0.0},
        )
        assert rc_patch.status_code == 200
        rc_body = rc_patch.json()
        assert rc_body["item_price"] == 430.0
        assert rc_body["order_number"] == "ORD-850-POST"
        assert rc_body["tax_amount"] == 0.0
        assert rc_body["file_url"] == f"/api/receipts/{rid}/file"

        # Post-apply 404 & CSRF
        assert (
            client.patch(
                "/api/collection/201/receipts/999999",
                json={"item_price": 10.0},
            ).status_code
            == 404
        )
        assert (
            client.patch(
                f"/api/collection/201/receipts/{rid}",
                json={"item_price": 10.0},
                headers={"Origin": "https://evil.example"},
            ).status_code
            == 403
        )

    # read_only=True -> 403 across all new mutation routes
    with _build_client(tmp_path / "manual_ro", llm_client=llm, read_only=True) as ro:
        assert (
            ro.post(
                "/api/purchases/triage/queue/matches",
                json={"release_id": 201, "receipt_id": 1},
            ).status_code
            == 403
        )
        assert (
            ro.patch(
                "/api/purchases/triage/queue/matches/201",
                json={"item_price": 10.0},
            ).status_code
            == 403
        )
        assert (
            ro.patch(
                "/api/collection/201/receipts/1",
                json={"item_price": 10.0},
            ).status_code
            == 403
        )


def test_get_archived_receipt_file_unicode_filename(tmp_path: Path) -> None:
    data_dir = tmp_path / "uni_receipt"
    with _build_client(data_dir, llm_client=LLMClient(None)) as client:
        store: VinylStore = client.app.state.store
        receipts_dir: Path = client.app.state.triage_queue.receipts_dir
        receipts_dir.mkdir(parents=True, exist_ok=True)
        local_name = "deadbeef01234567.pdf"
        pdf_bytes = b"%PDF-1.4\n%unicode test\n"
        (receipts_dir / local_name).write_bytes(pdf_bytes)

        receipt = store.get_or_create_purchase_receipt(
            sha256="deadbeef01234567" * 4,
            filename="收据_订单2026.pdf",
            content_type="application/pdf",
            file_ext="pdf",
            local_filename=local_name,
            byte_size=len(pdf_bytes),
        )

        res = client.get(f"/api/receipts/{int(receipt['id'])}/file")
        assert res.status_code == 200
        assert res.headers["content-type"] == "application/pdf"
        assert res.headers["x-content-type-options"] == "nosniff"
        cd = res.headers["content-disposition"]
        assert "filename*=UTF-8''" in cd
        cd.encode("latin-1")
        assert res.content == pdf_bytes


def test_no_receipt_flag_excludes_from_missing_receipts_and_preserves_on_omit(
    tmp_path: Path,
) -> None:
    from app.services.purchase_triage import build_triage_candidates

    with _build_client(tmp_path / "no_rc", llm_client=LLMClient(None)) as client:
        store: VinylStore = client.app.state.store

        # Mark 201 as in-person / no receipt expected
        r1 = client.put(
            "/api/collection/201/purchase",
            json={
                "price_usd": 57.3,
                "retailer": "Offline Second Hand",
                "purchase_date": "2026-06-06",
                "currency": "USD",
                "original_amount": 57.3,
                "notes": "Cash in person",
                "no_receipt": True,
            },
        )
        assert r1.status_code == 200
        assert r1.json()["no_receipt"] is True

        col_items = {
            item["release_id"]: item for item in client.get("/api/collection").json()["items"]
        }
        assert col_items[201]["purchase"]["no_receipt"] is True
        assert col_items[202]["purchase"]["no_receipt"] is False

        cov = client.get("/api/purchases/triage/queue").json()["coverage"]
        assert cov == {
            "total_priced": 2,
            "with_receipt": 0,
            "no_receipt": 1,
            "missing_receipt": 1,
            "missing_date": 0,
            "unpriced_missing_receipt": 0,
        }

        cands = build_triage_candidates(store, scope="missing_receipts")
        assert [c["release_id"] for c in cands] == [202]

        # Updating purchase omitting no_receipt must preserve True
        r2 = client.put(
            "/api/collection/201/purchase",
            json={
                "price_usd": 57.3,
                "retailer": "Offline Second Hand",
                "purchase_date": "2026-06-07",
                "currency": "USD",
                "original_amount": 57.3,
                "notes": "Date tweaked",
            },
        )
        assert r2.status_code == 200
        assert r2.json()["no_receipt"] is True

        # Explicitly clearing no_receipt returns it to missing_receipts scope
        r3 = client.put(
            "/api/collection/201/purchase",
            json={
                "price_usd": 57.3,
                "retailer": "Offline Second Hand",
                "purchase_date": "2026-06-07",
                "currency": "USD",
                "original_amount": 57.3,
                "notes": "Found receipt",
                "no_receipt": False,
            },
        )
        assert r3.status_code == 200
        assert r3.json()["no_receipt"] is False
        cov_after = client.get("/api/purchases/triage/queue").json()["coverage"]
        assert cov_after["no_receipt"] == 0
        assert cov_after["missing_receipt"] == 2
        assert {
            c["release_id"] for c in build_triage_candidates(store, scope="missing_receipts")
        } == {
            201,
            202,
        }


def test_unpriced_releases_candidate_scan_manual_link_and_apply(tmp_path: Path) -> None:
    from app.services.purchase_triage import build_triage_candidates

    captured_prompts: list[str] = []

    def unpriced_handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8"))
        captured_prompts.append(body["messages"][1]["content"][0]["text"])
        reply = {
            "matches": [
                {
                    "release_id": 401,
                    "purchase_date": "2026-10-12",
                    "confidence": "high",
                    "evidence": "Order #CN958 total 958 CNY",
                    "source_file_index": 1,
                    "order_number": "CN958",
                    "retailer_detected": "Xianyu",
                    "currency": "CNY",
                    "item_price": 958.0,
                    "shipping_cost": 0.0,
                    "tax_amount": 0.0,
                    "order_total": 958.0,
                }
            ],
            "unmatched": [],
        }
        return httpx.Response(
            200,
            json={
                "model": "google/gemini-2.5-flash-lite",
                "choices": [{"message": {"content": json.dumps(reply)}, "finish_reason": "stop"}],
                "usage": {
                    "prompt_tokens": 300,
                    "completion_tokens": 60,
                    "total_tokens": 360,
                    "cost": 0.00005,
                },
            },
        )

    llm = LLMClient("sk-test", transport=httpx.MockTransport(unpriced_handler))
    with _build_client(tmp_path / "unpriced", llm_client=llm) as client:
        store: VinylStore = client.app.state.store
        store.upsert_releases_bulk(
            [
                {
                    "instance_id": 40,
                    "release_id": 401,
                    "folder_id": 1,
                    "date_added": "2026-11-01T00:00:00Z",
                    "rating": 0,
                    "title": "Translation OST",
                    "artists": ["JP Composer"],
                    "year": 2026,
                    "genres": ["Stage & Screen"],
                    "styles": ["Soundtrack"],
                    "labels": [],
                    "formats": [],
                    "cover_image": None,
                    "thumb": None,
                    "master_id": None,
                    "tracklist": [],
                    "identifiers": [],
                    "community": {},
                    "videos": [],
                    "notes": [],
                    "media_condition": None,
                    "sleeve_condition": None,
                    "notes_text": None,
                    "lowest_price": 80.0,
                    "num_for_sale": 1,
                    "price_updated_at": None,
                    "details_fetched_at": None,
                    "synced_at": None,
                },
                {
                    "instance_id": 41,
                    "release_id": 402,
                    "folder_id": 1,
                    "date_added": "2026-11-02T00:00:00Z",
                    "rating": 0,
                    "title": "Second Unpriced LP",
                    "artists": ["Artist Two"],
                    "year": 2026,
                    "genres": ["Pop"],
                    "styles": [],
                    "labels": [],
                    "formats": [],
                    "cover_image": None,
                    "thumb": None,
                    "master_id": None,
                    "tracklist": [],
                    "identifiers": [],
                    "community": {},
                    "videos": [],
                    "notes": [],
                    "media_condition": None,
                    "sleeve_condition": None,
                    "notes_text": None,
                    "lowest_price": None,
                    "num_for_sale": 0,
                    "price_updated_at": None,
                    "details_fetched_at": None,
                    "synced_at": None,
                },
                {
                    "instance_id": 42,
                    "release_id": 403,
                    "folder_id": 1,
                    "date_added": "2026-11-03T00:00:00Z",
                    "rating": 0,
                    "title": "No Price Receipt LP",
                    "artists": ["Artist Three"],
                    "year": 2026,
                    "genres": ["Pop"],
                    "styles": [],
                    "labels": [],
                    "formats": [],
                    "cover_image": None,
                    "thumb": None,
                    "master_id": None,
                    "tracklist": [],
                    "identifiers": [],
                    "community": {},
                    "videos": [],
                    "notes": [],
                    "media_condition": None,
                    "sleeve_condition": None,
                    "notes_text": None,
                    "lowest_price": None,
                    "num_for_sale": 0,
                    "price_updated_at": None,
                    "details_fetched_at": None,
                    "synced_at": None,
                },
            ]
        )

        # Scope rules: missing_dates stays priced-only; missing_receipts includes unpriced first
        md_cands = build_triage_candidates(store, scope="missing_dates")
        assert [c["release_id"] for c in md_cands] == [201]

        mr_cands = build_triage_candidates(store, scope="missing_receipts")
        assert [c["release_id"] for c in mr_cands] == [403, 402, 401, 201, 202]
        cand_401 = next(c for c in mr_cands if c["release_id"] == 401)
        assert cand_401["unpriced"] is True
        assert cand_401["price_usd"] is None
        assert cand_401["retailer"] == ""

        # Coverage exposes unpriced_missing_receipt without altering priced counts
        cov = client.get("/api/purchases/triage/queue").json()["coverage"]
        assert cov == {
            "total_priced": 2,
            "with_receipt": 0,
            "no_receipt": 0,
            "missing_receipt": 2,
            "missing_date": 1,
            "unpriced_missing_receipt": 3,
        }

        # Scan matches unpriced 401 from a CNY receipt -> has_purchase=False & FX suggested price
        enq = client.post(
            "/api/purchases/triage/queue",
            json={
                "scope": "missing_receipts",
                "images": [{"filename": "xianyu.png", "image_data_url": _make_png_data_url()}],
            },
        )
        assert enq.status_code == 202
        state = _wait_for_queue_idle(client)
        assert "Candidate releases needing purchase/receipt matching (JSON):" in captured_prompts[0]
        assert '"unpriced": true' in captured_prompts[0]

        m401 = next(m for m in state["matches"] if m["release_id"] == 401)
        assert m401["has_purchase"] is False
        assert m401["suggested_price_usd"] == round(958.0 * 0.1436, 2)
        receipt_id = int(m401["receipt_id"])

        # Apply 401 using FX fallback from matched receipt (no explicit price_usd)
        applied_fx = client.post(
            "/api/purchases/triage/queue/apply",
            json={"items": [{"release_id": 401, "purchase_date": "2026-10-12"}]},
        )
        assert applied_fx.status_code == 200
        assert applied_fx.json()["matches"] == []
        detail_401 = client.get("/api/collection/401").json()
        assert detail_401["purchase"]["price_usd"] == round(958.0 * 0.1436, 2)
        assert detail_401["purchase"]["retailer"] == "Xianyu"
        assert detail_401["purchase"]["currency"] == "CNY"
        assert detail_401["purchase"]["original_amount"] == 958.0
        assert detail_401["purchase"]["notes"] == "Order #CN958 (¥958.00)"
        assert len(detail_401["receipts"]) == 1

        # Manual link on unpriced 402 succeeds (201) and explicit override works on apply
        manual_402 = client.post(
            "/api/purchases/triage/queue/matches",
            json={
                "release_id": 402,
                "receipt_id": receipt_id,
                "purchase_date": "2026-10-13",
                "order_number": "MAN-402",
                "retailer_detected": "PlayAsia",
                "currency": "JPY",
                "item_price": 6000.0,
                "order_total": 6000.0,
            },
        )
        assert manual_402.status_code == 201
        m402 = next(m for m in manual_402.json()["matches"] if m["release_id"] == 402)
        assert m402["has_purchase"] is False
        assert m402["suggested_price_usd"] == round(6000.0 * 0.0068, 2)

        applied_402 = client.post(
            "/api/purchases/triage/queue/apply",
            json={
                "items": [
                    {
                        "release_id": 402,
                        "purchase_date": "2026-10-13",
                        "price_usd": 45.5,
                        "retailer": "Custom Shop",
                    }
                ]
            },
        )
        assert applied_402.status_code == 200
        assert applied_402.json()["matches"] == []
        detail_402 = client.get("/api/collection/402").json()
        assert detail_402["purchase"]["price_usd"] == 45.5
        assert detail_402["purchase"]["retailer"] == "Custom Shop"
        assert detail_402["purchase"]["currency"] == "JPY"
        assert detail_402["purchase"]["original_amount"] == 6000.0
        assert detail_402["purchase"]["notes"] == "Order #MAN-402 (¥6000.00)"
        assert len(detail_402["receipts"]) == 1

        # Unpriced 403 linked with no extractable amount -> applying without price_usd returns 400
        manual_403 = client.post(
            "/api/purchases/triage/queue/matches",
            json={
                "release_id": 403,
                "receipt_id": receipt_id,
                "purchase_date": "2026-10-14",
                "evidence": "No amount shown",
            },
        )
        assert manual_403.status_code == 201
        m403 = next(m for m in manual_403.json()["matches"] if m["release_id"] == 403)
        assert m403["has_purchase"] is False
        assert m403["suggested_price_usd"] is None

        bad_apply = client.post(
            "/api/purchases/triage/queue/apply",
            json={"items": [{"release_id": 403, "purchase_date": "2026-10-14"}]},
        )
        assert bad_apply.status_code == 400
        assert "Price (USD) is required" in bad_apply.json()["detail"]

        # Coverage updated accurately after creating 2 purchases
        cov_after = client.get("/api/purchases/triage/queue").json()["coverage"]
        assert cov_after == {
            "total_priced": 4,
            "with_receipt": 2,
            "no_receipt": 0,
            "missing_receipt": 2,
            "missing_date": 1,
            "unpriced_missing_receipt": 1,
        }


def test_preorder_schema_migration_from_legacy_db(tmp_path: Path) -> None:
    import sqlite3

    db_path = tmp_path / "legacy.db"
    conn = sqlite3.connect(str(db_path))
    conn.executescript(
        """
        CREATE TABLE preorders (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            title TEXT NOT NULL,
            price_usd REAL NOT NULL,
            retailer TEXT NOT NULL,
            order_date TEXT,
            status TEXT NOT NULL DEFAULT 'pending',
            notes TEXT,
            linked_release_id INTEGER,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );
        INSERT INTO preorders (title, price_usd, retailer, status, created_at, updated_at)
        VALUES ('Legacy Preorder', 45.0, 'Bandcamp', 'pending', '2026-01-01T00:00:00Z',
                '2026-01-01T00:00:00Z');
        CREATE TABLE triage_unmatched (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            dedupe_key TEXT NOT NULL UNIQUE,
            label TEXT NOT NULL,
            purchase_date TEXT,
            evidence TEXT NOT NULL DEFAULT '',
            source_item_id INTEGER,
            created_at TEXT NOT NULL
        );
        CREATE TABLE triage_preorder_drafts (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            title TEXT NOT NULL,
            retailer TEXT NOT NULL DEFAULT '',
            order_date TEXT,
            expected_ship_date TEXT,
            order_number TEXT,
            currency TEXT,
            item_price REAL,
            shipping_cost REAL,
            tax_amount REAL,
            order_total REAL,
            price_usd REAL,
            confidence TEXT NOT NULL DEFAULT 'medium',
            evidence TEXT NOT NULL DEFAULT '',
            notes TEXT,
            source_item_id INTEGER,
            receipt_id INTEGER,
            raw_details_json TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );
        INSERT INTO triage_preorder_drafts (
            title, retailer, created_at, updated_at
        ) VALUES ('Legacy Draft', 'Shop', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
        """
    )
    conn.commit()
    conn.close()

    store = VinylStore(db_path)
    # Second init is idempotent
    store.init_db()
    with store.connect() as c:
        po_cols = {str(r["name"]) for r in c.execute("PRAGMA table_info(preorders)").fetchall()}
        tpd_cols = {
            str(r["name"])
            for r in c.execute("PRAGMA table_info(triage_preorder_drafts)").fetchall()
        }
        tu_cols = {
            str(r["name"]) for r in c.execute("PRAGMA table_info(triage_unmatched)").fetchall()
        }
        tables = {
            str(r["name"])
            for r in c.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()
        }
    assert {
        "receipt_id",
        "order_number",
        "expected_ship_date",
        "currency",
        "item_price",
        "shipping_cost",
        "tax_amount",
        "order_total",
        "order_type",
    }.issubset(po_cols)
    assert "order_type" in tpd_cols
    assert store.list_preorders()[0]["order_type"] == "preorder"
    assert store.list_triage_preorder_drafts()[0]["order_type"] == "order"
    assert {
        "receipt_id",
        "retailer_detected",
        "order_number",
        "expected_ship_date",
        "currency",
        "item_price",
        "shipping_cost",
        "tax_amount",
        "order_total",
    }.issubset(tu_cols)
    assert "triage_preorder_drafts" in tables


def test_compute_preorder_landed_usd_single_multi_and_fx() -> None:
    from app.services.purchase_triage import compute_preorder_landed_usd

    fx = {"USD": 1.0, "JPY": 0.0068, "EUR": 1.08}

    # Single JPY item prefers order_total and builds concise note
    single = compute_preorder_landed_usd(
        [
            {
                "title": "JP Preorder",
                "currency": "JPY",
                "item_price": 5500.0,
                "shipping_cost": 1500.0,
                "tax_amount": 0.0,
                "order_total": 7000.0,
                "order_number": "JP-100",
                "source_file_index": 1,
            }
        ],
        fx,
    )
    assert single[0]["price_usd"] == round(7000.0 * 0.0068, 2)
    assert single[0]["notes"] == "Order #JP-100 (¥7000.00)"

    # Multi-item with item_prices allocates extras (order_total - sum_items) with exact cents
    multi_priced = compute_preorder_landed_usd(
        [
            {
                "title": "Disc A",
                "currency": "USD",
                "item_price": 30.0,
                "shipping_cost": 10.0,
                "tax_amount": 0.01,
                "order_total": 70.01,
                "order_number": "ORD-1",
                "source_file_index": 1,
            },
            {
                "title": "Disc B",
                "currency": "USD",
                "item_price": 30.0,
                "shipping_cost": 10.0,
                "tax_amount": 0.01,
                "order_total": 70.01,
                "order_number": "ORD-1",
                "source_file_index": 1,
            },
        ],
        fx,
    )
    assert [i["price_usd"] for i in multi_priced] == [35.01, 35.0]
    assert sum(i["price_usd"] for i in multi_priced) == pytest.approx(70.01, abs=1e-6)

    # Multi-item without item_prices splits order_total equally across N
    multi_total_only = compute_preorder_landed_usd(
        [
            {
                "title": "Set 1",
                "currency": "EUR",
                "item_price": None,
                "order_total": 100.0,
                "order_number": "EU-3",
                "source_file_index": 2,
            },
            {
                "title": "Set 2",
                "currency": "EUR",
                "item_price": None,
                "order_total": 100.0,
                "order_number": "EU-3",
                "source_file_index": 2,
            },
            {
                "title": "Set 3",
                "currency": "EUR",
                "item_price": None,
                "order_total": 100.0,
                "order_number": "EU-3",
                "source_file_index": 2,
            },
        ],
        fx,
    )
    assert [i["price_usd"] for i in multi_total_only] == [
        round(33.34 * 1.08, 2),
        round(33.33 * 1.08, 2),
        round(33.33 * 1.08, 2),
    ]

    # Unknown currency -> price_usd is None
    unknown_fx = compute_preorder_landed_usd(
        [{"title": "Rare", "currency": "SEK", "order_total": 500.0, "source_file_index": 1}],
        fx,
    )
    assert unknown_fx[0]["price_usd"] is None


def test_preorder_queue_extraction_duplicates_crud_and_apply(tmp_path: Path) -> None:
    pdf_bytes, pdf_url = _make_pdf_data_url()
    png_url = _make_png_data_url()
    captured_calls: list[dict] = []

    def preorder_handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8"))
        captured_calls.append(body)
        user_parts = body["messages"][1]["content"]
        has_pdf = any(p.get("type") == "file" for p in user_parts)
        if has_pdf:
            reply = {
                "items": [
                    {
                        "title": "NieR Replicant OST",
                        "retailer": "Square Enix",
                        "order_date": "2026-12-10",
                        "expected_ship_date": "2027-Q2",
                        "order_number": "SQ-900",
                        "currency": "JPY",
                        "item_price": 5000.0,
                        "shipping_cost": 2000.0,
                        "tax_amount": 0.0,
                        "order_total": 12000.0,
                        "confidence": "high",
                        "evidence": "注文日 2026-12-10 / 発売 2027-Q2",
                        "source_file_index": 1,
                    },
                    {
                        "title": "NieR Automata OST",
                        "retailer": "Square Enix",
                        "order_date": "2026-12-10",
                        "expected_ship_date": "2027-Q2",
                        "order_number": "SQ-900",
                        "currency": "JPY",
                        "item_price": 5000.0,
                        "shipping_cost": 2000.0,
                        "tax_amount": 0.0,
                        "order_total": 12000.0,
                        "confidence": "high",
                        "evidence": "Item 2 on order SQ-900",
                        "source_file_index": 1,
                    },
                    {
                        "title": "Ghost Item",
                        "retailer": "Fake",
                        "order_date": None,
                        "expected_ship_date": None,
                        "order_number": None,
                        "currency": None,
                        "item_price": None,
                        "shipping_cost": None,
                        "tax_amount": None,
                        "order_total": None,
                        "confidence": "low",
                        "evidence": "Invalid index",
                        "source_file_index": 0,
                    },
                ]
            }
        else:
            reply = {
                "items": [
                    {
                        "title": "Old Arrived Soundtrack Vinyl",
                        "retailer": "Mondo",
                        "order_date": "2026-12-01",
                        "expected_ship_date": "2027-03",
                        "order_number": "MND-55",
                        "currency": "USD",
                        "item_price": 45.0,
                        "shipping_cost": 8.0,
                        "tax_amount": 4.0,
                        "order_total": 57.0,
                        "confidence": "medium",
                        "evidence": "Order #MND-55",
                        "source_file_index": 1,
                    },
                    {
                        "title": "Dup Active Variant",
                        "retailer": "Bandcamp",
                        "order_date": "2026-12-02",
                        "expected_ship_date": "2027-05-15",
                        "order_number": "PO-DUP-1",
                        "currency": "USD",
                        "item_price": 40.0,
                        "shipping_cost": 5.0,
                        "tax_amount": 0.0,
                        "order_total": 45.0,
                        "confidence": "high",
                        "evidence": "Matches active PO-DUP-1",
                        "source_file_index": 1,
                    },
                ]
            }
        return httpx.Response(
            200,
            json={
                "model": "google/gemini-2.5-flash-lite",
                "choices": [{"message": {"content": json.dumps(reply)}, "finish_reason": "stop"}],
                "usage": {
                    "prompt_tokens": 300,
                    "completion_tokens": 80,
                    "total_tokens": 380,
                    "cost": 0.00005,
                },
            },
        )

    llm = LLMClient("sk-test", transport=httpx.MockTransport(preorder_handler))
    with _build_client(tmp_path / "po_q", llm_client=llm) as client:
        store: VinylStore = client.app.state.store
        active_dup = store.create_preorder(
            title="Existing Active Order",
            price_usd=45.0,
            retailer="Bandcamp",
            order_date="2026-11-01",
            order_number="PO-DUP-1",
            status="pending",
        )
        store.create_preorder(
            title="Old Arrived Soundtrack Vinyl",
            price_usd=40.0,
            retailer="Mondo",
            order_date="2026-01-01",
            status="arrived",
        )

        enq = client.post(
            "/api/purchases/triage/queue",
            json={
                "scope": "new_preorders",
                "images": [
                    {"filename": "mondo.png", "image_data_url": png_url},
                    {"filename": "sqex.pdf", "image_data_url": pdf_url},
                ],
            },
        )
        assert enq.status_code == 202
        state = _wait_for_queue_idle(client)
        assert len(captured_calls) == 2
        pdf_call = next(c for c in captured_calls if c.get("plugins"))
        assert pdf_call["plugins"] == [{"id": "file-parser", "pdf": {"engine": "native"}}]
        assert pdf_call["response_format"]["json_schema"]["name"] == "preorder_receipt_extraction"

        drafts = state["preorder_drafts"]
        assert len(drafts) == 4  # Ghost Item dropped
        by_title = {d["title"]: d for d in drafts}

        # Active order_number duplicate flagged; arrived preorder NOT flagged
        assert by_title["Dup Active Variant"]["duplicate_preorder_id"] == active_dup["id"]
        assert by_title["Dup Active Variant"]["duplicate_preorder_title"] == "Existing Active Order"
        assert by_title["Old Arrived Soundtrack Vinyl"]["duplicate_preorder_id"] is None
        assert by_title["NieR Replicant OST"]["duplicate_preorder_id"] is None
        assert by_title["NieR Automata OST"]["duplicate_preorder_id"] is None

        # Multi-item JPY shipping allocation (5000 + 1000 = 6000 JPY each * 0.0068 = 40.80 USD)
        assert by_title["NieR Replicant OST"]["order_type"] == "order"
        assert by_title["NieR Automata OST"]["order_type"] == "order"
        assert by_title["NieR Replicant OST"]["price_usd"] == pytest.approx(40.8, abs=1e-6)
        assert by_title["NieR Automata OST"]["price_usd"] == pytest.approx(40.8, abs=1e-6)
        assert by_title["NieR Replicant OST"]["order_date"] == "2026-12-10"
        assert by_title["NieR Replicant OST"]["expected_ship_date"] == "2027-Q2"
        assert by_title["NieR Replicant OST"]["notes"] == "Order #SQ-900 (¥6000.00)"

        # PATCH draft + order_type toggle + validation + CSRF
        rep_id = by_title["NieR Replicant OST"]["id"]
        aut_id = by_title["NieR Automata OST"]["id"]
        patched = client.patch(
            f"/api/purchases/triage/queue/preorders/{rep_id}",
            json={
                "expected_ship_date": "2027-Q3",
                "order_date": "2026-12-11",
                "price_usd": 42.5,
                "order_type": "preorder",
            },
        )
        assert patched.status_code == 200
        updated_rep = next(d for d in patched.json()["preorder_drafts"] if d["id"] == rep_id)
        assert updated_rep["expected_ship_date"] == "2027-Q3"
        assert updated_rep["order_date"] == "2026-12-11"
        assert updated_rep["price_usd"] == 42.5
        assert updated_rep["order_type"] == "preorder"
        assert (
            client.patch(
                f"/api/purchases/triage/queue/preorders/{rep_id}",
                json={"order_type": "layaway"},
            ).status_code
            == 422
        )
        assert (
            client.patch(
                f"/api/purchases/triage/queue/preorders/{rep_id}",
                json={"order_date": "bad-date"},
            ).status_code
            == 400
        )
        assert (
            client.patch(
                "/api/purchases/triage/queue/preorders/99999",
                json={"price_usd": 10.0},
            ).status_code
            == 404
        )
        assert (
            client.patch(
                f"/api/purchases/triage/queue/preorders/{rep_id}",
                json={"price_usd": 10.0},
                headers={"Origin": "https://evil.example"},
            ).status_code
            == 403
        )

        # Apply Replicant (stored preorder) + Automata (apply-time override to preorder)
        applied = client.post(
            "/api/purchases/triage/queue/preorders/apply",
            json={
                "items": [
                    {"draft_id": rep_id, "notes": "JP proxy"},
                    {"draft_id": aut_id, "order_type": "preorder"},
                ]
            },
        )
        assert applied.status_code == 200
        assert all(d["id"] not in (rep_id, aut_id) for d in applied.json()["preorder_drafts"])
        pos = client.get("/api/preorders").json()
        created_po = next(p for p in pos if p["title"] == "NieR Replicant OST")
        created_aut = next(p for p in pos if p["title"] == "NieR Automata OST")
        assert created_po["receipt_id"] is not None
        assert created_po["receipt_filename"] == "sqex.pdf"
        assert created_po["receipt_url"] == f"/api/receipts/{created_po['receipt_id']}/file"
        assert created_po["order_type"] == "preorder"
        assert created_aut["order_type"] == "preorder"
        assert created_po["expected_ship_date"] == "2027-Q3"
        assert created_po["price_usd"] == 42.5
        assert created_po["notes"] == "JP proxy"
        assert client.get(created_po["receipt_url"]).content == pdf_bytes

        # Dismiss duplicate draft (receipt still used by Old Arrived draft so file remains)
        dup_id = by_title["Dup Active Variant"]["id"]
        assert client.delete(f"/api/purchases/triage/queue/preorders/{dup_id}").status_code == 204
        assert client.delete(f"/api/purchases/triage/queue/preorders/{dup_id}").status_code == 404

        # Clear queue removes remaining drafts; sqex.pdf survives because preorder links it!
        cleared = client.delete("/api/purchases/triage/queue")
        assert cleared.status_code == 200
        assert cleared.json()["preorder_drafts"] == []
        receipts_dir = tmp_path / "po_q" / "receipts"
        assert [p.name for p in receipts_dir.iterdir()] == [
            f"{p.stem}.pdf" for p in receipts_dir.iterdir()
        ]
        assert len(list(receipts_dir.iterdir())) == 1


def test_unmatched_enrichment_and_promote_to_preorder_draft(tmp_path: Path) -> None:
    png_url = _make_png_data_url()
    pdf_bytes, pdf_url = _make_pdf_data_url()

    def mixed_handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8"))
        has_pdf = any(p.get("type") == "file" for p in body["messages"][1]["content"])
        if has_pdf:
            reply = {
                "matches": [],
                "unmatched": [
                    {
                        "label": "Hades II 2xLP Preorder",
                        "purchase_date": "2026-12-15",
                        "evidence": "Order #SG-777",
                        "source_file_index": 1,
                        "retailer_detected": "iam8bit",
                        "order_number": "SG-777",
                        "expected_ship_date": "2027-Q1",
                        "currency": "JPY",
                        "item_price": 8000.0,
                        "shipping_cost": 1500.0,
                        "tax_amount": 0.0,
                        "order_total": 9500.0,
                    }
                ],
            }
        else:
            reply = {"matches": [], "unmatched": []}
        return httpx.Response(
            200,
            json={
                "model": "google/gemini-2.5-flash-lite",
                "choices": [{"message": {"content": json.dumps(reply)}, "finish_reason": "stop"}],
                "usage": {"prompt_tokens": 100, "completion_tokens": 40, "total_tokens": 140},
            },
        )

    llm = LLMClient("sk-test", transport=httpx.MockTransport(mixed_handler))
    with _build_client(tmp_path / "unmatched_po", llm_client=llm) as client:
        enq = client.post(
            "/api/purchases/triage/queue",
            json={
                "scope": "missing_receipts",
                "images": [
                    {"filename": "blank.png", "image_data_url": png_url},
                    {"filename": "hades.pdf", "image_data_url": pdf_url},
                ],
            },
        )
        assert enq.status_code == 202
        state = _wait_for_queue_idle(client)
        assert len(state["unmatched"]) == 1
        um = state["unmatched"][0]
        assert um["id"] is not None
        assert um["receipt_filename"] == "hades.pdf"
        assert um["retailer_detected"] == "iam8bit"
        assert um["order_number"] == "SG-777"
        assert um["expected_ship_date"] == "2027-Q1"
        assert um["suggested_price_usd"] == pytest.approx(9500.0 * 0.0068, abs=1e-6)

        assert (
            client.post("/api/purchases/triage/queue/unmatched/99999/preorder").status_code == 404
        )
        assert (
            client.post(
                f"/api/purchases/triage/queue/unmatched/{um['id']}/preorder",
                headers={"Origin": "https://evil.example"},
            ).status_code
            == 403
        )

        promoted = client.post(f"/api/purchases/triage/queue/unmatched/{um['id']}/preorder")
        assert promoted.status_code == 200
        body = promoted.json()
        assert body["unmatched"] == []
        assert len(body["preorder_drafts"]) == 1
        draft = body["preorder_drafts"][0]
        assert draft["title"] == "Hades II 2xLP Preorder"
        assert draft["retailer"] == "iam8bit"
        assert draft["order_date"] == "2026-12-15"
        assert draft["expected_ship_date"] == "2027-Q1"
        assert draft["order_type"] == "order"
        assert draft["order_number"] == "SG-777"
        assert draft["receipt_id"] == um["receipt_id"]
        assert draft["price_usd"] == pytest.approx(9500.0 * 0.0068, abs=1e-6)
        assert client.get(draft["receipt_url"]).content == pdf_bytes


def test_preorder_arrive_carryover_and_orphan_cleanup(tmp_path: Path) -> None:
    data_dir = tmp_path / "arrive_po"
    with _build_client(data_dir, llm_client=LLMClient(None)) as client:
        store: VinylStore = client.app.state.store
        receipts_dir: Path = client.app.state.triage_queue.receipts_dir
        receipts_dir.mkdir(parents=True, exist_ok=True)
        pdf_bytes = b"%PDF-1.4\n%carryover\n"

        def _make_receipt(tag: str) -> int:
            name = f"{tag}.pdf"
            (receipts_dir / name).write_bytes(pdf_bytes)
            rec = store.get_or_create_purchase_receipt(
                sha256=(tag * 16)[:64].ljust(64, "0"),
                filename=name,
                content_type="application/pdf",
                file_ext="pdf",
                local_filename=name,
                byte_size=len(pdf_bytes),
            )
            return int(rec["id"])

        # Case A: remove_preorder=False keeps preorder marked arrived, preserves JPY original_amount
        rc_a = _make_receipt("rc_a")
        po_a = client.post(
            "/api/preorders",
            json={
                "title": "JP Carryover Keep",
                "price_usd": 47.6,
                "retailer": "CDJapan",
                "order_date": "2026-11-10",
                "expected_ship_date": "2027-Q2",
                "order_number": "JP-7000",
                "currency": "jpy",
                "item_price": 6000.0,
                "shipping_cost": 1000.0,
                "tax_amount": 0.0,
                "order_total": 7000.0,
                "receipt_id": rc_a,
            },
        )
        assert po_a.status_code == 201
        po_a_body = po_a.json()
        assert po_a_body["order_type"] == "order"
        assert po_a_body["currency"] == "JPY"
        assert po_a_body["receipt_url"] == f"/api/receipts/{rc_a}/file"

        arr_a = client.post(
            f"/api/preorders/{po_a_body['id']}/arrive",
            json={"release_id": 201, "remove_preorder": False},
        )
        assert arr_a.status_code == 200
        assert arr_a.json()["currency"] == "JPY"
        assert arr_a.json()["original_amount"] == 7000.0
        detail_201 = client.get("/api/collection/201").json()
        carried_a = next(r for r in detail_201["receipts"] if r["receipt_id"] == rc_a)
        assert carried_a["evidence"] == "Carried over from order"
        assert carried_a["confidence"] == "high"
        assert carried_a["order_number"] == "JP-7000"
        assert carried_a["item_price"] == 6000.0
        assert carried_a["shipping_cost"] == 1000.0
        assert carried_a["order_total"] == 7000.0
        assert carried_a["purchase_date"] == "2026-11-10"
        po_a_after = next(
            p for p in client.get("/api/preorders").json() if p["id"] == po_a_body["id"]
        )
        assert po_a_after["status"] == "arrived"
        assert po_a_after["linked_release_id"] == 201

        # Case B: remove_preorder=True with order_type='preorder' carries receipt over
        rc_b = _make_receipt("rc_b")
        po_b = client.post(
            "/api/preorders",
            json={
                "title": "USD Carryover Remove",
                "price_usd": 52.0,
                "retailer": "Bandcamp",
                "order_date": "2026-11-15",
                "order_number": "BC-52",
                "currency": "USD",
                "item_price": 45.0,
                "shipping_cost": 7.0,
                "order_total": 52.0,
                "receipt_id": rc_b,
                "order_type": "preorder",
            },
        ).json()
        assert po_b["order_type"] == "preorder"
        arr_b = client.post(
            f"/api/preorders/{po_b['id']}/arrive",
            json={"release_id": 202, "purchase_date": "2026-11-16", "remove_preorder": True},
        )
        assert arr_b.status_code == 200
        assert all(p["id"] != po_b["id"] for p in client.get("/api/preorders").json())
        assert (receipts_dir / "rc_b.pdf").is_file()
        assert client.get(f"/api/receipts/{rc_b}/file").content == pdf_bytes
        detail_202 = client.get("/api/collection/202").json()
        carried_b = next(r for r in detail_202["receipts"] if r["receipt_id"] == rc_b)
        assert carried_b["purchase_date"] == "2026-11-16"
        assert carried_b["evidence"] == "Carried over from preorder"

        # Case C: Deleting unlinked preorder deletes orphan file on disk;
        # deleting release_receipt while preorder still references rc_a keeps rc_a.pdf
        assert client.delete(f"/api/collection/201/receipts/{rc_a}").status_code == 204
        assert (receipts_dir / "rc_a.pdf").is_file()
        assert client.delete(f"/api/preorders/{po_a_body['id']}").status_code == 204
        assert not (receipts_dir / "rc_a.pdf").exists()

        # Unknown receipt_id on create -> 404; invalid currency -> 400
        assert (
            client.post(
                "/api/preorders",
                json={
                    "title": "Bad Receipt",
                    "price_usd": 10.0,
                    "retailer": "Shop",
                    "receipt_id": 99999,
                },
            ).status_code
            == 404
        )
        assert (
            client.post(
                "/api/preorders",
                json={
                    "title": "Bad Cur",
                    "price_usd": 10.0,
                    "retailer": "Shop",
                    "currency": "EURO",
                },
            ).status_code
            == 400
        )


def test_zero_candidate_metadata_extraction_and_detected_summary(tmp_path: Path) -> None:
    png_url = _make_png_data_url()
    pdf_bytes, pdf_url = _make_pdf_data_url()
    captured_schemas: list[str] = []

    def meta_handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8"))
        schema_name = body["response_format"]["json_schema"]["name"]
        captured_schemas.append(schema_name)
        assert schema_name == "receipt_metadata_extraction"
        has_pdf = any(p.get("type") == "file" for p in body["messages"][1]["content"])
        if has_pdf:
            reply = {
                "receipts": [
                    {
                        "source_file_index": 1,
                        "purchase_date": "2026/05/12",
                        "retailer_detected": "PayPal *DiscStore",
                        "order_number": "PP-8842",
                        "currency": "usd",
                        "item_price": None,
                        "shipping_cost": None,
                        "tax_amount": None,
                        "order_total": 48.5,
                        "evidence": "Payment to DiscStore $48.50",
                    }
                ]
            }
            usage = {
                "prompt_tokens": 220,
                "completion_tokens": 45,
                "total_tokens": 265,
                "cost": 0.00003,
            }
        else:
            reply = {
                "receipts": [
                    {
                        "source_file_index": 1,
                        "purchase_date": "2026-08-03",
                        "retailer_detected": "Google Pay *TowerJP",
                        "order_number": "GP-1234",
                        "currency": "JPY",
                        "item_price": 5500.0,
                        "shipping_cost": 1200.0,
                        "tax_amount": 0.0,
                        "order_total": 6700.0,
                        "evidence": "TowerJP ¥6700",
                    }
                ]
            }
            usage = {
                "prompt_tokens": 180,
                "completion_tokens": 35,
                "total_tokens": 215,
                "cost": 0.00002,
            }
        return httpx.Response(
            200,
            json={
                "model": "google/gemini-2.5-flash-lite",
                "choices": [{"message": {"content": json.dumps(reply)}, "finish_reason": "stop"}],
                "usage": usage,
            },
        )

    llm = LLMClient("sk-test", transport=httpx.MockTransport(meta_handler))
    with _build_client(tmp_path / "zero_cand", llm_client=llm) as client:
        store: VinylStore = client.app.state.store
        # Give release 201 a purchase date so missing_dates scope has 0 candidates
        store.upsert_purchase(
            201,
            price_usd=57.3,
            retailer="Xianyu",
            purchase_date="2026-06-06",
            currency="CNY",
            original_amount=399.0,
        )

        enq = client.post(
            "/api/purchases/triage/queue",
            json={
                "scope": "missing_dates",
                "images": [
                    {"filename": "gpay.png", "image_data_url": png_url},
                    {"filename": "paypal.pdf", "image_data_url": pdf_url},
                ],
            },
        )
        assert enq.status_code == 202
        state = _wait_for_queue_idle(client)
        assert captured_schemas == ["receipt_metadata_extraction", "receipt_metadata_extraction"]
        assert state["usage"]["total_tokens"] == 480
        assert state["usage"]["cost_usd"] == pytest.approx(0.00005, abs=1e-8)

        by_name = {it["filename"]: it for it in state["items"]}
        assert by_name["gpay.png"]["status"] == "done"
        assert by_name["gpay.png"]["detected_summary"] == {
            "purchase_date": "2026-08-03",
            "order_number": "GP-1234",
            "retailer_detected": "Google Pay *TowerJP",
            "currency": "JPY",
            "item_price": 5500.0,
            "shipping_cost": 1200.0,
            "tax_amount": 0.0,
            "order_total": 6700.0,
            "evidence": "TowerJP ¥6700",
        }
        assert by_name["paypal.pdf"]["detected_summary"] == {
            "purchase_date": "2026-05-12",
            "order_number": "PP-8842",
            "retailer_detected": "PayPal *DiscStore",
            "currency": "USD",
            "item_price": None,
            "shipping_cost": None,
            "tax_amount": None,
            "order_total": 48.5,
            "evidence": "Payment to DiscStore $48.50",
        }
        # Manual link using detected_summary pre-fills triage match cleanly
        rc_id = by_name["paypal.pdf"]["receipt_id"]
        summary = by_name["paypal.pdf"]["detected_summary"]
        linked = client.post(
            "/api/purchases/triage/queue/matches",
            json={
                "release_id": 202,
                "receipt_id": rc_id,
                **summary,
            },
        )
        assert linked.status_code == 201
        match = next(m for m in linked.json()["matches"] if m["release_id"] == 202)
        assert match["retailer_detected"] == "PayPal *DiscStore"
        assert match["order_number"] == "PP-8842"
        assert match["order_total"] == 48.5
        assert match["suggested_price_usd"] == 48.5
        assert match["existing_price_usd"] == 30.0
        assert match["existing_retailer"] == "Amazon"
        assert client.get(f"/api/receipts/{rc_id}/file").content == pdf_bytes


def test_apply_matches_updates_existing_purchase_fields_only_when_sent(tmp_path: Path) -> None:
    with _build_client(tmp_path / "apply_update", llm_client=LLMClient(None)) as client:
        store: VinylStore = client.app.state.store
        rc = store.get_or_create_purchase_receipt(
            sha256="a" * 64,
            filename="bandcamp.pdf",
            content_type="application/pdf",
            file_ext="pdf",
            local_filename="aaa.pdf",
            byte_size=12,
        )
        store.upsert_purchase(
            201,
            price_usd=40.0,
            retailer="Offline Second Hand",
            purchase_date="2026-06-01",
            currency="USD",
            original_amount=40.0,
            notes="Original note",
        )
        store.create_manual_triage_match(
            201,
            int(rc["id"]),
            purchase_date="2026-06-05",
            retailer_detected="Bandcamp",
            currency="USD",
            order_total=46.5,
        )

        # Verify list_triage_matches exposes existing_* and suggested_price_usd for priced match
        listed = client.get("/api/purchases/triage/queue").json()["matches"]
        m201 = next(m for m in listed if m["release_id"] == 201)
        assert m201["has_purchase"] is True
        assert m201["existing_price_usd"] == 40.0
        assert m201["existing_retailer"] == "Offline Second Hand"
        assert m201["suggested_price_usd"] == 46.5

        # 1. Apply date only -> preserves existing price, retailer, and notes
        res_date_only = client.post(
            "/api/purchases/triage/queue/apply",
            json={"items": [{"release_id": 201, "purchase_date": "2026-06-04"}]},
        )
        assert res_date_only.status_code == 200
        p_after_1 = store.get_purchase(201)
        assert p_after_1["purchase_date"] == "2026-06-04"
        assert p_after_1["price_usd"] == 40.0
        assert p_after_1["retailer"] == "Offline Second Hand"
        assert p_after_1["notes"] == "Original note"

        # 2. Apply explicit price_usd & retailer -> updates both while preserving notes
        res_full = client.post(
            "/api/purchases/triage/queue/apply",
            json={
                "items": [
                    {
                        "release_id": 201,
                        "purchase_date": "2026-06-05",
                        "price_usd": 46.5,
                        "retailer": "Bandcamp",
                    }
                ]
            },
        )
        assert res_full.status_code == 200
        p_after_2 = store.get_purchase(201)
        assert p_after_2["purchase_date"] == "2026-06-05"
        assert p_after_2["price_usd"] == 46.5
        assert p_after_2["original_amount"] == 46.5
        assert p_after_2["retailer"] == "Bandcamp"
        assert p_after_2["notes"] == "Original note"

        # 3. Non-USD currency keeps original_amount when USD override changes
        store.upsert_purchase(
            202,
            price_usd=50.0,
            retailer="CDJapan",
            purchase_date="2026-01-10",
            currency="JPY",
            original_amount=7000.0,
            notes="JP copy",
        )
        res_jpy = client.post(
            "/api/purchases/triage/queue/apply",
            json={
                "items": [{"release_id": 202, "purchase_date": "2026-01-10", "price_usd": 52.25}]
            },
        )
        assert res_jpy.status_code == 200
        p202 = store.get_purchase(202)
        assert p202["price_usd"] == 52.25
        assert p202["currency"] == "JPY"
        assert p202["original_amount"] == 7000.0
        assert p202["retailer"] == "CDJapan"


def test_direct_release_receipt_attach_ai_fallback_and_no_receipt_clear(tmp_path: Path) -> None:
    pdf_bytes, pdf_url = _make_pdf_data_url()
    png_url = _make_png_data_url()
    mode = {"fail": False}

    def attach_handler(request: httpx.Request) -> httpx.Response:
        if mode["fail"]:
            return httpx.Response(502, json={"error": {"message": "upstream boom"}})
        reply = {
            "receipts": [
                {
                    "source_file_index": 1,
                    "purchase_date": "2026-11-02",
                    "retailer_detected": "Laced Records",
                    "order_number": "LR-901",
                    "currency": "JPY",
                    "item_price": 6000.0,
                    "shipping_cost": 1000.0,
                    "tax_amount": 0.0,
                    "order_total": 7000.0,
                    "evidence": "Order #LR-901 ¥7000",
                }
            ]
        }
        return httpx.Response(
            200,
            json={
                "model": "google/gemini-2.5-flash-lite",
                "choices": [{"message": {"content": json.dumps(reply)}, "finish_reason": "stop"}],
                "usage": {
                    "prompt_tokens": 150,
                    "completion_tokens": 40,
                    "total_tokens": 190,
                    "cost": 0.00002,
                },
            },
        )

    llm = LLMClient("sk-test", transport=httpx.MockTransport(attach_handler))
    with _build_client(tmp_path / "direct_attach", llm_client=llm) as client:
        store: VinylStore = client.app.state.store
        store.upsert_purchase(
            201,
            price_usd=57.3,
            retailer="Xianyu",
            purchase_date=None,
            currency="CNY",
            original_amount=399.0,
            no_receipt=True,
        )

        # 404 on unknown release
        assert (
            client.post(
                "/api/collection/999999/receipts",
                json={"filename": "r.pdf", "image_data_url": pdf_url, "extract_ai": False},
            ).status_code
            == 404
        )

        # 1. extract_ai=True happy path clears no_receipt and never touches triage_queue_items
        res_ai = client.post(
            "/api/collection/201/receipts",
            json={
                "filename": "laced.pdf",
                "image_data_url": pdf_url,
                "extract_ai": True,
                "order_number": "OVERRIDE-1",
            },
        )
        assert res_ai.status_code == 201
        body_ai = res_ai.json()
        assert body_ai["ai_extracted"] is True
        assert body_ai["usage"]["total_tokens"] == 190
        assert body_ai["receipt"]["retailer_detected"] == "Laced Records"
        assert body_ai["receipt"]["order_number"] == "OVERRIDE-1"
        assert body_ai["receipt"]["purchase_date"] == "2026-11-02"
        assert body_ai["suggested_price_usd"] == pytest.approx(7000.0 * 0.0068, abs=1e-6)
        assert store.get_purchase(201)["no_receipt"] == 0
        assert store.list_triage_queue_items() == []
        assert client.get(body_ai["receipt"]["file_url"]).content == pdf_bytes

        # 2. LLMError falls back cleanly without failing upload
        mode["fail"] = True
        res_fallback = client.post(
            "/api/collection/202/receipts",
            json={"filename": "fallback.png", "image_data_url": png_url, "extract_ai": True},
        )
        assert res_fallback.status_code == 201
        body_fb = res_fallback.json()
        assert body_fb["ai_extracted"] is False
        assert body_fb["usage"] is None
        assert body_fb["receipt"]["filename"] == "fallback.png"

        # 3. extract_ai=False skips LLM completely and uses explicit values
        res_manual = client.post(
            "/api/collection/202/receipts",
            json={
                "filename": "manual.png",
                "image_data_url": png_url,
                "extract_ai": False,
                "purchase_date": "2026-04-04",
                "retailer_detected": "Bandcamp",
                "currency": "USD",
                "order_total": 33.5,
            },
        )
        assert res_manual.status_code == 201
        body_manual = res_manual.json()
        assert body_manual["ai_extracted"] is False
        assert body_manual["suggested_price_usd"] == 33.5
        assert body_manual["receipt"]["retailer_detected"] == "Bandcamp"
        assert body_manual["receipt"]["purchase_date"] == "2026-04-04"


def test_preorder_queue_items_auto_prune_after_apply_and_dismiss(tmp_path: Path) -> None:
    pdf_a_bytes = b"%PDF-1.4\n%keep-preorder\n"
    pdf_b_bytes = b"%PDF-1.4\n%drop-preorder\n"
    pdf_a_url = f"data:application/pdf;base64,{base64.b64encode(pdf_a_bytes).decode('ascii')}"
    pdf_b_url = f"data:application/pdf;base64,{base64.b64encode(pdf_b_bytes).decode('ascii')}"

    def po_handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8"))
        raw_parts = json.dumps(body["messages"][1]["content"])
        if "keep.pdf" in raw_parts:
            reply = {
                "items": [
                    {
                        "title": "Keep Vinyl PO",
                        "retailer": "Mondo",
                        "order_date": "2026-12-01",
                        "expected_ship_date": "2027-Q2",
                        "order_number": "M-1",
                        "currency": "USD",
                        "item_price": 40.0,
                        "shipping_cost": 5.0,
                        "tax_amount": 0.0,
                        "order_total": 45.0,
                        "confidence": "high",
                        "evidence": "Keep",
                        "source_file_index": 1,
                    }
                ]
            }
        else:
            reply = {
                "items": [
                    {
                        "title": "Dismiss Vinyl PO",
                        "retailer": "Bandcamp",
                        "order_date": "2026-12-02",
                        "expected_ship_date": "2027-Q3",
                        "order_number": "B-2",
                        "currency": "USD",
                        "item_price": 30.0,
                        "shipping_cost": 0.0,
                        "tax_amount": 0.0,
                        "order_total": 30.0,
                        "confidence": "medium",
                        "evidence": "Dismiss",
                        "source_file_index": 1,
                    }
                ]
            }
        return httpx.Response(
            200,
            json={
                "model": "google/gemini-2.5-flash-lite",
                "choices": [{"message": {"content": json.dumps(reply)}, "finish_reason": "stop"}],
                "usage": {"prompt_tokens": 100, "completion_tokens": 40, "total_tokens": 140},
            },
        )

    llm = LLMClient("sk-test", transport=httpx.MockTransport(po_handler))
    with _build_client(tmp_path / "prune_po", llm_client=llm) as client:
        enq = client.post(
            "/api/purchases/triage/queue",
            json={
                "scope": "new_preorders",
                "images": [
                    {"filename": "keep.pdf", "image_data_url": pdf_a_url},
                    {"filename": "drop.pdf", "image_data_url": pdf_b_url},
                ],
            },
        )
        assert enq.status_code == 202
        state = _wait_for_queue_idle(client)
        assert len(state["items"]) == 2
        by_title = {d["title"]: d for d in state["preorder_drafts"]}
        keep_draft = by_title["Keep Vinyl PO"]
        drop_draft = by_title["Dismiss Vinyl PO"]

        # Apply keep_draft -> keep.pdf queue pill auto-pruned, file survives in preorders
        applied = client.post(
            "/api/purchases/triage/queue/preorders/apply",
            json={"items": [{"draft_id": keep_draft["id"]}]},
        )
        assert applied.status_code == 200
        assert [it["filename"] for it in applied.json()["items"]] == ["drop.pdf"]
        receipts_dir = tmp_path / "prune_po" / "receipts"
        assert len(list(receipts_dir.iterdir())) == 2
        assert client.get(f"/api/receipts/{keep_draft['receipt_id']}/file").content == pdf_a_bytes

        # Dismiss drop_draft -> drop.pdf queue pill auto-pruned AND orphan file removed from disk
        assert (
            client.delete(f"/api/purchases/triage/queue/preorders/{drop_draft['id']}").status_code
            == 204
        )
        after = client.get("/api/purchases/triage/queue").json()
        assert after["items"] == []
        assert after["preorder_drafts"] == []
        assert len(list(receipts_dir.iterdir())) == 1
        assert client.get(f"/api/receipts/{keep_draft['receipt_id']}/file").content == pdf_a_bytes


def test_decode_receipt_data_url_bytes_rfc2397_pdf_and_edge_cases(tmp_path: Path) -> None:
    pdf_bytes = b"%PDF-1.4\n1 0 obj <<>> endobj\n%%EOF\n"
    pdf_b64 = base64.b64encode(pdf_bytes).decode("ascii")

    for data_url in (
        f"data:application/pdf;charset=utf-8;base64,{pdf_b64}",
        f"data:application/pdf;name=order.pdf;base64,{pdf_b64}",
        f"data:application/x-pdf;base64,{pdf_b64}",
        f"data:application/octet-stream;base64,{pdf_b64}",
        f"data:binary/octet-stream;base64,{pdf_b64}",
        f"data:;base64,{pdf_b64}",
    ):
        raw, ext, mime = decode_receipt_data_url_bytes(data_url)
        assert raw == pdf_bytes
        assert ext == "pdf"
        assert mime == "application/pdf"

    bom_pdf = b"\xef\xbb\xbf" + pdf_bytes
    bom_b64 = base64.b64encode(bom_pdf).decode("ascii")
    raw_bom, ext_bom, mime_bom = decode_receipt_data_url_bytes(
        f"data:application/pdf;base64,{bom_b64}"
    )
    assert raw_bom == pdf_bytes
    assert raw_bom.startswith(b"%PDF-")
    assert ext_bom == "pdf"
    assert mime_bom == "application/pdf"

    with pytest.raises(ValueError, match=r"Receipt file is empty \(0 bytes\)"):
        decode_receipt_data_url_bytes("data:application/pdf;base64,")

    garbage_b64 = base64.b64encode(b"<html>not a pdf or image</html>").decode("ascii")
    with pytest.raises(CoverError):
        decode_receipt_data_url_bytes(f"data:application/octet-stream;base64,{garbage_b64}")

    # Queue enqueue prefixes validation error with filename
    llm = LLMClient("sk-test", transport=httpx.MockTransport(lambda _req: httpx.Response(200)))
    with _build_client(tmp_path / "bad_pdf_name", llm_client=llm) as client:
        res = client.post(
            "/api/purchases/triage/queue",
            json={
                "images": [
                    {"filename": "broken.pdf", "image_data_url": "data:application/pdf;base64,"}
                ]
            },
        )
        assert res.status_code == 400
        assert res.json()["detail"].startswith("broken.pdf: ")
        assert "empty (0 bytes)" in res.json()["detail"]


def test_split_and_manual_create_preorder_drafts(tmp_path: Path) -> None:
    data_dir = tmp_path / "split_po"
    pdf_bytes = b"%PDF-1.4\n%split-bundle\n"
    with _build_client(data_dir, llm_client=LLMClient(None)) as client:
        store: VinylStore = client.app.state.store
        receipts_dir: Path = client.app.state.triage_queue.receipts_dir
        receipts_dir.mkdir(parents=True, exist_ok=True)
        fname = "bundle.pdf"
        receipt_path = receipts_dir / fname
        receipt_path.write_bytes(pdf_bytes)
        rec = store.get_or_create_purchase_receipt(
            sha256="a" * 64,
            filename=fname,
            content_type="application/pdf",
            file_ext="pdf",
            local_filename=fname,
            byte_size=len(pdf_bytes),
        )
        receipt_id = int(rec["id"])
        with store.connect() as conn:
            q_cur = conn.execute(
                """
                INSERT INTO triage_queue_items (
                    filename, status, scope, receipt_id, content_type,
                    created_at, updated_at
                ) VALUES (?, 'done', 'new_preorders', ?, 'application/pdf', ?, ?)
                """,
                (fname, receipt_id, "2026-12-28T00:00:00+00:00", "2026-12-28T00:00:00+00:00"),
            )
            q_item_id = int(q_cur.lastrowid)

        [draft] = store.insert_triage_preorder_drafts(
            [
                {
                    "title": "Soundtrack Bundle (2LP)",
                    "retailer": "Sample Shop",
                    "order_date": "2026-12-30",
                    "order_number": "ORD-101",
                    "currency": "USD",
                    "item_price": 80.0,
                    "shipping_cost": 7.25,
                    "tax_amount": None,
                    "order_total": None,
                    "price_usd": 87.25,
                    "receipt_id": receipt_id,
                    "source_item_id": q_item_id,
                }
            ]
        )
        draft_id = int(draft["id"])

        # CSRF & validation errors
        assert (
            client.post(
                f"/api/purchases/triage/queue/preorders/{draft_id}/split",
                json={"count": 2},
                headers={"Origin": "https://evil.example"},
            ).status_code
            == 403
        )
        assert (
            client.post(
                "/api/purchases/triage/queue/preorders/99999/split",
                json={"count": 2},
            ).status_code
            == 404
        )
        assert (
            client.post(
                f"/api/purchases/triage/queue/preorders/{draft_id}/split",
                json={"count": 1},
            ).status_code
            == 422
        )
        assert (
            client.post(
                f"/api/purchases/triage/queue/preorders/{draft_id}/split",
                json={"order_date": "not-a-date"},
            ).status_code
            == 400
        )
        assert (
            client.post(
                f"/api/purchases/triage/queue/preorders/{draft_id}/split",
                json={"title": "   "},
            ).status_code
            == 400
        )

        # Split sole draft with inline overrides; exact cents & order_total populated
        split_res = client.post(
            f"/api/purchases/triage/queue/preorders/{draft_id}/split",
            json={
                "count": 2,
                "title": "Renamed Bundle",
                "retailer": "Updated Shop",
                "order_date": "2026-12-28",
                "price_usd": 87.25,
            },
        )
        assert split_res.status_code == 201
        split_drafts = split_res.json()["preorder_drafts"]
        assert len(split_drafts) == 2
        first, second = split_drafts[0], split_drafts[1]
        assert first["id"] == draft_id
        assert first["title"] == "Renamed Bundle"
        assert second["title"] == "Renamed Bundle (2)"
        assert first["retailer"] == "Updated Shop"
        assert second["retailer"] == "Updated Shop"
        assert first["order_date"] == "2026-12-28"
        assert second["order_date"] == "2026-12-28"
        assert first["price_usd"] == 43.63
        assert second["price_usd"] == 43.62
        assert first["item_price"] == 40.0
        assert second["item_price"] == 40.0
        assert first["shipping_cost"] == 3.63
        assert second["shipping_cost"] == 3.62
        assert first["order_total"] == 87.25
        assert second["order_total"] == 87.25
        assert first["receipt_id"] == receipt_id
        assert second["receipt_id"] == receipt_id

        # Manual add inherits shared metadata from sibling draft; 404 on missing receipt
        assert (
            client.post(
                "/api/purchases/triage/queue/preorders",
                json={"receipt_id": 99999},
            ).status_code
            == 404
        )
        assert (
            client.post(
                "/api/purchases/triage/queue/preorders",
                json={"receipt_id": receipt_id, "order_date": "bad-date"},
            ).status_code
            == 400
        )
        assert (
            client.post(
                "/api/purchases/triage/queue/preorders",
                json={"receipt_id": receipt_id},
                headers={"Origin": "https://evil.example"},
            ).status_code
            == 403
        )
        add_res = client.post(
            "/api/purchases/triage/queue/preorders",
            json={"receipt_id": receipt_id},
        )
        assert add_res.status_code == 201
        all_drafts = add_res.json()["preorder_drafts"]
        assert len(all_drafts) == 3
        manual = all_drafts[2]
        assert manual["title"] == "New Order Item"
        assert manual["retailer"] == "Updated Shop"
        assert manual["order_date"] == "2026-12-28"
        assert manual["order_number"] == "ORD-101"
        assert manual["currency"] == "USD"
        assert manual["order_total"] == 87.25
        assert manual["source_item_id"] == q_item_id
        assert manual["receipt_id"] == receipt_id
        assert manual["evidence"] == "Manually added from receipt"

        # Dismissing one draft does NOT unlink shared receipt file
        assert (
            client.delete(f"/api/purchases/triage/queue/preorders/{manual['id']}").status_code
            == 204
        )
        assert receipt_path.is_file()

        # Applying 1 of 2 split drafts does NOT prematurely prune the queue item
        apply_one = client.post(
            "/api/purchases/triage/queue/preorders/apply",
            json={"items": [{"draft_id": first["id"]}]},
        )
        assert apply_one.status_code == 200
        state_after_one = apply_one.json()
        assert len(state_after_one["preorder_drafts"]) == 1
        assert state_after_one["preorder_drafts"][0]["id"] == second["id"]
        assert len(state_after_one["items"]) == 1
        assert receipt_path.is_file()

    # read_only=True -> 403 for new mutation routes
    with _build_client(tmp_path / "split_ro", llm_client=LLMClient(None), read_only=True) as ro:
        assert (
            ro.post("/api/purchases/triage/queue/preorders", json={"title": "Test"}).status_code
            == 403
        )
        assert (
            ro.post("/api/purchases/triage/queue/preorders/1/split", json={"count": 2}).status_code
            == 403
        )


def test_patch_preorder_validation_and_cjk_order_date_prompts(tmp_path: Path) -> None:
    with _build_client(tmp_path / "patch_po", llm_client=LLMClient(None)) as client:
        store: VinylStore = client.app.state.store
        po = store.create_preorder(
            title="Original LP",
            price_usd=45.0,
            retailer="Sample Shop",
            order_date="2026-10-01",
            order_number="ORD-1",
            notes="Initial note",
        )
        pid = int(po["id"])

        assert (
            client.patch(f"/api/preorders/{pid}", json={"title": "   "}).status_code == 400
        )
        assert (
            client.patch(f"/api/preorders/{pid}", json={"retailer": "  "}).status_code == 400
        )
        assert (
            client.patch(f"/api/preorders/{pid}", json={"order_date": "not-a-date"}).status_code
            == 400
        )

        # Valid edit + clearing optional fields
        updated = client.patch(
            f"/api/preorders/{pid}",
            json={
                "title": "Edited LP",
                "price_usd": 49.5,
                "retailer": "New Shop",
                "order_date": "",
                "order_number": None,
                "notes": None,
            },
        )
        assert updated.status_code == 200
        body = updated.json()
        assert body["title"] == "Edited LP"
        assert body["price_usd"] == 49.5
        assert body["retailer"] == "New Shop"
        assert body["order_date"] is None
        assert body["order_number"] is None
        assert body["notes"] is None

    for prompt in (_SYSTEM_PROMPT, _RECEIPT_METADATA_SYSTEM_PROMPT, _PREORDER_SYSTEM_PROMPT):
        assert "下单时间" in prompt
        assert "成交时间" in prompt
