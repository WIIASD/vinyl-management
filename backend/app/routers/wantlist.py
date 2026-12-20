from __future__ import annotations

from fastapi import APIRouter, HTTPException, Request, Response

from app.models import WantlistItem
from app.services.discogs_client import DiscogsError

router = APIRouter(prefix="/wantlist", tags=["wantlist"])


@router.get("", response_model=list[WantlistItem])
async def list_wantlist(request: Request) -> list[WantlistItem]:
    return [WantlistItem(**w) for w in request.app.state.store.list_wantlist()]


@router.delete("/{release_id}", status_code=204)
async def delete_wantlist_item(release_id: int, request: Request) -> Response:
    store = request.app.state.store
    client = request.app.state.discogs_client
    sync_service = request.app.state.sync_service

    if not client.is_configured:
        raise HTTPException(status_code=503, detail="Discogs token is not configured")

    try:
        username = await sync_service.resolve_username()
        await client.delete_wantlist_item(username, release_id)
    except DiscogsError as exc:
        status = 502 if exc.status_code is None or exc.status_code >= 500 else exc.status_code
        raise HTTPException(status_code=status, detail=str(exc)) from exc

    store.delete_wantlist_item(release_id)
    return Response(status_code=204)
