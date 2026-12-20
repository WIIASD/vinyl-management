from __future__ import annotations

import logging
from contextlib import asynccontextmanager
from pathlib import Path
from typing import AsyncIterator

from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from app.config import Settings, load_settings
from app.db import VinylStore
from app.routers import collection, covers, health, purchases, stats, sync, wantlist
from app.services.cover_service import CoverService
from app.services.discogs_client import DiscogsClient
from app.services.importer import import_legacy_json_dir
from app.services.sync_service import SyncService
from app.services.wantlist_monitor import WantlistMonitorService

logger = logging.getLogger(__name__)


def create_app(
    settings: Settings | None = None,
    *,
    store: VinylStore | None = None,
    discogs_client: DiscogsClient | None = None,
) -> FastAPI:
    resolved_settings = settings or load_settings()
    resolved_store = store or VinylStore(resolved_settings.db_path)
    resolved_client = discogs_client or DiscogsClient(
        resolved_settings.discogs_token,
        base_url=resolved_settings.discogs_api_base,
        user_agent=resolved_settings.discogs_user_agent,
    )
    resolved_sync = SyncService(
        resolved_store,
        resolved_client,
        username=resolved_settings.discogs_username,
        timezone_name=resolved_settings.timezone_name,
        enable_scheduler=resolved_settings.enable_scheduler,
    )
    resolved_monitor = WantlistMonitorService(
        resolved_store,
        resolved_client,
        resolved_sync,
        enable_scheduler=resolved_settings.enable_scheduler,
    )
    resolved_sync.wantlist_monitor = resolved_monitor
    resolved_covers = CoverService(
        resolved_store,
        resolved_client,
        covers_dir=resolved_settings.data_dir / "covers",
        user_agent=resolved_settings.discogs_user_agent,
    )

    @asynccontextmanager
    async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
        if (
            resolved_settings.legacy_vinyl_dir is not None
            and resolved_settings.legacy_vinyl_dir.is_dir()
            and resolved_store.count_releases() == 0
        ):
            logger.info(
                "Auto-importing legacy JSON/JSONL data from %s", resolved_settings.legacy_vinyl_dir
            )
            import_legacy_json_dir(resolved_store, resolved_settings.legacy_vinyl_dir)
        resolved_sync.start_scheduler()
        resolved_monitor.start()
        try:
            yield
        finally:
            await resolved_monitor.stop()
            await resolved_sync.stop_scheduler()

    app = FastAPI(
        title="Vinyl Dashboard API",
        version="0.1.0",
        description=(
            "Self-contained Discogs vinyl collection dashboard, "
            "purchase ledger, and market tracker."
        ),
        lifespan=lifespan,
    )
    app.state.settings = resolved_settings
    app.state.store = resolved_store
    app.state.discogs_client = resolved_client
    app.state.sync_service = resolved_sync
    app.state.wantlist_monitor = resolved_monitor
    app.state.cover_service = resolved_covers

    app.include_router(health.router, prefix="/api")
    app.include_router(collection.router, prefix="/api")
    app.include_router(covers.router, prefix="/api")
    app.include_router(stats.router, prefix="/api")
    app.include_router(purchases.router, prefix="/api")
    app.include_router(wantlist.router, prefix="/api")
    app.include_router(sync.router, prefix="/api")

    static_dir: Path = resolved_settings.static_dir
    index_file = static_dir / "index.html"
    assets_dir = static_dir / "assets"

    if assets_dir.is_dir():
        app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="assets")

    if index_file.is_file():
        resolved_static = static_dir.resolve()

        @app.get("/{full_path:path}", include_in_schema=False)
        async def serve_spa(full_path: str) -> FileResponse:
            if full_path == "api" or full_path.startswith("api/"):
                raise HTTPException(status_code=404, detail="Not found")
            if full_path:
                candidate = (static_dir / full_path).resolve()
                try:
                    candidate.relative_to(resolved_static)
                except ValueError as exc:
                    raise HTTPException(status_code=404, detail="Not found") from exc
                if candidate.is_file():
                    return FileResponse(str(candidate))
            return FileResponse(str(index_file))

    return app


app = create_app()
