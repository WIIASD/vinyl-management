from __future__ import annotations

import base64
import io
import json
from pathlib import Path
from typing import Any

import httpx
from fastapi.testclient import TestClient
from PIL import Image

from app.config import Settings, load_settings
from app.db import VinylStore
from app.main import create_app
from app.services.discogs_client import DiscogsClient
from app.services.llm_client import (
    LLM_NOT_CONFIGURED_DETAIL,
    LLMClient,
    detect_llm_provider,
    get_effective_default_llm_model,
    sanitize_llm_base_url,
    sanitize_llm_error_message,
    validate_llm_model_id,
)


def _make_png_data_url() -> str:
    img = Image.new("RGB", (32, 32), (200, 120, 80))
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return f"data:image/png;base64,{base64.b64encode(buf.getvalue()).decode('ascii')}"


def _seed_release(store: VinylStore, release_id: int = 1001) -> None:
    store.upsert_release(
        {
            "instance_id": release_id * 10,
            "release_id": release_id,
            "folder_id": 1,
            "date_added": "2026-03-15T00:00:00Z",
            "rating": 5,
            "title": "Synthetic Horizon OST",
            "artists": ["Studio Pulse"],
            "year": 2025,
            "genres": ["Electronic"],
            "styles": ["Soundtrack"],
            "labels": [{"name": "Test Wax", "catno": "TW-01"}],
            "formats": [{"name": "Vinyl", "qty": "1", "descriptions": ["LP"]}],
            "cover_image": "https://i.discogs.com/cover.jpg",
            "thumb": "https://i.discogs.com/thumb.jpg",
            "master_id": 500,
            "tracklist": [{"position": "A1", "title": "Opening Theme", "duration": "3:20"}],
            "identifiers": [],
            "community": {"have": 50, "want": 120},
            "videos": [],
            "notes": [],
            "media_condition": "Mint (M)",
            "sleeve_condition": "Mint (M)",
            "notes_text": "",
            "lowest_price": 45.0,
            "num_for_sale": 3,
            "price_updated_at": "2026-03-20T00:00:00Z",
            "details_fetched_at": "2026-03-20T00:00:00Z",
            "synced_at": "2026-03-20T00:00:00Z",
        }
    )


def _build_settings(
    tmp_path: Path,
    *,
    llm_api_key: str | None = "sk-test-key",
    llm_key_source: str | None = "LLM_API_KEY",
    llm_base_url: str = "https://openrouter.ai/api/v1",
    llm_model: str = "google/gemini-2.5-flash-lite",
    llm_timeout_seconds: float = 45.0,
    llm_env_file: Path | None = None,
    read_only: bool = False,
    auth_api_token: str | None = None,
) -> Settings:
    return Settings(
        data_dir=tmp_path,
        db_path=tmp_path / "vinyl.db",
        static_dir=tmp_path / "nonexistent",
        discogs_token="discogs-test-token",
        discogs_username="demo",
        discogs_env_file=None,
        legacy_vinyl_dir=None,
        enable_scheduler=False,
        llm_env_file=llm_env_file,
        llm_api_key=llm_api_key,
        llm_key_source=llm_key_source,
        llm_base_url=llm_base_url,
        llm_model=llm_model,
        llm_timeout_seconds=llm_timeout_seconds,
        read_only=read_only,
        auth_api_token=auth_api_token,
    )


def test_url_sanitization_provider_detection_and_model_validation() -> None:
    assert (
        sanitize_llm_base_url("https://user:secret@openrouter.ai/api/v1/?api_key=leak#frag")
        == "https://openrouter.ai/api/v1"
    )
    assert (
        sanitize_llm_base_url("http://admin:pass@ollama.internal:11434/v1?foo=bar")
        == "http://ollama.internal:11434/v1"
    )
    assert sanitize_llm_base_url("https://openrouter.ai:443/api/v1/") == (
        "https://openrouter.ai/api/v1"
    )
    assert sanitize_llm_base_url("http://localhost:11434/v1/") == "http://localhost:11434/v1"

    assert detect_llm_provider("https://openrouter.ai/api/v1") == ("OpenRouter", True)
    assert detect_llm_provider("http://ollama:11434/v1") == ("Ollama", False)
    assert detect_llm_provider("http://localhost:11434/v1") == ("Ollama", False)
    assert detect_llm_provider("http://ollama-box.local/v1") == ("Ollama", False)
    assert detect_llm_provider("https://api.openai.com/v1") == ("OpenAI-compatible", False)

    assert validate_llm_model_id("") == ""
    assert validate_llm_model_id("   ") == ""
    assert validate_llm_model_id("  llama3.2-vision:11b  ") == "llama3.2-vision:11b"
    assert validate_llm_model_id("google/gemini-3.5-flash-lite") == "google/gemini-3.5-flash-lite"

    for bad in ("bad model", "bad\nmodel", "bad\x00model", "a" * 161):
        try:
            validate_llm_model_id(bad)
        except ValueError:
            pass
        else:
            raise AssertionError(f"Expected ValueError for {bad!r}")

    sanitized = sanitize_llm_error_message(
        "Auth failed for Bearer tok-abc and sk-or-v1-secret999 at "
        "https://user:pw@openrouter.ai/api/v1?api_key=xyz\nnext line",
        api_key="my-custom-key-42",
    )
    assert "tok-abc" not in sanitized
    assert "sk-or-v1-secret999" not in sanitized
    assert "user:pw@" not in sanitized
    assert "xyz" not in sanitized
    assert "\n" not in sanitized


def test_load_settings_tracks_key_source(monkeypatch, tmp_path: Path) -> None:
    def _clear() -> None:
        for key in (
            "LLM_ENV_FILE",
            "LLM_API_KEY",
            "OPENROUTER_API_KEY",
            "LLM_BASE_URL",
            "OPENROUTER_API_URL",
            "LLM_MODEL",
        ):
            monkeypatch.delenv(key, raising=False)

    # 1. Unconfigured
    _clear()
    s_none = load_settings()
    assert s_none.llm_configured is False
    assert s_none.llm_key_source is None

    # 2. LLM_API_KEY env var
    _clear()
    monkeypatch.setenv("LLM_API_KEY", "sk-from-llm-key")
    s_llm = load_settings()
    assert s_llm.llm_configured is True
    assert s_llm.llm_key_source == "LLM_API_KEY"

    # 3. OPENROUTER_API_KEY env var
    _clear()
    monkeypatch.setenv("OPENROUTER_API_KEY", "sk-from-openrouter")
    s_or = load_settings()
    assert s_or.llm_configured is True
    assert s_or.llm_key_source == "OPENROUTER_API_KEY"

    # 4. LLM_ENV_FILE containing OPENROUTER_API_KEY
    _clear()
    env_file = tmp_path / "llm.env"
    env_file.write_text(
        "OPENROUTER_API_KEY=sk-from-file\nLLM_MODEL=qwen2.5vl:7b\n",
        encoding="utf-8",
    )
    monkeypatch.setenv("LLM_ENV_FILE", str(env_file))
    s_file = load_settings()
    assert s_file.llm_configured is True
    assert s_file.llm_key_source == "env_file"
    assert s_file.llm_model == "qwen2.5vl:7b"

    # 5. LLM_ENV_FILE containing LLM_API_KEY
    _clear()
    env_file2 = tmp_path / "llm2.env"
    env_file2.write_text("LLM_API_KEY=sk-file-llm\n", encoding="utf-8")
    monkeypatch.setenv("LLM_ENV_FILE", str(env_file2))
    s_file2 = load_settings()
    assert s_file2.llm_configured is True
    assert s_file2.llm_key_source == "env_file"


def test_llm_status_unconfigured_ollama_url_stripping_and_legacy_override(tmp_path: Path) -> None:
    # Unconfigured OpenRouter default
    settings_unconf = _build_settings(
        tmp_path / "unconf",
        llm_api_key=None,
        llm_key_source=None,
    )
    app_unconf = create_app(settings=settings_unconf)
    with TestClient(app_unconf) as client:
        resp = client.get("/api/llm/status")
        assert resp.status_code == 200
        body = resp.json()
        assert body["configured"] is False
        assert body["key_source"] is None
        assert body["provider_label"] == "OpenRouter"
        assert body["is_openrouter"] is True
        assert body["base_url"] == "https://openrouter.ai/api/v1"
        assert body["env_default_model"] == "google/gemini-2.5-flash-lite"
        assert body["saved_default_model"] == ""
        assert body["effective_default_model"] == "google/gemini-2.5-flash-lite"
        assert body["media_art_model_override"] == ""
        assert body["effective_media_art_model"] == "google/gemini-2.5-flash-lite"
        assert body["media_art_ai_fallback"] is False
        assert body["timeout_seconds"] == 45.0
        assert [m["id"] for m in body["available_models"]] == [
            "google/gemini-3.5-flash-lite",
            "google/gemini-2.5-flash-lite",
        ]
        assert [f["id"] for f in body["features"]] == [
            "media_art_scan",
            "media_art_autofit",
            "receipt_ocr",
            "series_tagging",
            "track_previews",
            "year_in_vinyl",
        ]
        assert all(f["active_model"] == "google/gemini-2.5-flash-lite" for f in body["features"])
        assert all(f["uses_override"] is False for f in body["features"])

    # Ollama with credentials & query params in base_url + custom LLM_MODEL
    secret_key = "ollama-secret-token-999"
    settings_ollama = _build_settings(
        tmp_path / "ollama",
        llm_api_key=secret_key,
        llm_key_source="env_file",
        llm_base_url="http://alice:topsecret@ollama.local:11434/v1/?api_key=leaked",
        llm_model="llama3.2-vision",
        llm_timeout_seconds=60.0,
    )
    app_ollama = create_app(settings=settings_ollama)
    with TestClient(app_ollama) as client:
        resp = client.get("/api/llm/status")
        assert resp.status_code == 200
        raw_text = resp.text
        assert secret_key not in raw_text
        assert "topsecret" not in raw_text
        assert "alice" not in raw_text
        assert "leaked" not in raw_text
        body = resp.json()
        assert body["configured"] is True
        assert body["key_source"] == "env_file"
        assert body["provider_label"] == "Ollama"
        assert body["is_openrouter"] is False
        assert body["base_url"] == "http://ollama.local:11434/v1"
        assert body["env_default_model"] == "llama3.2-vision"
        assert body["effective_default_model"] == "llama3.2-vision"
        # Fresh DB inherits env LLM_MODEL for media art too (no hardcoded Gemini hijacking!)
        assert body["media_art_model_override"] == ""
        assert body["effective_media_art_model"] == "llama3.2-vision"
        assert body["timeout_seconds"] == 60.0
        assert "llama3.2-vision" in [m["id"] for m in body["available_models"]]
        assert all(f["active_model"] == "llama3.2-vision" for f in body["features"])
        assert all(f["uses_override"] is False for f in body["features"])

    # Backwards compatibility: existing DB with explicit media_art_ai_model preserved as override
    legacy_dir = tmp_path / "legacy"
    legacy_store = VinylStore(legacy_dir / "vinyl.db")
    legacy_store.update_settings({"media_art_ai_model": "google/gemini-3.5-flash-lite"})
    app_legacy = create_app(
        settings=_build_settings(legacy_dir, llm_model="llama3.2-vision"),
        store=legacy_store,
    )
    with TestClient(app_legacy) as client:
        body = client.get("/api/llm/status").json()
        assert body["effective_default_model"] == "llama3.2-vision"
        assert body["media_art_model_override"] == "google/gemini-3.5-flash-lite"
        assert body["effective_media_art_model"] == "google/gemini-3.5-flash-lite"
        by_id = {f["id"]: f for f in body["features"]}
        assert by_id["media_art_scan"]["active_model"] == "google/gemini-3.5-flash-lite"
        assert by_id["media_art_scan"]["uses_override"] is True
        assert by_id["media_art_autofit"]["active_model"] == "google/gemini-3.5-flash-lite"
        assert by_id["media_art_autofit"]["uses_override"] is True
        for fid in ("receipt_ocr", "series_tagging", "track_previews", "year_in_vinyl"):
            assert by_id[fid]["active_model"] == "llama3.2-vision"
            assert by_id[fid]["uses_override"] is False


def test_llm_settings_updates_propagate_to_all_six_features_and_status_endpoints(
    tmp_path: Path,
) -> None:
    captured_models: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8"))
        model = str(body.get("model") or "")
        captured_models.append(model)
        user_content = body["messages"][-1]["content"]
        if isinstance(user_content, str) and '"existing_series"' in user_content:
            reply: dict[str, Any] = {
                "assignments": [
                    {
                        "idx": 1,
                        "series_name": "Synthetic Horizon",
                        "media_type": "game",
                        "confidence": "high",
                    }
                ]
            }
        elif isinstance(user_content, str) and '"total_records"' in user_content:
            reply = {
                "headline": "A Crisp Year on Wax",
                "summary": "One standout pickup anchored 2026.",
                "highlights": ["Synthetic Horizon OST joined the shelf."],
            }
        else:
            reply = {"matches": [], "unmatched": [], "receipt_summaries": []}
        return httpx.Response(
            200,
            json={
                "model": model,
                "choices": [{"message": {"content": json.dumps(reply)}}],
                "usage": {"prompt_tokens": 10, "completion_tokens": 5, "total_tokens": 15},
            },
        )

    settings = _build_settings(tmp_path)
    store = VinylStore(settings.db_path)
    _seed_release(store, 1001)
    llm_client = LLMClient(
        "sk-test-key",
        base_url=settings.llm_base_url,
        default_model=settings.llm_model,
        transport=httpx.MockTransport(handler),
    )
    app = create_app(settings=settings, store=store, llm_client=llm_client)

    with TestClient(app) as client:
        # 1. Global override via PUT /api/llm/settings propagates to all 6 features
        r1 = client.put(
            "/api/llm/settings",
            json={"llm_model": "  qwen2.5vl:7b  ", "media_art_ai_fallback": True},
        )
        assert r1.status_code == 200
        d1 = r1.json()
        assert d1["saved_default_model"] == "qwen2.5vl:7b"
        assert d1["effective_default_model"] == "qwen2.5vl:7b"
        assert d1["media_art_model_override"] == ""
        assert d1["effective_media_art_model"] == "qwen2.5vl:7b"
        assert d1["media_art_ai_fallback"] is True
        assert all(f["active_model"] == "qwen2.5vl:7b" for f in d1["features"])
        assert all(f["uses_override"] is False for f in d1["features"])

        # All feature status endpoints reflect the effective global model
        media_st = client.get("/api/covers/media-art/status").json()
        assert media_st["ai_model"] == "qwen2.5vl:7b"
        assert media_st["effective_default_model"] == "qwen2.5vl:7b"
        assert media_st["media_art_model_override"] == ""
        assert client.get("/api/purchases/triage/status").json()["llm_model"] == "qwen2.5vl:7b"
        assert client.get("/api/purchases/triage/queue").json()["llm_model"] == "qwen2.5vl:7b"
        assert client.get("/api/series/status").json()["llm_model"] == "qwen2.5vl:7b"
        assert client.get("/api/previews/status").json()["llm_model"] == "qwen2.5vl:7b"
        assert (
            client.get("/api/stats/year-in-vinyl?year=2026").json()["llm_model"]
            == "qwen2.5vl:7b"
        )

        # Helper also works with a raw sqlite3.Connection
        with store.connect() as conn:
            assert get_effective_default_llm_model(conn, llm_client) == "qwen2.5vl:7b"

        # Feature calls actually send the saved global model to LLMClient
        assert client.post("/api/series/auto-tag", json={"mode": "untagged"}).status_code == 200
        assert (
            client.post(
                "/api/stats/year-in-vinyl/2026/narrative",
                json={"confirmed_only": False, "force": True},
            ).status_code
            == 200
        )
        assert (
            client.post(
                "/api/purchases/triage/screenshot",
                json={"image_data_url": _make_png_data_url()},
            ).status_code
            == 200
        )
        assert captured_models == ["qwen2.5vl:7b", "qwen2.5vl:7b"]  # screenshot had 0 candidates

        # 2. Per-feature media art override only changes media_art_scan & media_art_autofit
        r2 = client.put(
            "/api/llm/settings",
            json={"media_art_ai_model": "llama3.2-vision:11b"},
        )
        assert r2.status_code == 200
        d2 = r2.json()
        assert d2["effective_default_model"] == "qwen2.5vl:7b"
        assert d2["media_art_model_override"] == "llama3.2-vision:11b"
        assert d2["effective_media_art_model"] == "llama3.2-vision:11b"
        by_id = {f["id"]: f for f in d2["features"]}
        assert by_id["media_art_scan"]["active_model"] == "llama3.2-vision:11b"
        assert by_id["media_art_scan"]["uses_override"] is True
        assert by_id["media_art_autofit"]["active_model"] == "llama3.2-vision:11b"
        assert by_id["media_art_autofit"]["uses_override"] is True
        assert by_id["receipt_ocr"]["active_model"] == "qwen2.5vl:7b"
        assert by_id["receipt_ocr"]["uses_override"] is False
        media_st2 = client.get("/api/covers/media-art/status").json()
        assert media_st2["ai_model"] == "llama3.2-vision:11b"
        assert media_st2["effective_default_model"] == "qwen2.5vl:7b"
        assert media_st2["media_art_model_override"] == "llama3.2-vision:11b"

        # 3. Clearing overrides back to "" restores inheritance cleanly
        r3 = client.put(
            "/api/llm/settings",
            json={"llm_model": "", "media_art_ai_model": ""},
        )
        assert r3.status_code == 200
        d3 = r3.json()
        assert d3["saved_default_model"] == ""
        assert d3["effective_default_model"] == "google/gemini-2.5-flash-lite"
        assert d3["media_art_model_override"] == ""
        assert d3["effective_media_art_model"] == "google/gemini-2.5-flash-lite"
        assert all(f["uses_override"] is False for f in d3["features"])

        # 4. PATCH & PUT /api/settings also support llm_model & media_art_ai_model (including "")
        r_patch = client.patch(
            "/api/settings",
            json={"llm_model": "openai/gpt-4o-mini", "media_art_ai_model": ""},
        )
        assert r_patch.status_code == 200
        assert r_patch.json()["llm_model"] == "openai/gpt-4o-mini"
        assert r_patch.json()["media_art_ai_model"] == ""

        r_put = client.put(
            "/api/settings",
            json={"llm_model": "", "media_art_ai_model": "google/gemini-3.5-flash-lite"},
        )
        assert r_put.status_code == 200
        assert r_put.json()["llm_model"] == ""
        assert r_put.json()["media_art_ai_model"] == "google/gemini-3.5-flash-lite"

        # 5. Invalid model IDs return 422
        assert client.put("/api/llm/settings", json={"llm_model": "bad model"}).status_code == 422
        assert (
            client.put("/api/llm/settings", json={"media_art_ai_model": "bad\nmodel"}).status_code
            == 422
        )
        assert client.put("/api/llm/settings", json={"llm_model": "x" * 161}).status_code == 422
        assert client.patch("/api/settings", json={"llm_model": "bad model"}).status_code == 422


def test_llm_connection_test_success_failure_sanitization_and_unconfigured(tmp_path: Path) -> None:
    secret_key = "sk-or-v1-mysecretapitoken12345"
    requests_seen: list[dict[str, Any]] = []
    mode = {"state": "ok"}

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8"))
        requests_seen.append(body)
        if mode["state"] == "ok":
            return httpx.Response(
                200,
                json={
                    "model": body["model"],
                    "choices": [{"message": {"content": "OK"}}],
                },
            )
        if mode["state"] == "auth_error":
            return httpx.Response(
                401,
                json={
                    "error": {
                        "message": (
                            f"Invalid credentials Bearer {secret_key} for "
                            "https://user:pw@openrouter.ai/api/v1?api_key=leak99"
                        )
                    }
                },
            )
        raise httpx.ReadTimeout("timed out")

    settings = _build_settings(
        tmp_path,
        llm_api_key=secret_key,
        llm_model="google/gemini-2.5-flash-lite",
    )
    llm_client = LLMClient(
        secret_key,
        base_url=settings.llm_base_url,
        default_model=settings.llm_model,
        transport=httpx.MockTransport(handler),
    )
    app = create_app(settings=settings, llm_client=llm_client)

    with TestClient(app) as client:
        # Default model test (no body)
        r_ok = client.post("/api/llm/test")
        assert r_ok.status_code == 200
        d_ok = r_ok.json()
        assert d_ok["ok"] is True
        assert d_ok["model"] == "google/gemini-2.5-flash-lite"
        assert d_ok["provider_label"] == "OpenRouter"
        assert isinstance(d_ok["latency_ms"], int) and d_ok["latency_ms"] >= 0
        assert d_ok["message"] == "Connected successfully"
        assert requests_seen[-1]["max_tokens"] == 8

        # Explicit model override
        r_custom = client.post("/api/llm/test", json={"model": "llama3.2-vision"})
        assert r_custom.status_code == 200
        assert r_custom.json()["ok"] is True
        assert r_custom.json()["model"] == "llama3.2-vision"
        assert requests_seen[-1]["model"] == "llama3.2-vision"

        # Invalid model returns 422
        assert client.post("/api/llm/test", json={"model": "invalid model"}).status_code == 422

        # Upstream error returns ok=False with sanitized message (zero secret leaks!)
        mode["state"] = "auth_error"
        r_err = client.post("/api/llm/test", json={})
        assert r_err.status_code == 200
        d_err = r_err.json()
        assert d_err["ok"] is False
        assert d_err["provider_label"] == "OpenRouter"
        assert secret_key not in d_err["message"]
        assert "user:pw@" not in d_err["message"]
        assert "leak99" not in d_err["message"]
        assert "HTTP 401" in d_err["message"]

        # Timeout returns ok=False with clean message
        mode["state"] = "timeout"
        r_to = client.post("/api/llm/test", json={})
        assert r_to.status_code == 200
        assert r_to.json()["ok"] is False
        assert "timed out" in r_to.json()["message"].lower()


def test_llm_endpoints_enforce_csrf_auth_and_read_only(tmp_path: Path) -> None:
    settings = _build_settings(tmp_path, auth_api_token="secret-bearer-token")
    app = create_app(settings=settings)
    with TestClient(app) as client:
        assert client.get("/api/llm/status").status_code == 401
        assert client.put("/api/llm/settings", json={"llm_model": "qwen2.5"}).status_code == 401
        assert client.post("/api/llm/test", json={}).status_code == 401

        headers = {"Authorization": "Bearer secret-bearer-token"}
        assert client.get("/api/llm/status", headers=headers).status_code == 200
        assert (
            client.put("/api/llm/settings", json={"llm_model": "qwen2.5"}, headers=headers)
            .status_code
            == 200
        )

    # CSRF check when auth is disabled
    app_open = create_app(settings=_build_settings(tmp_path / "open"))
    with TestClient(app_open) as client:
        assert (
            client.put(
                "/api/llm/settings",
                json={"llm_model": "qwen2.5"},
                headers={"Origin": "https://evil.example"},
            ).status_code
            == 403
        )
        assert (
            client.post(
                "/api/llm/test",
                json={},
                headers={"Origin": "https://evil.example"},
            ).status_code
            == 403
        )

    # Read-only mode blocks mutations
    app_ro = create_app(settings=_build_settings(tmp_path / "ro", read_only=True))
    with TestClient(app_ro) as client:
        assert client.get("/api/llm/status").status_code == 200
        assert client.put("/api/llm/settings", json={"llm_model": "qwen2.5"}).status_code == 403
        assert client.post("/api/llm/test", json={}).status_code == 403


def test_all_unconfigured_llm_endpoints_return_consistent_503(tmp_path: Path) -> None:
    settings = _build_settings(tmp_path, llm_api_key=None, llm_key_source=None)
    store = VinylStore(settings.db_path)
    _seed_release(store, 1001)
    discogs = DiscogsClient("discogs-test-token")
    app = create_app(
        settings=settings,
        store=store,
        discogs_client=discogs,
        llm_client=LLMClient(None),
    )

    img_url = _make_png_data_url()
    with TestClient(app) as client:
        cases = [
            client.post("/api/llm/test", json={}),
            client.post("/api/covers/media-art/ai-assist", json={"scope": "missing"}),
            client.post("/api/covers/1001/media-art/ai-scan", json={}),
            client.post(
                "/api/covers/1001/media-art/ai-autofit",
                json={"source_url": "https://i.discogs.com/photo.jpg", "target": "label"},
            ),
            client.post("/api/covers/1001/media-art/ai-autofit-all", json={}),
            client.post(
                "/api/purchases/triage/screenshot",
                json={"image_data_url": img_url},
            ),
            client.post(
                "/api/purchases/triage/queue",
                json={"images": [{"filename": "r.png", "image_data_url": img_url}]},
            ),
            client.post("/api/series/auto-tag", json={"mode": "untagged"}),
            client.post(
                "/api/previews/1001/apply-album",
                json={"itunes_collection_id": 12345, "storefront": "us", "match_mode": "ai"},
            ),
            client.post(
                "/api/stats/year-in-vinyl/2026/narrative",
                json={"confirmed_only": False, "force": False},
            ),
        ]
        for resp in cases:
            assert resp.status_code == 503, (
                f"{resp.request.method} {resp.request.url.path} returned "
                f"{resp.status_code}: {resp.text}"
            )
            assert resp.json()["detail"] == LLM_NOT_CONFIGURED_DETAIL
