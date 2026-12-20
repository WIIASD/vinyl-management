from __future__ import annotations

import json
import re
from typing import Any

import httpx

_CODE_FENCE_RE = re.compile(r"```(?:json)?\s*(.*?)\s*```", re.DOTALL | re.IGNORECASE)


class LLMNotConfiguredError(RuntimeError):
    """Raised when an LLM-backed endpoint is invoked without an API key."""


class LLMError(RuntimeError):
    """Raised when an upstream LLM request fails or returns invalid JSON."""


def extract_json_object(raw_text: str) -> dict[str, Any]:
    """Parse a JSON object from model output, stripping optional markdown fences."""
    text = (raw_text or "").strip()
    if not text:
        raise LLMError("LLM returned an empty response")

    candidates: list[str] = [text]
    fence_match = _CODE_FENCE_RE.search(text)
    if fence_match:
        candidates.insert(0, fence_match.group(1).strip())

    start = text.find("{")
    end = text.rfind("}")
    if start != -1 and end > start:
        candidates.append(text[start : end + 1])

    for candidate in candidates:
        if not candidate:
            continue
        try:
            parsed = json.loads(candidate)
        except json.JSONDecodeError:
            continue
        if isinstance(parsed, dict):
            return parsed

    raise LLMError("LLM response did not contain a valid JSON object")


def _optional_int(value: Any) -> int | None:
    if value is None or isinstance(value, bool):
        return None
    try:
        return int(value)
    except (TypeError, ValueError):
        return None


def _optional_float(value: Any) -> float | None:
    if value is None or isinstance(value, bool):
        return None
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def _extract_error_detail(resp: httpx.Response) -> str:
    try:
        body = resp.json()
    except ValueError:
        body = None
    if isinstance(body, dict):
        err = body.get("error")
        if isinstance(err, dict) and err.get("message"):
            return str(err["message"])[:240]
        if isinstance(err, str) and err.strip():
            return err.strip()[:240]
        if body.get("detail"):
            return str(body["detail"])[:240]
    return resp.reason_phrase or "upstream error"


class LLMClient:
    """Minimal async client for OpenAI-compatible chat completions (e.g., OpenRouter)."""

    def __init__(
        self,
        api_key: str | None,
        *,
        base_url: str = "https://openrouter.ai/api/v1",
        default_model: str = "google/gemini-2.5-flash-lite",
        timeout_seconds: float = 45.0,
        app_title: str = "Vinyl Management",
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        cleaned_key = (api_key or "").strip()
        self.api_key: str | None = cleaned_key or None
        self.base_url = (base_url or "https://openrouter.ai/api/v1").strip().rstrip("/")
        self.default_model = (default_model or "google/gemini-2.5-flash-lite").strip()
        self.timeout_seconds = timeout_seconds
        self.app_title = app_title
        self._transport = transport

    @property
    def is_configured(self) -> bool:
        return bool(self.api_key)

    async def chat_json(
        self,
        messages: list[dict[str, Any]],
        *,
        max_tokens: int = 1200,
        temperature: float = 0.0,
        model: str | None = None,
    ) -> tuple[dict[str, Any], dict[str, Any]]:
        if not self.api_key:
            raise LLMNotConfiguredError(
                "LLM API key is not configured. Set LLM_ENV_FILE or LLM_API_KEY."
            )

        target_model = (model or self.default_model).strip()
        payload = {
            "model": target_model,
            "messages": messages,
            "temperature": temperature,
            "max_tokens": max_tokens,
            "response_format": {"type": "json_object"},
        }
        headers = {
            "Authorization": f"Bearer {self.api_key}",
            "Content-Type": "application/json",
            "X-Title": self.app_title,
        }

        url = f"{self.base_url}/chat/completions"
        try:
            async with httpx.AsyncClient(
                timeout=self.timeout_seconds,
                transport=self._transport,
            ) as client:
                resp = await client.post(url, json=payload, headers=headers)
        except httpx.TimeoutException as exc:
            raise LLMError(f"LLM request timed out after {self.timeout_seconds:g}s") from exc
        except httpx.RequestError as exc:
            raise LLMError(f"LLM request failed: {exc.__class__.__name__}") from exc

        if resp.status_code >= 400:
            detail = _extract_error_detail(resp)
            raise LLMError(f"LLM API returned HTTP {resp.status_code}: {detail}")

        try:
            data = resp.json()
        except ValueError as exc:
            raise LLMError("LLM API returned non-JSON body") from exc

        if not isinstance(data, dict):
            raise LLMError("LLM API returned unexpected response shape")

        choices = data.get("choices")
        if not isinstance(choices, list) or not choices:
            raise LLMError("LLM API returned no completion choices")

        message = choices[0].get("message") if isinstance(choices[0], dict) else None
        content = message.get("content") if isinstance(message, dict) else None
        if isinstance(content, list):
            text_parts = [
                str(part.get("text") or "")
                for part in content
                if isinstance(part, dict) and part.get("type") in (None, "text")
            ]
            raw_text = "\n".join(text_parts)
        elif isinstance(content, str):
            raw_text = content
        else:
            raise LLMError("LLM completion message had no text content")

        parsed = extract_json_object(raw_text)

        raw_usage = data.get("usage") if isinstance(data.get("usage"), dict) else {}
        usage: dict[str, Any] = {
            "model": str(data.get("model") or target_model),
            "prompt_tokens": _optional_int(raw_usage.get("prompt_tokens")),
            "completion_tokens": _optional_int(raw_usage.get("completion_tokens")),
            "total_tokens": _optional_int(raw_usage.get("total_tokens")),
            "cost_usd": _optional_float(raw_usage.get("cost")),
        }
        return parsed, usage
