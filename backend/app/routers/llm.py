from __future__ import annotations

import time
from typing import Any, Literal

from fastapi import APIRouter, HTTPException, Request

from app.models import (
    LLMAvailableModel,
    LLMFeatureStatus,
    LLMSettingsUpdate,
    LLMStatusResponse,
    LLMTestRequest,
    LLMTestResponse,
)
from app.services.llm_client import (
    LLM_NOT_CONFIGURED_DETAIL,
    LLMError,
    LLMNotConfiguredError,
    detect_llm_provider,
    get_effective_default_llm_model,
    sanitize_llm_base_url,
    sanitize_llm_error_message,
    validate_llm_model_id,
)
from app.services.media_art_llm import (
    available_media_art_ai_models,
    resolve_media_art_ai_model,
)

router = APIRouter(prefix="/llm", tags=["llm"])


def _resolve_key_source(
    request: Request,
    *,
    configured: bool,
) -> Literal["env_file", "LLM_API_KEY", "OPENROUTER_API_KEY"] | None:
    if not configured:
        return None
    settings = request.app.state.settings
    raw_source = getattr(settings, "llm_key_source", None)
    if raw_source in ("env_file", "LLM_API_KEY", "OPENROUTER_API_KEY"):
        return raw_source
    if getattr(settings, "llm_env_file", None) is not None:
        return "env_file"
    return "LLM_API_KEY"


def _build_llm_status(request: Request) -> LLMStatusResponse:
    store = request.app.state.store
    settings = request.app.state.settings
    llm_client = request.app.state.llm_client
    app_settings = store.get_settings()

    configured = bool(llm_client.is_configured)
    key_source = _resolve_key_source(request, configured=configured)
    base_url = sanitize_llm_base_url(getattr(llm_client, "base_url", settings.llm_base_url))
    provider_label, is_openrouter = detect_llm_provider(base_url)

    env_default_model = (
        str(getattr(llm_client, "default_model", "") or "").strip()
        or str(settings.llm_model or "").strip()
    )
    saved_default_model = str(app_settings.get("llm_model") or "").strip()
    effective_default_model = get_effective_default_llm_model(
        store,
        llm_client,
        env_default_model=settings.llm_model,
    )
    media_art_model_override = str(app_settings.get("media_art_ai_model") or "").strip()
    effective_media_art_model = resolve_media_art_ai_model(
        None,
        saved_model=media_art_model_override,
        saved_default_model=saved_default_model,
        server_default_model=env_default_model,
    )
    media_art_ai_fallback = bool(app_settings.get("media_art_ai_fallback", False))
    timeout_seconds = float(
        getattr(llm_client, "timeout_seconds", settings.llm_timeout_seconds)
    )
    available_models = [
        LLMAvailableModel(**entry)
        for entry in available_media_art_ai_models(env_default_model)
    ]

    media_uses_override = bool(media_art_model_override)
    features = [
        LLMFeatureStatus(
            id="media_art_scan",
            label="Discogs Photo AI Scan & Auto-Fallback",
            active_model=effective_media_art_model,
            uses_override=media_uses_override,
        ),
        LLMFeatureStatus(
            id="media_art_autofit",
            label="Discogs Label AI Auto-Crop & Auto-Fit",
            active_model=effective_media_art_model,
            uses_override=media_uses_override,
        ),
        LLMFeatureStatus(
            id="receipt_ocr",
            label="Receipt & Pre-Order Intake OCR",
            active_model=effective_default_model,
            uses_override=False,
        ),
        LLMFeatureStatus(
            id="series_tagging",
            label="Franchise / Series Auto-Tagging",
            active_model=effective_default_model,
            uses_override=False,
        ),
        LLMFeatureStatus(
            id="track_previews",
            label="Track Preview AI Matching",
            active_model=effective_default_model,
            uses_override=False,
        ),
        LLMFeatureStatus(
            id="year_in_vinyl",
            label="Year in Vinyl AI Liner Notes",
            active_model=effective_default_model,
            uses_override=False,
        ),
    ]

    return LLMStatusResponse(
        configured=configured,
        key_source=key_source,
        provider_label=provider_label,  # type: ignore[arg-type]
        base_url=base_url,
        is_openrouter=is_openrouter,
        env_default_model=env_default_model,
        saved_default_model=saved_default_model,
        effective_default_model=effective_default_model,
        media_art_model_override=media_art_model_override,
        effective_media_art_model=effective_media_art_model,
        media_art_ai_fallback=media_art_ai_fallback,
        timeout_seconds=timeout_seconds,
        available_models=available_models,
        features=features,
    )


@router.get("/status", response_model=LLMStatusResponse)
async def get_llm_status(request: Request) -> LLMStatusResponse:
    return _build_llm_status(request)


@router.put("/settings", response_model=LLMStatusResponse)
async def update_llm_settings(
    payload: LLMSettingsUpdate,
    request: Request,
) -> LLMStatusResponse:
    updates: dict[str, Any] = payload.model_dump(exclude_unset=True)
    if "llm_model" in updates:
        try:
            updates["llm_model"] = validate_llm_model_id(
                updates["llm_model"], field_name="llm_model"
            )
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
    if "media_art_ai_model" in updates:
        try:
            updates["media_art_ai_model"] = validate_llm_model_id(
                updates["media_art_ai_model"], field_name="media_art_ai_model"
            )
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
    if updates:
        request.app.state.store.update_settings(updates)
    return _build_llm_status(request)


@router.post("/test", response_model=LLMTestResponse)
async def test_llm_connection(
    request: Request,
    payload: LLMTestRequest | None = None,
) -> LLMTestResponse:
    store = request.app.state.store
    settings = request.app.state.settings
    llm_client = request.app.state.llm_client

    if not llm_client.is_configured:
        raise HTTPException(status_code=503, detail=LLM_NOT_CONFIGURED_DETAIL)

    requested_model = ""
    if payload is not None and payload.model is not None:
        try:
            requested_model = validate_llm_model_id(payload.model, field_name="model")
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc

    target_model = requested_model or get_effective_default_llm_model(
        store,
        llm_client,
        env_default_model=settings.llm_model,
    )
    base_url = sanitize_llm_base_url(getattr(llm_client, "base_url", settings.llm_base_url))
    provider_label, _is_openrouter = detect_llm_provider(base_url)

    started = time.monotonic()
    try:
        resolved_model = await llm_client.ping(model=target_model)
    except LLMNotConfiguredError as exc:
        raise HTTPException(status_code=503, detail=LLM_NOT_CONFIGURED_DETAIL) from exc
    except (LLMError, Exception) as exc:
        latency_ms = max(0, int(round((time.monotonic() - started) * 1000)))
        safe_message = sanitize_llm_error_message(
            str(exc),
            api_key=getattr(llm_client, "api_key", None),
        )
        return LLMTestResponse(
            ok=False,
            model=target_model,
            provider_label=provider_label,  # type: ignore[arg-type]
            latency_ms=latency_ms,
            message=safe_message,
        )

    latency_ms = max(0, int(round((time.monotonic() - started) * 1000)))
    return LLMTestResponse(
        ok=True,
        model=resolved_model or target_model,
        provider_label=provider_label,  # type: ignore[arg-type]
        latency_ms=latency_ms,
        message="Connected successfully",
    )
