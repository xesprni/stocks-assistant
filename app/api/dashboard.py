"""Dashboard aggregate API."""

from functools import partial
from http import HTTPStatus
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from starlette.concurrency import run_in_threadpool

from app.config import get_effective_settings
from app.constants.market import MAX_METRICS_SYMBOL_LENGTH
from app.constants.security import Permission
from app.core.dashboard.service import DashboardService
from app.core.market.errors import LongbridgeUnavailableError
from app.core.security import CurrentUser, require_permissions
from app.deps import (
    get_fundamental_service,
    get_market_service,
    get_portfolio_service,
    get_watchlist_service,
)
from app.schemas.dashboard import (
    DashboardMarketModule,
    DashboardPortfolioModule,
    DashboardResponse,
    DashboardSymbolInsightsResponse,
    DashboardWatchlistModule,
    StockMetricsResponse,
)

router = APIRouter()
DashboardMode = Literal["bootstrap", "full"]


def _service() -> DashboardService:
    return DashboardService(
        market_service=get_market_service(),
        watchlist_service=get_watchlist_service(),
        portfolio_service=get_portfolio_service(),
    )


@router.get("", response_model=DashboardResponse)
async def get_dashboard(
    mode: DashboardMode = "full",
    current_user: CurrentUser = Depends(require_permissions(Permission.CONFIG_READ)),
) -> DashboardResponse:
    """Return Dashboard data while isolating failures by module."""
    payload = await run_in_threadpool(
        partial(
            _service().build,
            user=current_user,
            settings=get_effective_settings(current_user.id),
            mode=mode,
        )
    )
    return DashboardResponse.model_validate(payload)


@router.get("/market", response_model=DashboardMarketModule)
async def get_dashboard_market(
    current_user: CurrentUser = Depends(require_permissions(Permission.CONFIG_READ)),
) -> DashboardMarketModule:
    """Return only the Dashboard market module."""
    payload = await run_in_threadpool(
        partial(
            _service().market,
            user=current_user,
            settings=get_effective_settings(current_user.id),
            mode="full",
        )
    )
    return DashboardMarketModule.model_validate(payload)


@router.get("/watchlist", response_model=DashboardWatchlistModule)
async def get_dashboard_watchlist(
    current_user: CurrentUser = Depends(require_permissions(Permission.CONFIG_READ)),
) -> DashboardWatchlistModule:
    """Return only the Dashboard watchlist module."""
    payload = await run_in_threadpool(
        partial(
            _service().watchlist,
            user=current_user,
            settings=get_effective_settings(current_user.id),
            mode="full",
        )
    )
    return DashboardWatchlistModule.model_validate(payload)


@router.get("/portfolio", response_model=DashboardPortfolioModule)
async def get_dashboard_portfolio(
    current_user: CurrentUser = Depends(require_permissions(Permission.CONFIG_READ)),
) -> DashboardPortfolioModule:
    """Return only the Dashboard portfolio module."""
    payload = await run_in_threadpool(
        partial(
            _service().portfolio,
            user=current_user,
            settings=get_effective_settings(current_user.id),
            mode="full",
        )
    )
    return DashboardPortfolioModule.model_validate(payload)


@router.get("/symbol-metrics", response_model=StockMetricsResponse)
def get_dashboard_symbol_metrics(
    symbol: str = Query(min_length=1, max_length=MAX_METRICS_SYMBOL_LENGTH),
    current_user: CurrentUser = Depends(require_permissions(Permission.MARKET_READ)),
) -> StockMetricsResponse:
    """获取单个标的的常规时段行情、估值、股本与区间涨跌。"""
    try:
        return _service().symbol_metrics(
            symbol, user=current_user, settings=get_effective_settings(current_user.id)
        )
    except ValueError as exc:
        raise HTTPException(status_code=HTTPStatus.BAD_REQUEST, detail=str(exc)) from exc
    except LongbridgeUnavailableError as exc:
        raise HTTPException(status_code=HTTPStatus.SERVICE_UNAVAILABLE, detail=str(exc)) from exc


@router.get("/symbol-insights", response_model=DashboardSymbolInsightsResponse)
async def get_dashboard_symbol_insights(
    symbol: str,
    current_user: CurrentUser = Depends(require_permissions(Permission.FUNDAMENTALS_READ)),
) -> DashboardSymbolInsightsResponse:
    """Return Longbridge disclosures, company, dividends, ratings and action data for one symbol."""

    service = get_fundamental_service()
    try:
        payload = await run_in_threadpool(
            partial(
                service.get_security_insights,
                symbol=symbol,
                settings=get_effective_settings(current_user.id),
            )
        )
    except ValueError as exc:
        raise HTTPException(status_code=HTTPStatus.BAD_REQUEST, detail=str(exc)) from exc
    except LongbridgeUnavailableError as exc:
        raise HTTPException(status_code=HTTPStatus.SERVICE_UNAVAILABLE, detail=str(exc)) from exc
    return DashboardSymbolInsightsResponse.model_validate(payload)
