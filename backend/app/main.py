from __future__ import annotations

import hmac
import logging
from contextlib import asynccontextmanager
from pathlib import Path
from typing import AsyncIterator

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles

from app.auth import (
    CSRF_HEADER_NAME,
    MUTATING_METHODS,
    LoginRateLimiter,
    authenticate_request,
    resolve_session_secret,
    validate_csrf_origin,
)
from app.config import Settings, load_settings
from app.db import VinylStore
from app.routers import (
    auth,
    collection,
    covers,
    health,
    llm,
    plex,
    previews,
    purchases,
    series,
    stats,
    sync,
    wantlist,
)
from app.services.cover_service import CoverService
from app.services.discogs_client import DiscogsClient
from app.services.importer import import_legacy_json_dir
from app.services.llm_client import LLMClient
from app.services.media_art import MediaArtService
from app.services.musicbrainz_artists import MusicBrainzArtistService
from app.services.notifier import NotifierService
from app.services.plex_service import PlexService
from app.services.preview_service import PreviewService
from app.services.showcase_exporter import ShowcaseExporter
from app.services.sync_service import SyncService
from app.services.triage_queue import TriageQueueService
from app.services.wantlist_monitor import WantlistMonitorService

logger = logging.getLogger(__name__)


class ImmutableStaticFiles(StaticFiles):
    async def get_response(self, path: str, scope) -> Response:
        response = await super().get_response(path, scope)
        if response.status_code in (200, 304):
            response.headers.setdefault(
                "Cache-Control", "public, max-age=31536000, immutable"
            )
        return response


def create_app(
    settings: Settings | None = None,
    *,
    store: VinylStore | None = None,
    discogs_client: DiscogsClient | None = None,
    llm_client: LLMClient | None = None,
    triage_queue: TriageQueueService | None = None,
    notifier_service: NotifierService | None = None,
) -> FastAPI:
    resolved_settings = settings or load_settings()
    resolved_store = store or VinylStore(resolved_settings.db_path)
    resolved_client = discogs_client or DiscogsClient(
        resolved_settings.discogs_token,
        base_url=resolved_settings.discogs_api_base,
        user_agent=resolved_settings.discogs_user_agent,
    )
    resolved_showcase = ShowcaseExporter(
        resolved_store,
        covers_dir=resolved_settings.data_dir / "covers",
        dist_dir=resolved_settings.showcase_dist_dir,
        export_dir=resolved_settings.showcase_export_dir,
        title=resolved_settings.showcase_title,
        github_url=resolved_settings.showcase_github_url,
        public_url=resolved_settings.showcase_public_url,
    )
    resolved_llm = llm_client or LLMClient(
        resolved_settings.llm_api_key,
        base_url=resolved_settings.llm_base_url,
        default_model=resolved_settings.llm_model,
        timeout_seconds=resolved_settings.llm_timeout_seconds,
    )
    resolved_previews = PreviewService(
        resolved_store,
        llm_client=resolved_llm,
        on_previews_changed=resolved_showcase.schedule_export,
    )
    resolved_plex = PlexService(resolved_store, on_links_changed=resolved_showcase.schedule_export)
    resolved_media_art = MediaArtService(
        resolved_store,
        resolved_client,
        media_dir=resolved_settings.data_dir / "covers" / "media",
        llm_client=resolved_llm,
        user_agent=resolved_settings.discogs_user_agent,
        on_art_changed=resolved_showcase.schedule_export,
    )

    def on_collection_changed() -> None:
        resolved_showcase.schedule_export()
        resolved_plex.start_match()
        if resolved_settings.enable_scheduler:
            resolved_media_art.start_backfill()

    resolved_sync = SyncService(
        resolved_store,
        resolved_client,
        username=resolved_settings.discogs_username,
        timezone_name=resolved_settings.timezone_name,
        enable_scheduler=resolved_settings.enable_scheduler,
        on_collection_changed=on_collection_changed,
        musicbrainz_artists=(
            MusicBrainzArtistService(
                resolved_store, api_base=resolved_settings.musicbrainz_api_base
            )
            if resolved_settings.musicbrainz_api_base
            else None
        ),
    )
    resolved_notifier = notifier_service or NotifierService(
        resolved_store,
        resolved_settings,
        covers_dir=resolved_settings.data_dir / "covers",
    )
    resolved_monitor = WantlistMonitorService(
        resolved_store,
        resolved_client,
        resolved_sync,
        enable_scheduler=resolved_settings.enable_scheduler,
        notifier_service=resolved_notifier,
    )
    resolved_sync.wantlist_monitor = resolved_monitor
    resolved_covers = CoverService(
        resolved_store,
        resolved_client,
        covers_dir=resolved_settings.data_dir / "covers",
        user_agent=resolved_settings.discogs_user_agent,
    )
    resolved_triage_queue = triage_queue or TriageQueueService(
        resolved_store,
        resolved_llm,
        receipts_dir=resolved_settings.data_dir / "receipts",
    )

    @asynccontextmanager
    async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
        resolved_store.fail_interrupted_sync_runs()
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
        resolved_triage_queue.start()
        if resolved_showcase.enabled:
            try:
                await resolved_showcase.export_async()
            except Exception:
                logger.exception("Initial static showcase export failed")
        if resolved_settings.enable_scheduler:
            resolved_media_art.start_backfill()
            resolved_notifier.start()
        try:
            yield
        finally:
            await resolved_media_art.stop()
            await resolved_plex.stop()
            await resolved_previews.stop()
            await resolved_showcase.stop()
            await resolved_triage_queue.stop()
            await resolved_monitor.stop()
            await resolved_notifier.stop()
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
    app.state.notifier_service = resolved_notifier
    app.state.cover_service = resolved_covers
    app.state.llm_client = resolved_llm
    app.state.triage_queue = resolved_triage_queue
    app.state.showcase_exporter = resolved_showcase
    app.state.preview_service = resolved_previews
    app.state.plex_service = resolved_plex
    app.state.media_art_service = resolved_media_art
    app.state.session_secret = resolve_session_secret(resolved_settings)
    app.state.login_rate_limiter = LoginRateLimiter()

    public_api_paths = frozenset({"/api/health", "/api/auth/status"})
    auth_exempt_paths = frozenset(
        {"/api/health", "/api/auth/status", "/api/auth/login", "/api/auth/logout"}
    )
    read_only_exempt_paths = frozenset({"/api/auth/login", "/api/auth/logout"})

    @app.middleware("http")
    async def security_middleware(request: Request, call_next):
        path = request.url.path
        if not path.startswith("/api/") and path != "/api":
            return await call_next(request)

        if request.method == "GET" and path in public_api_paths:
            return await call_next(request)

        settings_obj: Settings = app.state.settings
        authenticated, username, auth_method, csrf_token = authenticate_request(
            request, settings_obj, app.state.session_secret
        )
        request.state.authenticated = authenticated
        request.state.auth_username = username
        request.state.auth_method = auth_method
        request.state.csrf_token = csrf_token

        if settings_obj.auth_enabled and path not in auth_exempt_paths and not authenticated:
            return JSONResponse(status_code=401, content={"detail": "Authentication required"})

        if request.method in MUTATING_METHODS:
            if auth_method != "bearer":
                origin_error = validate_csrf_origin(request, settings_obj.csrf_trusted_origins)
                if origin_error:
                    return JSONResponse(status_code=403, content={"detail": origin_error})

                if auth_method == "session" and path != "/api/auth/login":
                    provided_csrf = request.headers.get(CSRF_HEADER_NAME) or ""
                    if not csrf_token or not hmac.compare_digest(
                        provided_csrf.encode("utf-8"),
                        csrf_token.encode("utf-8"),
                    ):
                        return JSONResponse(
                            status_code=403,
                            content={"detail": "Invalid or missing CSRF token"},
                        )

            if settings_obj.read_only and path not in read_only_exempt_paths:
                return JSONResponse(
                    status_code=403,
                    content={"detail": "Dashboard is running in read-only mode"},
                )

        return await call_next(request)

    app.add_middleware(GZipMiddleware, minimum_size=500)

    app.include_router(auth.router, prefix="/api")
    app.include_router(health.router, prefix="/api")
    app.include_router(llm.router, prefix="/api")
    app.include_router(collection.router, prefix="/api")
    app.include_router(previews.router, prefix="/api")
    app.include_router(plex.router, prefix="/api")
    app.include_router(series.router, prefix="/api")
    app.include_router(covers.router, prefix="/api")
    app.include_router(stats.router, prefix="/api")
    app.include_router(purchases.router, prefix="/api")
    app.include_router(wantlist.router, prefix="/api")
    app.include_router(sync.router, prefix="/api")

    static_dir: Path = resolved_settings.static_dir
    index_file = static_dir / "index.html"
    assets_dir = static_dir / "assets"

    if assets_dir.is_dir():
        app.mount("/assets", ImmutableStaticFiles(directory=str(assets_dir)), name="assets")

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
            return FileResponse(
                str(index_file),
                headers={"Cache-Control": "no-cache, no-store, must-revalidate"},
            )

    return app


app = create_app()
