from __future__ import annotations

import json
import logging
import re
import sqlite3
from typing import Any
from urllib.parse import urlsplit

import httpx

logger = logging.getLogger(__name__)

LLM_NOT_CONFIGURED_DETAIL = (
    "AI / LLM is not configured. Set LLM_API_KEY (or LLM_ENV_FILE) on the server."
)
LLM_DEFAULT_BASE_URL = "https://openrouter.ai/api/v1"
LLM_DEFAULT_MODEL = "google/gemini-2.5-flash-lite"
LLM_MODEL_MAX_LENGTH = 160

_CODE_FENCE_RE = re.compile(r"```(?:json)?\s*(.*?)\s*```", re.DOTALL | re.IGNORECASE)
_TRAILING_COMMA_RE = re.compile(r",\s*([}\]])")
_BEARER_TOKEN_RE = re.compile(r"(?i)\bBearer\s+\S+")
_URL_USERINFO_RE = re.compile(r"(https?://)([^/\s@]+)@")
_SECRET_QUERY_RE = re.compile(r"(?i)([?&](?:api[_-]?key|key|token|secret|password)=)[^&\s]+")
_SK_TOKEN_RE = re.compile(r"\bsk-[A-Za-z0-9._-]{6,}\b")


class LLMNotConfiguredError(RuntimeError):
    """Raised when an LLM-backed endpoint is invoked without an API key."""


class LLMError(RuntimeError):
    """Raised when an upstream LLM request fails or returns invalid JSON."""


def validate_llm_model_id(raw: str | None, *, field_name: str = "model") -> str:
    """Trim and validate a model ID, allowing '' to mean 'inherit parent default'."""
    if raw is None:
        return ""
    cleaned = str(raw).strip()
    if not cleaned:
        return ""
    if len(cleaned) > LLM_MODEL_MAX_LENGTH:
        raise ValueError(f"{field_name} must be at most {LLM_MODEL_MAX_LENGTH} characters")
    if any(ch.isspace() or ord(ch) < 32 or ord(ch) == 127 for ch in cleaned):
        raise ValueError(f"{field_name} must not contain whitespace or control characters")
    return cleaned


def sanitize_llm_base_url(raw_url: str | None) -> str:
    """Return a clean http(s) base URL with any userinfo, query params, and fragment stripped."""
    candidate = (raw_url or LLM_DEFAULT_BASE_URL).strip()
    parts = urlsplit(candidate)
    scheme = parts.scheme.lower()
    if scheme not in ("http", "https") or not parts.hostname:
        return LLM_DEFAULT_BASE_URL
    host = parts.hostname.lower()
    if ":" in host and not host.startswith("["):
        host = f"[{host}]"
    try:
        port = parts.port
    except ValueError:
        port = None
    if port is None or (scheme == "http" and port == 80) or (scheme == "https" and port == 443):
        netloc = host
    else:
        netloc = f"{host}:{port}"
    path = (parts.path or "").rstrip("/")
    return f"{scheme}://{netloc}{path}"


def detect_llm_provider(base_url: str | None) -> tuple[str, bool]:
    """Classify the configured OpenAI-compatible provider from its base URL."""
    safe_url = sanitize_llm_base_url(base_url)
    parts = urlsplit(safe_url)
    host = (parts.hostname or "").lower()
    try:
        port = parts.port
    except ValueError:
        port = None
    if "openrouter.ai" in host:
        return "OpenRouter", True
    if "ollama" in host or port == 11434:
        return "Ollama", False
    return "OpenAI-compatible", False


def sanitize_llm_error_message(message: str, *, api_key: str | None = None) -> str:
    """Strip credentials, tokens, URL userinfo, and control characters from an error string."""
    text = str(message or "").strip()
    if not text:
        return "Connection test failed"
    cleaned_key = (api_key or "").strip()
    if cleaned_key:
        text = text.replace(cleaned_key, "[REDACTED]")
    text = _BEARER_TOKEN_RE.sub("Bearer [REDACTED]", text)
    text = _URL_USERINFO_RE.sub(r"\1", text)
    text = _SECRET_QUERY_RE.sub(r"\1[REDACTED]", text)
    text = _SK_TOKEN_RE.sub("[REDACTED]", text)
    text = "".join(ch if (ord(ch) >= 32 and ord(ch) != 127) else " " for ch in text)
    text = re.sub(r"\s+", " ", text).strip()
    return text[:240] or "Connection test failed"


def _read_setting_str(store_or_conn: Any, key: str) -> str:
    if store_or_conn is None:
        return ""
    if isinstance(store_or_conn, sqlite3.Connection):
        row = store_or_conn.execute(
            "SELECT value_json FROM settings WHERE key = ?",
            (key,),
        ).fetchone()
        if not row:
            return ""
        raw_val = row[0]
        try:
            parsed = json.loads(raw_val)
        except (TypeError, ValueError):
            parsed = raw_val
        return str(parsed or "").strip()
    if hasattr(store_or_conn, "get_settings"):
        return str(store_or_conn.get_settings().get(key) or "").strip()
    return ""


def get_effective_default_llm_model(
    store_or_conn: Any,
    llm_client: LLMClient | None = None,
    *,
    env_default_model: str | None = None,
) -> str:
    """Resolve the global default LLM model: saved llm_model -> env LLM_MODEL -> default."""
    saved = _read_setting_str(store_or_conn, "llm_model")
    if saved:
        return saved
    if llm_client is not None and (llm_client.default_model or "").strip():
        return llm_client.default_model.strip()
    if (env_default_model or "").strip():
        return str(env_default_model).strip()
    return LLM_DEFAULT_MODEL


def _coerce_json_object(parsed: Any) -> dict[str, Any] | None:
    if isinstance(parsed, dict):
        return parsed
    if (
        isinstance(parsed, list)
        and parsed
        and all(isinstance(item, dict) for item in parsed)
        and any(("release_id" in item or "purchase_date" in item) for item in parsed)
    ):
        return {"matches": parsed, "unmatched": []}
    return None


def _try_parse_json_obj(candidate: str) -> dict[str, Any] | None:
    if not candidate:
        return None

    for strict in (True, False):
        try:
            coerced = _coerce_json_object(json.loads(candidate, strict=strict))
            if coerced is not None:
                return coerced
        except json.JSONDecodeError:
            pass

    cleaned = _TRAILING_COMMA_RE.sub(r"\1", candidate)
    if cleaned != candidate:
        try:
            coerced = _coerce_json_object(json.loads(cleaned, strict=False))
            if coerced is not None:
                return coerced
        except json.JSONDecodeError:
            pass

    decoder = json.JSONDecoder(strict=False)
    for source in (candidate, cleaned) if cleaned != candidate else (candidate,):
        brace_idx = source.find("{")
        if brace_idx == -1:
            continue
        try:
            parsed, _end = decoder.raw_decode(source, brace_idx)
        except json.JSONDecodeError:
            continue
        coerced = _coerce_json_object(parsed)
        if coerced is not None:
            return coerced

    return None


def extract_json_object(raw_text: str) -> dict[str, Any]:
    """Parse a JSON object from model output, tolerating fences and minor quirks."""
    text = (raw_text or "").strip()
    if not text:
        raise LLMError("LLM returned an empty response")

    candidates: list[str] = [m.group(1).strip() for m in _CODE_FENCE_RE.finditer(text)]
    candidates.append(text)

    start = text.find("{")
    end = text.rfind("}")
    if start != -1 and end > start:
        candidates.append(text[start : end + 1])

    for candidate in candidates:
        parsed = _try_parse_json_obj(candidate)
        if parsed is not None:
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

    async def _post_completion(
        self,
        url: str,
        payload: dict[str, Any],
        headers: dict[str, str],
    ) -> httpx.Response:
        try:
            async with httpx.AsyncClient(
                timeout=self.timeout_seconds,
                transport=self._transport,
            ) as client:
                return await client.post(url, json=payload, headers=headers)
        except httpx.TimeoutException as exc:
            raise LLMError(f"LLM request timed out after {self.timeout_seconds:g}s") from exc
        except httpx.RequestError as exc:
            raise LLMError(f"LLM request failed: {exc.__class__.__name__}") from exc

    async def ping(self, *, model: str | None = None) -> str:
        """Send a minimal low-token chat completion to verify live provider connectivity."""
        if not self.api_key:
            raise LLMNotConfiguredError(LLM_NOT_CONFIGURED_DETAIL)

        target_model = (model or self.default_model).strip()
        payload: dict[str, Any] = {
            "model": target_model,
            "messages": [{"role": "user", "content": "Reply with OK."}],
            "temperature": 0.0,
            "max_tokens": 8,
        }
        headers = {
            "Authorization": f"Bearer {self.api_key}",
            "Content-Type": "application/json",
            "X-Title": self.app_title,
        }

        url = f"{self.base_url}/chat/completions"
        resp = await self._post_completion(url, payload, headers)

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
        if not isinstance(choices, list) or not choices or not isinstance(choices[0], dict):
            raise LLMError("LLM API returned no completion choices")

        return str(data.get("model") or target_model).strip() or target_model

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
        if not self.api_key:
            raise LLMNotConfiguredError(LLM_NOT_CONFIGURED_DETAIL)

        target_model = (model or self.default_model).strip()
        response_format: dict[str, Any] = (
            {"type": "json_schema", "json_schema": json_schema}
            if json_schema is not None
            else {"type": "json_object"}
        )
        payload: dict[str, Any] = {
            "model": target_model,
            "messages": messages,
            "temperature": temperature,
            "max_tokens": max_tokens,
            "response_format": response_format,
        }
        if plugins:
            payload["plugins"] = plugins
        headers = {
            "Authorization": f"Bearer {self.api_key}",
            "Content-Type": "application/json",
            "X-Title": self.app_title,
        }

        url = f"{self.base_url}/chat/completions"
        resp = await self._post_completion(url, payload, headers)

        if resp.status_code == 400 and json_schema is not None:
            logger.warning(
                "LLM model %s rejected json_schema with HTTP 400 (%s); retrying with json_object",
                target_model,
                _extract_error_detail(resp),
            )
            fallback_payload = {**payload, "response_format": {"type": "json_object"}}
            resp = await self._post_completion(url, fallback_payload, headers)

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
        if not isinstance(choices, list) or not choices or not isinstance(choices[0], dict):
            raise LLMError("LLM API returned no completion choices")

        choice0 = choices[0]
        finish_reason = choice0.get("finish_reason")
        native_finish_reason = choice0.get("native_finish_reason")
        message = choice0.get("message") if isinstance(choice0.get("message"), dict) else {}
        refusal = message.get("refusal")
        content = message.get("content")

        if isinstance(content, list):
            text_parts = [
                str(part.get("text") or "")
                for part in content
                if isinstance(part, dict) and part.get("type") in (None, "text")
            ]
            raw_text = "\n".join(text_parts)
        elif isinstance(content, str):
            raw_text = content
        elif refusal:
            raise LLMError(f"LLM refused request: {str(refusal)[:200]}")
        else:
            raise LLMError("LLM completion message had no text content")

        if not raw_text.strip() and refusal:
            raise LLMError(f"LLM refused request: {str(refusal)[:200]}")

        raw_usage = data.get("usage") if isinstance(data.get("usage"), dict) else {}
        usage: dict[str, Any] = {
            "model": str(data.get("model") or target_model),
            "prompt_tokens": _optional_int(raw_usage.get("prompt_tokens")),
            "completion_tokens": _optional_int(raw_usage.get("completion_tokens")),
            "total_tokens": _optional_int(raw_usage.get("total_tokens")),
            "cost_usd": _optional_float(raw_usage.get("cost")),
        }

        try:
            parsed = extract_json_object(raw_text)
        except LLMError:
            logger.warning(
                "LLM JSON parse failed: model=%s finish_reason=%s native_finish_reason=%s "
                "len=%d usage=%s head=%r tail=%r",
                usage["model"],
                finish_reason,
                native_finish_reason,
                len(raw_text),
                usage,
                raw_text[:300],
                raw_text[-200:],
            )
            if finish_reason == "length" or native_finish_reason == "MAX_TOKENS":
                raise LLMError(
                    "LLM response was truncated before finishing JSON "
                    "(try cropping the screenshot to fewer orders)."
                )
            raise

        return parsed, usage
