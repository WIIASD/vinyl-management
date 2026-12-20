from __future__ import annotations

from fastapi import APIRouter, Query, Request

from app.models import PortfolioStats
from app.services.valuation import compute_portfolio_stats

router = APIRouter(prefix="/stats", tags=["stats"])


@router.get("", response_model=PortfolioStats)
async def get_stats(
    request: Request,
    limit: int = Query(default=10, ge=1, le=50),
) -> PortfolioStats:
    store = request.app.state.store
    floor = float(store.get_settings().get("price_floor_usd", 2.0))
    stats = compute_portfolio_stats(
        releases=store.list_releases(),
        purchases_by_rid=store.list_purchases(),
        last_known_prices=store.get_last_known_prices(floor=floor),
        price_snapshots=store.list_price_snapshots(),
        portfolio_snapshots=store.list_portfolio_snapshots(),
        preorders=store.list_preorders(),
        unassigned=store.list_unassigned(),
        floor=floor,
        limit=limit,
        cover_overrides=store.list_cover_overrides(),
    )
    return PortfolioStats(**stats)
