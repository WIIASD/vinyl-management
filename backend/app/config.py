from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path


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
    timezone_name: str = "UTC"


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
        os.environ.get("DISCOGS_TOKEN", "").strip()
        or file_values.get("DISCOGS_TOKEN", "").strip()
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

    legacy_raw = os.environ.get("LEGACY_VINYL_DIR", "").strip()
    legacy_vinyl_dir = Path(legacy_raw) if legacy_raw else None

    enable_scheduler = _parse_bool(os.environ.get("ENABLE_SCHEDULER"), default=True)
    timezone_name = os.environ.get("TZ", "UTC").strip() or "UTC"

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
        timezone_name=timezone_name,
    )
