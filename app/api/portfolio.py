"""Portfolio API."""

from http import HTTPStatus

from fastapi import APIRouter, Depends, HTTPException

from app.config import get_effective_settings
from app.constants.security import Permission
from app.core.market.errors import LongbridgeUnavailableError
from app.core.security import CurrentUser, require_permissions
from app.deps import get_portfolio_service
from app.schemas.common import StatusResponse
from app.schemas.portfolio import (
    PortfolioItem,
    PortfolioItemCreate,
    PortfolioItemUpdate,
    PortfolioListResponse,
    PortfolioMarket,
    PortfolioSearchResponse,
    PortfolioSearchResult,
    PortfolioSellRequest,
    PortfolioSellResponse,
    PortfolioSettings,
    PortfolioSettingsUpdate,
    PortfolioTransactionListResponse,
)

router = APIRouter()

# 持仓读取会同步访问 SQLite 和 Longbridge；使用同步 handler 让 FastAPI
# 在线程池执行整个请求，避免等待报价时占住事件循环。


@router.get("", response_model=PortfolioListResponse)
def list_portfolio(
    market: PortfolioMarket = "US",
    current_user: CurrentUser = Depends(require_permissions(Permission.PORTFOLIO_READ)),
) -> PortfolioListResponse:
    """List portfolio holdings for one market."""
    service = get_portfolio_service()
    return PortfolioListResponse.model_validate(
        service.list_items(
            market, user_id=current_user.id, settings=get_effective_settings(current_user.id)
        )
    )


@router.post("", response_model=PortfolioItem)
def add_portfolio_item(
    item: PortfolioItemCreate,
    current_user: CurrentUser = Depends(require_permissions(Permission.PORTFOLIO_WRITE)),
) -> PortfolioItem:
    """Add or update one holding by symbol."""
    service = get_portfolio_service()
    try:
        return PortfolioItem.model_validate(service.add_item(item, user_id=current_user.id))
    except ValueError as exc:
        raise HTTPException(status_code=HTTPStatus.BAD_REQUEST, detail=str(exc)) from exc


@router.get("/search", response_model=PortfolioSearchResponse)
def search_portfolio_symbols(
    q: str,
    market: PortfolioMarket = "US",
    limit: int = 10,
    current_user: CurrentUser = Depends(require_permissions(Permission.PORTFOLIO_READ)),
) -> PortfolioSearchResponse:
    """Search US or A-share symbols through Longbridge."""
    service = get_portfolio_service()
    try:
        results = [
            PortfolioSearchResult.model_validate(item)
            for item in service.search(
                q, market, limit, settings=get_effective_settings(current_user.id)
            )
        ]
    except LongbridgeUnavailableError as exc:
        raise HTTPException(status_code=HTTPStatus.SERVICE_UNAVAILABLE, detail=str(exc)) from exc
    return PortfolioSearchResponse(results=results, total=len(results))


@router.put("/settings/{market}", response_model=PortfolioSettings)
def update_portfolio_settings(
    market: PortfolioMarket,
    body: PortfolioSettingsUpdate,
    current_user: CurrentUser = Depends(require_permissions(Permission.PORTFOLIO_WRITE)),
) -> PortfolioSettings:
    """Update capital denominator for one market."""
    service = get_portfolio_service()
    try:
        return PortfolioSettings.model_validate(
            service.save_settings(market, body.total_capital, user_id=current_user.id)
        )
    except ValueError as exc:
        raise HTTPException(status_code=HTTPStatus.BAD_REQUEST, detail=str(exc)) from exc


@router.get("/transactions", response_model=PortfolioTransactionListResponse)
def list_portfolio_transactions(
    market: PortfolioMarket = "US",
    limit: int = 100,
    current_user: CurrentUser = Depends(require_permissions(Permission.PORTFOLIO_READ)),
) -> PortfolioTransactionListResponse:
    """List local portfolio transaction history."""
    service = get_portfolio_service()
    return PortfolioTransactionListResponse.model_validate(
        service.list_transactions(
            market,
            user_id=current_user.id,
            limit=limit,
            settings=get_effective_settings(current_user.id),
        )
    )


@router.post("/{item_id}/sell", response_model=PortfolioSellResponse)
def sell_portfolio_item(
    item_id: int,
    body: PortfolioSellRequest,
    current_user: CurrentUser = Depends(require_permissions(Permission.PORTFOLIO_WRITE)),
) -> PortfolioSellResponse:
    """Sell shares locally at a user-specified execution price."""
    service = get_portfolio_service()
    try:
        return PortfolioSellResponse.model_validate(
            service.sell_item(item_id, body, user_id=current_user.id)
        )
    except KeyError as exc:
        raise HTTPException(
            status_code=HTTPStatus.NOT_FOUND, detail="Portfolio item not found"
        ) from exc
    except ValueError as exc:
        raise HTTPException(status_code=HTTPStatus.BAD_REQUEST, detail=str(exc)) from exc


@router.patch("/{item_id}", response_model=PortfolioItem)
def update_portfolio_item(
    item_id: int,
    item: PortfolioItemUpdate,
    current_user: CurrentUser = Depends(require_permissions(Permission.PORTFOLIO_WRITE)),
) -> PortfolioItem:
    """Update one holding."""
    service = get_portfolio_service()
    try:
        return PortfolioItem.model_validate(
            service.update_item(item_id, item, user_id=current_user.id)
        )
    except KeyError as exc:
        raise HTTPException(
            status_code=HTTPStatus.NOT_FOUND, detail="Portfolio item not found"
        ) from exc
    except ValueError as exc:
        raise HTTPException(status_code=HTTPStatus.BAD_REQUEST, detail=str(exc)) from exc


@router.delete("/{item_id}")
def delete_portfolio_item(
    item_id: int,
    current_user: CurrentUser = Depends(require_permissions(Permission.PORTFOLIO_WRITE)),
) -> StatusResponse:
    """Delete one holding."""
    service = get_portfolio_service()
    try:
        service.delete_item(item_id, user_id=current_user.id)
    except KeyError as exc:
        raise HTTPException(
            status_code=HTTPStatus.NOT_FOUND, detail="Portfolio item not found"
        ) from exc
    return StatusResponse()
