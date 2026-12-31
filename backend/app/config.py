from __future__ import annotations

import os
import re
from dataclasses import dataclass
from pathlib import Path

_DISCORD_THREAD_ID_RE = re.compile(r"^\d{1,22}$")


def _read_env_file(path: Path) -> dict[str, str]:
    values: dict[str, str] = {}
    if not path.is_file():
        return values
    with path.open("r", encoding="utf-8") as f:
        for raw_line in f:
            line = raw_line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, val = line.split("=", 1)
            key = key.strip()
            if key.startswith("export "):
                key = key[7:].strip()
            val = val.strip()
            if len(val) >= 2 and ((val[0] == val[-1] == '"') or (val[0] == val[-1] == "'")):
                val = val[1:-1]
            values[key] = val
    return values


def _parse_bool(raw: str | None, default: bool) -> bool:
    if raw is None or raw == "":
        return default
    return raw.strip().lower() in {"1", "true", "yes", "on"}


def _parse_optional_bool(raw: str | None) -> bool | None:
    if raw is None or not raw.strip():
        return None
    lower = raw.strip().lower()
    if lower in {"1", "true", "yes", "on"}:
        return True
    if lower in {"0", "false", "no", "off"}:
        return False
    return None


def _parse_positive_int(raw: str | None, default: int) -> int:
    if raw is None or not raw.strip():
        return default
    try:
        value = int(raw.strip())
    except ValueError:
        return default
    return value if value > 0 else default


def _parse_optional_positive_int(raw: str | None) -> int | None:
    if raw is None or not raw.strip():
        return None
    try:
        value = int(raw.strip())
    except ValueError:
        return None
    return value if value > 0 else None


def _parse_optional_discord_thread_id(raw: str | None) -> str | None:
    if raw is None:
        return None
    cleaned = raw.strip()
    if not cleaned or not _DISCORD_THREAD_ID_RE.match(cleaned):
        return None
    return cleaned


def _parse_positive_float(raw: str | None, default: float) -> float:
    if raw is None or not raw.strip():
        return default
    try:
        value = float(raw.strip())
    except ValueError:
        return default
    return value if value > 0 else default


def _clean_secret(raw: str | None) -> str | None:
    if raw is None:
        return None
    cleaned = raw.strip()
    return cleaned or None


def _sanitize_http_url(raw: str | None) -> str | None:
    if raw is None:
        return None
    cleaned = raw.strip()
    if cleaned.startswith(("https://", "http://")):
        return cleaned
    return None


def _parse_origins(raw: str | None) -> tuple[str, ...]:
    if not raw:
        return ()
    from urllib.parse import urlsplit

    origins: list[str] = []
    for item in raw.split(","):
        candidate = item.strip()
        if not candidate:
            continue
        parts = urlsplit(candidate)
        scheme = parts.scheme.lower()
        if scheme not in ("http", "https") or not parts.hostname:
            continue
        host = parts.hostname.lower()
        if ":" in host and not host.startswith("["):
            host = f"[{host}]"
        try:
            port = parts.port
        except ValueError:
            continue
        if port is None or (scheme == "http" and port == 80) or (scheme == "https" and port == 443):
            normalized = f"{scheme}://{host}"
        else:
            normalized = f"{scheme}://{host}:{port}"
        if normalized not in origins:
            origins.append(normalized)
    return tuple(origins)


@dataclass
class Settings:
    data_dir: Path
    db_path: Path
    static_dir: Path
    discogs_token: str | None
    discogs_username: str | None
    discogs_env_file: Path | None
    legacy_vinyl_dir: Path | None
    enable_scheduler: bool
    discogs_api_base: str = "https://api.discogs.com"
    discogs_user_agent: str = "VinylManagement/1.0"
    # Empty turns MusicBrainz artist lookups off; load_settings() defaults to MusicBrainz.
    musicbrainz_api_base: str = ""
    timezone_name: str = "UTC"
    auth_env_file: Path | None = None
    auth_username: str = "admin"
    auth_password: str | None = None
    auth_password_hash: str | None = None
    auth_api_token: str | None = None
    auth_trusted_header: str | None = None
    auth_session_secret: str | None = None
    auth_session_ttl_seconds: int = 86400 * 7
    auth_cookie_secure: bool | None = None
    read_only: bool = False
    csrf_trusted_origins: tuple[str, ...] = ()
    llm_env_file: Path | None = None
    llm_api_key: str | None = None
    llm_key_source: str | None = None
    llm_base_url: str = "https://openrouter.ai/api/v1"
    llm_model: str = "google/gemini-2.5-flash-lite"
    llm_timeout_seconds: float = 45.0
    showcase_dist_dir: Path = Path("./showcase-dist")
    showcase_export_dir: Path | None = None
    showcase_title: str = "Vinyl Archive"
    showcase_github_url: str | None = None
    showcase_public_url: str | None = None
    telegram_env_file: Path | None = None
    telegram_bot_token: str | None = None
    telegram_chat_id: str | None = None
    telegram_thread_id: int | None = None
    telegram_api_base: str = "https://api.telegram.org"
    telegram_timeout_seconds: float = 10.0
    discord_env_file: Path | None = None
    discord_webhook_url: str | None = None
    discord_bot_token: str | None = None
    discord_channel_id: str | None = None
    discord_thread_id: str | None = None
    discord_api_base: str = "https://discord.com/api/v10"
    discord_gateway_url: str | None = None
    discord_timeout_seconds: float = 10.0
    app_public_url: str | None = None

    @property
    def telegram_bot_configured(self) -> bool:
        return bool(self.telegram_bot_token)

    @property
    def discord_webhook_configured(self) -> bool:
        return bool(self.discord_webhook_url)

    @property
    def discord_bot_configured(self) -> bool:
        return bool(self.discord_bot_token)

    @property
    def llm_configured(self) -> bool:
        return bool(self.llm_api_key)

    @property
    def auth_password_configured(self) -> bool:
        return bool(self.auth_password or self.auth_password_hash)

    @property
    def auth_enabled(self) -> bool:
        return bool(
            self.auth_password_configured or self.auth_api_token or self.auth_trusted_header
        )


def _first_val(key: str, file_values: dict[str, str]) -> str | None:
    env_val = os.environ.get(key)
    if env_val is not None and env_val.strip() != "":
        return env_val.strip()
    file_val = file_values.get(key)
    if file_val is not None and file_val.strip() != "":
        return file_val.strip()
    return None


def load_settings() -> Settings:
    data_dir = Path(os.environ.get("DATA_DIR", "./data"))
    db_path = Path(os.environ.get("DB_PATH", str(data_dir / "vinyl.db")))
    static_dir = Path(os.environ.get("STATIC_DIR", "./static"))

    env_file_raw = os.environ.get("DISCOGS_ENV_FILE", "").strip()
    discogs_env_file = Path(env_file_raw) if env_file_raw else None

    file_values: dict[str, str] = {}
    if discogs_env_file is not None:
        file_values = _read_env_file(discogs_env_file)

    token = (
        os.environ.get("DISCOGS_TOKEN", "").strip() or file_values.get("DISCOGS_TOKEN", "").strip()
    )
    discogs_token = token or None

    raw_username = (
        os.environ.get("DISCOGS_USERNAME", "").strip()
        or file_values.get("DISCOGS_USERNAME", "").strip()
    )
    discogs_username = raw_username or None

    discogs_api_base = (
        os.environ.get("DISCOGS_API_BASE", "").strip()
        or file_values.get("DISCOGS_API_BASE", "").strip()
        or "https://api.discogs.com"
    )
    # Set MUSICBRAINZ_API_BASE to an empty value to turn MusicBrainz artist lookups off.
    musicbrainz_api_base = os.environ.get(
        "MUSICBRAINZ_API_BASE", "https://musicbrainz.org/ws/2"
    ).strip()

    legacy_raw = os.environ.get("LEGACY_VINYL_DIR", "").strip()
    legacy_vinyl_dir = Path(legacy_raw) if legacy_raw else None

    enable_scheduler = _parse_bool(os.environ.get("ENABLE_SCHEDULER"), default=True)
    timezone_name = os.environ.get("TZ", "UTC").strip() or "UTC"

    auth_env_raw = os.environ.get("VINYL_AUTH_ENV_FILE", "").strip()
    auth_env_file = Path(auth_env_raw) if auth_env_raw else None
    auth_file_values = _read_env_file(auth_env_file) if auth_env_file is not None else {}

    auth_username = _first_val("VINYL_AUTH_USERNAME", auth_file_values) or "admin"
    auth_password = _clean_secret(_first_val("VINYL_AUTH_PASSWORD", auth_file_values))
    auth_password_hash = _clean_secret(_first_val("VINYL_AUTH_PASSWORD_HASH", auth_file_values))
    auth_api_token = _clean_secret(_first_val("VINYL_AUTH_TOKEN", auth_file_values))
    auth_trusted_header = _clean_secret(_first_val("VINYL_AUTH_TRUSTED_HEADER", auth_file_values))
    auth_session_secret = _clean_secret(_first_val("VINYL_AUTH_SESSION_SECRET", auth_file_values))
    auth_session_ttl_seconds = _parse_positive_int(
        _first_val("VINYL_AUTH_SESSION_TTL_SECONDS", auth_file_values),
        86400 * 7,
    )
    auth_cookie_secure = _parse_optional_bool(
        _first_val("VINYL_AUTH_COOKIE_SECURE", auth_file_values)
    )
    read_only = _parse_bool(_first_val("VINYL_READ_ONLY", auth_file_values), default=False)
    csrf_trusted_origins = _parse_origins(
        _first_val("VINYL_CSRF_TRUSTED_ORIGINS", auth_file_values)
    )

    llm_env_raw = os.environ.get("LLM_ENV_FILE", "").strip()
    llm_env_file = Path(llm_env_raw) if llm_env_raw else None
    llm_file_values = _read_env_file(llm_env_file) if llm_env_file is not None else {}

    llm_api_key: str | None = None
    llm_key_source: str | None = None
    env_llm_key = _clean_secret(os.environ.get("LLM_API_KEY"))
    file_llm_key = _clean_secret(llm_file_values.get("LLM_API_KEY"))
    env_openrouter_key = _clean_secret(os.environ.get("OPENROUTER_API_KEY"))
    file_openrouter_key = _clean_secret(llm_file_values.get("OPENROUTER_API_KEY"))
    if env_llm_key:
        llm_api_key = env_llm_key
        llm_key_source = "LLM_API_KEY"
    elif file_llm_key:
        llm_api_key = file_llm_key
        llm_key_source = "env_file"
    elif env_openrouter_key:
        llm_api_key = env_openrouter_key
        llm_key_source = "OPENROUTER_API_KEY"
    elif file_openrouter_key:
        llm_api_key = file_openrouter_key
        llm_key_source = "env_file"
    llm_base_url = (
        _first_val("LLM_BASE_URL", llm_file_values)
        or _first_val("OPENROUTER_API_URL", llm_file_values)
        or "https://openrouter.ai/api/v1"
    ).rstrip("/")
    llm_model = _first_val("LLM_MODEL", llm_file_values) or "google/gemini-2.5-flash-lite"
    llm_timeout_seconds = _parse_positive_float(
        _first_val("LLM_TIMEOUT_SECONDS", llm_file_values),
        45.0,
    )

    showcase_dist_dir = Path(os.environ.get("SHOWCASE_DIST_DIR", "./showcase-dist"))
    showcase_export_raw = os.environ.get("SHOWCASE_EXPORT_DIR", "").strip()
    showcase_export_dir = Path(showcase_export_raw) if showcase_export_raw else None
    showcase_title = os.environ.get("SHOWCASE_TITLE", "").strip() or "Vinyl Archive"
    showcase_github_url = _sanitize_http_url(os.environ.get("SHOWCASE_GITHUB_URL"))
    raw_showcase_public_url = _sanitize_http_url(os.environ.get("SHOWCASE_PUBLIC_URL"))
    showcase_public_url = raw_showcase_public_url.rstrip("/") if raw_showcase_public_url else None

    telegram_env_raw = os.environ.get("TELEGRAM_ENV_FILE", "").strip()
    telegram_env_file = Path(telegram_env_raw) if telegram_env_raw else None
    telegram_file_values = (
        _read_env_file(telegram_env_file) if telegram_env_file is not None else {}
    )

    telegram_bot_token = _clean_secret(_first_val("TELEGRAM_BOT_TOKEN", telegram_file_values))
    telegram_chat_id = _first_val("TELEGRAM_CHAT_ID", telegram_file_values)
    telegram_thread_id = _parse_optional_positive_int(
        _first_val("TELEGRAM_THREAD_ID", telegram_file_values)
    )
    raw_telegram_api_base = _sanitize_http_url(
        _first_val("TELEGRAM_API_BASE", telegram_file_values)
    )
    telegram_api_base = (
        raw_telegram_api_base.rstrip("/")
        if raw_telegram_api_base
        else "https://api.telegram.org"
    )
    telegram_timeout_seconds = _parse_positive_float(
        _first_val("TELEGRAM_TIMEOUT_SECONDS", telegram_file_values),
        10.0,
    )

    discord_env_raw = os.environ.get("DISCORD_ENV_FILE", "").strip()
    discord_env_file = Path(discord_env_raw) if discord_env_raw else None
    discord_file_values = (
        _read_env_file(discord_env_file) if discord_env_file is not None else {}
    )
    discord_webhook_url = _sanitize_http_url(
        _clean_secret(_first_val("DISCORD_WEBHOOK_URL", discord_file_values))
    )
    discord_bot_token = _clean_secret(_first_val("DISCORD_BOT_TOKEN", discord_file_values))
    discord_channel_id = _parse_optional_discord_thread_id(
        _first_val("DISCORD_CHANNEL_ID", discord_file_values)
    )
    discord_thread_id = _parse_optional_discord_thread_id(
        _first_val("DISCORD_THREAD_ID", discord_file_values)
    )
    raw_discord_api_base = _sanitize_http_url(
        _first_val("DISCORD_API_BASE", discord_file_values)
    )
    discord_api_base = (
        raw_discord_api_base.rstrip("/")
        if raw_discord_api_base
        else "https://discord.com/api/v10"
    )
    raw_discord_gateway_url = _first_val("DISCORD_GATEWAY_URL", discord_file_values)
    discord_gateway_url = (
        raw_discord_gateway_url.strip()
        if raw_discord_gateway_url and raw_discord_gateway_url.strip().startswith(("wss://", "ws://"))
        else None
    )
    discord_timeout_seconds = _parse_positive_float(
        _first_val("DISCORD_TIMEOUT_SECONDS", discord_file_values),
        10.0,
    )

    raw_app_public_url = _sanitize_http_url(
        _first_val("APP_PUBLIC_URL", telegram_file_values)
        or _first_val("APP_PUBLIC_URL", discord_file_values)
    )
    app_public_url = raw_app_public_url.rstrip("/") if raw_app_public_url else None

    return Settings(
        data_dir=data_dir,
        db_path=db_path,
        static_dir=static_dir,
        discogs_token=discogs_token,
        discogs_username=discogs_username,
        discogs_env_file=discogs_env_file,
        legacy_vinyl_dir=legacy_vinyl_dir,
        enable_scheduler=enable_scheduler,
        discogs_api_base=discogs_api_base,
        musicbrainz_api_base=musicbrainz_api_base,
        timezone_name=timezone_name,
        auth_env_file=auth_env_file,
        auth_username=auth_username,
        auth_password=auth_password,
        auth_password_hash=auth_password_hash,
        auth_api_token=auth_api_token,
        auth_trusted_header=auth_trusted_header,
        auth_session_secret=auth_session_secret,
        auth_session_ttl_seconds=auth_session_ttl_seconds,
        auth_cookie_secure=auth_cookie_secure,
        read_only=read_only,
        csrf_trusted_origins=csrf_trusted_origins,
        llm_env_file=llm_env_file,
        llm_api_key=llm_api_key,
        llm_key_source=llm_key_source,
        llm_base_url=llm_base_url,
        llm_model=llm_model,
        llm_timeout_seconds=llm_timeout_seconds,
        showcase_dist_dir=showcase_dist_dir,
        showcase_export_dir=showcase_export_dir,
        showcase_title=showcase_title,
        showcase_github_url=showcase_github_url,
        showcase_public_url=showcase_public_url,
        telegram_env_file=telegram_env_file,
        telegram_bot_token=telegram_bot_token,
        telegram_chat_id=telegram_chat_id,
        telegram_thread_id=telegram_thread_id,
        telegram_api_base=telegram_api_base,
        telegram_timeout_seconds=telegram_timeout_seconds,
        discord_env_file=discord_env_file,
        discord_webhook_url=discord_webhook_url,
        discord_bot_token=discord_bot_token,
        discord_channel_id=discord_channel_id,
        discord_thread_id=discord_thread_id,
        discord_api_base=discord_api_base,
        discord_gateway_url=discord_gateway_url,
        discord_timeout_seconds=discord_timeout_seconds,
        app_public_url=app_public_url,
    )
