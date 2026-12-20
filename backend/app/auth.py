from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import secrets
import time
from collections import deque
from pathlib import Path
from urllib.parse import urlsplit

from fastapi import Request

from app.config import Settings

SESSION_COOKIE_NAME = "vinyl_session"
CSRF_COOKIE_NAME = "vinyl_csrf"
CSRF_HEADER_NAME = "X-CSRF-Token"
MUTATING_METHODS = frozenset({"POST", "PUT", "PATCH", "DELETE"})

_SESSION_SECRET_FILENAME = ".session_secret"
_DEFAULT_PBKDF2_ITERATIONS = 600_000


def _b64url_encode(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _b64url_decode(raw: str) -> bytes:
    padding = "=" * (-len(raw) % 4)
    return base64.urlsafe_b64decode((raw + padding).encode("ascii"))


def hash_password(password: str, iterations: int = _DEFAULT_PBKDF2_ITERATIONS) -> str:
    """Hash a password with PBKDF2-HMAC-SHA256 in a self-contained string format."""
    salt = secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, iterations)
    return f"pbkdf2_sha256${iterations}${salt.hex()}${digest.hex()}"


def verify_password(
    candidate: str,
    *,
    plain: str | None = None,
    password_hash: str | None = None,
) -> bool:
    """Verify a password against a PBKDF2 hash or plaintext value in constant time."""
    if password_hash:
        parts = password_hash.split("$")
        if len(parts) != 4 or parts[0] != "pbkdf2_sha256":
            return False
        try:
            iterations = int(parts[1])
            salt = bytes.fromhex(parts[2])
            expected = bytes.fromhex(parts[3])
        except ValueError:
            return False
        if iterations <= 0 or not salt or not expected:
            return False
        derived = hashlib.pbkdf2_hmac("sha256", candidate.encode("utf-8"), salt, iterations)
        return hmac.compare_digest(derived, expected)
    if plain is not None:
        return hmac.compare_digest(candidate.encode("utf-8"), plain.encode("utf-8"))
    return False


def resolve_session_secret(settings: Settings) -> str:
    """Return configured session secret, or persist/reuse a generated secret under data_dir."""
    if settings.auth_session_secret:
        return settings.auth_session_secret

    secret_path: Path = settings.data_dir / _SESSION_SECRET_FILENAME
    try:
        if secret_path.is_file():
            existing = secret_path.read_text(encoding="utf-8").strip()
            if existing:
                return existing
        settings.data_dir.mkdir(parents=True, exist_ok=True)
        generated = secrets.token_hex(32)
        secret_path.write_text(generated, encoding="utf-8")
        try:
            os.chmod(secret_path, 0o600)
        except OSError:
            pass
        return generated
    except OSError:
        return secrets.token_hex(32)


def create_session_token(
    username: str,
    secret: str,
    ttl_seconds: int,
) -> tuple[str, str]:
    """Create a signed session token and matching CSRF token."""
    csrf_token = secrets.token_urlsafe(32)
    payload = {
        "u": username,
        "exp": int(time.time()) + ttl_seconds,
        "csrf": csrf_token,
    }
    encoded_payload = _b64url_encode(
        json.dumps(payload, separators=(",", ":"), sort_keys=True).encode("utf-8")
    )
    signature = hmac.new(
        secret.encode("utf-8"), encoded_payload.encode("ascii"), hashlib.sha256
    ).digest()
    return f"{encoded_payload}.{_b64url_encode(signature)}", csrf_token


def verify_session_token(token: str, secret: str) -> dict[str, object] | None:
    """Verify a signed session token and return its payload if valid and unexpired."""
    if not token or "." not in token:
        return None
    parts = token.split(".")
    if len(parts) != 2:
        return None
    encoded_payload, encoded_sig = parts
    expected_sig = _b64url_encode(
        hmac.new(
            secret.encode("utf-8"), encoded_payload.encode("ascii"), hashlib.sha256
        ).digest()
    )
    if not hmac.compare_digest(encoded_sig, expected_sig):
        return None
    try:
        payload = json.loads(_b64url_decode(encoded_payload).decode("utf-8"))
    except (ValueError, UnicodeDecodeError):
        return None
    if not isinstance(payload, dict):
        return None
    exp = payload.get("exp")
    if not isinstance(exp, (int, float)) or exp <= time.time():
        return None
    if not isinstance(payload.get("u"), str) or not isinstance(payload.get("csrf"), str):
        return None
    return payload


class LoginRateLimiter:
    """In-memory sliding-window failed-login rate limiter keyed by client IP."""

    def __init__(self, max_attempts: int = 10, window_seconds: int = 300) -> None:
        self._max_attempts = max_attempts
        self._window_seconds = window_seconds
        self._failures: dict[str, deque[float]] = {}

    def _prune(self, key: str, now: float) -> deque[float]:
        bucket = self._failures.setdefault(key, deque())
        cutoff = now - self._window_seconds
        while bucket and bucket[0] <= cutoff:
            bucket.popleft()
        return bucket

    def is_limited(self, key: str) -> bool:
        bucket = self._prune(key, time.monotonic())
        return len(bucket) >= self._max_attempts

    def record_failure(self, key: str) -> None:
        bucket = self._prune(key, time.monotonic())
        bucket.append(time.monotonic())

    def reset(self, key: str) -> None:
        self._failures.pop(key, None)


def normalize_origin(raw: str | None) -> str | None:
    """Normalize an HTTP(S) origin string (scheme://host[:non-default-port])."""
    if not raw:
        return None
    candidate = raw.strip()
    if not candidate or candidate.lower() == "null":
        return None
    parts = urlsplit(candidate)
    scheme = parts.scheme.lower()
    if scheme not in ("http", "https") or not parts.hostname:
        return None
    host = parts.hostname.lower()
    if ":" in host and not host.startswith("["):
        host = f"[{host}]"
    try:
        port = parts.port
    except ValueError:
        return None
    if port is None or (scheme == "http" and port == 80) or (scheme == "https" and port == 443):
        return f"{scheme}://{host}"
    return f"{scheme}://{host}:{port}"


def _first_header_token(value: str | None) -> str | None:
    if not value:
        return None
    token = value.split(",", 1)[0].strip()
    return token or None


def expected_request_origin(request: Request) -> str | None:
    """Compute the expected request origin honoring reverse-proxy forwarding headers."""
    scheme = _first_header_token(request.headers.get("x-forwarded-proto")) or request.url.scheme
    host = _first_header_token(request.headers.get("x-forwarded-host")) or request.headers.get(
        "host"
    )
    if not host:
        return None
    return normalize_origin(f"{scheme}://{host}")


def is_secure_request(request: Request, setting: bool | None) -> bool:
    """Determine whether cookies should carry the Secure attribute."""
    if setting is not None:
        return setting
    scheme = _first_header_token(request.headers.get("x-forwarded-proto")) or request.url.scheme
    return scheme.lower() == "https"


def validate_csrf_origin(request: Request, trusted_origins: tuple[str, ...]) -> str | None:
    """Validate Sec-Fetch-Site, Origin, and Referer headers for state-mutating requests."""
    trusted = set(trusted_origins)
    expected = expected_request_origin(request)
    if expected:
        trusted.add(expected)

    raw_origin = request.headers.get("origin")
    normalized_origin = normalize_origin(raw_origin) if raw_origin is not None else None

    fetch_site = (request.headers.get("sec-fetch-site") or "").strip().lower()
    if fetch_site == "cross-site" and (
        normalized_origin is None or normalized_origin not in trusted
    ):
        return "Cross-site request blocked"

    if raw_origin is not None:
        if normalized_origin is None or normalized_origin not in trusted:
            return "CSRF origin mismatch"
        return None

    referer = request.headers.get("referer")
    if referer is not None:
        ref_origin = normalize_origin(referer)
        if ref_origin is None or ref_origin not in trusted:
            return "CSRF referer mismatch"

    return None


def get_client_ip(request: Request) -> str:
    forwarded_for = _first_header_token(request.headers.get("x-forwarded-for"))
    if forwarded_for:
        return forwarded_for
    if request.client and request.client.host:
        return request.client.host
    return "unknown"


def _extract_bearer_token(request: Request) -> str | None:
    auth_header = request.headers.get("authorization") or ""
    if not auth_header:
        return None
    parts = auth_header.split(None, 1)
    if len(parts) != 2 or parts[0].lower() != "bearer":
        return None
    token = parts[1].strip()
    return token or None


def authenticate_request(
    request: Request,
    settings: Settings,
    session_secret: str,
) -> tuple[bool, str | None, str | None, str | None]:
    """Authenticate an incoming request.

    Returns (authenticated, username, auth_method, csrf_token).
    """
    bearer = _extract_bearer_token(request)
    if bearer and settings.auth_api_token:
        if hmac.compare_digest(bearer.encode("utf-8"), settings.auth_api_token.encode("utf-8")):
            return True, "api-token", "bearer", None

    session_cookie = request.cookies.get(SESSION_COOKIE_NAME)
    if session_cookie and settings.auth_password_configured:
        payload = verify_session_token(session_cookie, session_secret)
        if payload is not None:
            return True, str(payload["u"]), "session", str(payload["csrf"])

    if settings.auth_trusted_header:
        header_val = (request.headers.get(settings.auth_trusted_header) or "").strip()
        if header_val:
            return True, header_val, "header", None

    return False, None, None, None
