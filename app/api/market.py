"""Market dashboard API — index quotes, watchlist quotes, and config."""

from datetime import date
from http import HTTPStatus
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query

from app.config import get_effective_settings
from app.constants.market import MARKET_VOLUME_SESSIONS, VolumeMarket
from app.constants.security import Permission
from app.core.market.config_repository import MarketConfigError
from app.core.market.errors import LongbridgeUnavailableError
from app.core.market.volume import MarketVolumeUnavailableError
from app.core.security import CurrentUser, require_permissions
from app.deps import get_market_service, get_market_volume_service, get_watchlist_service
from app.schemas.market import (
    CandlesticksResponse,
    CapitalFlowResponse,
    IntradayResponse,
    MarketDashboardConfig,
    MarketQuotesResponse,
    MarketTemperatureResponse,
    MarketTurnoverResponse,
    MarketVolumeResponse,
    QuoteItem,
)
from app.schemas.watchlist import WatchlistCategory

router = APIRouter()

# FastAPI 在线程池执行同步 service；共享行情连接通过 SDK 的异步接口等待网络。


@router.get("/volume", response_model=MarketVolumeResponse)
def get_market_volume(
    market: VolumeMarket,
    limit: int = Query(default=MARKET_VOLUME_SESSIONS, ge=1, le=MARKET_VOLUME_SESSIONS),
    _user: CurrentUser = Depends(require_permissions(Permission.MARKET_READ)),
) -> MarketVolumeResponse:
    """按市场返回最近已公布的日成交股数。"""
    try:
        return get_market_volume_service().get_history(market, limit)
    except MarketVolumeUnavailableError as exc:
        raise HTTPException(
            status_code=HTTPStatus.SERVICE_UNAVAILABLE, detail="Market volume source unavailable"
        ) from exc


@router.get("/turnover", response_model=MarketTurnoverResponse)
def get_market_turnover(
    market: VolumeMarket,
    limit: int = Query(default=MARKET_VOLUME_SESSIONS, ge=1, le=MARKET_VOLUME_SESSIONS),
    _user: CurrentUser = Depends(require_permissions(Permission.MARKET_READ)),
) -> MarketTurnoverResponse:
    """返回以各市场本币计价的每日总成交额。"""
    try:
        return get_market_volume_service().get_turnover(market, limit)
    except MarketVolumeUnavailableError as exc:
        raise HTTPException(
            status_code=HTTPStatus.SERVICE_UNAVAILABLE, detail="Market turnover source unavailable"
        ) from exc


@router.get("/config", response_model=MarketDashboardConfig)
def get_market_config(
    current_user: CurrentUser = Depends(require_permissions(Permission.MARKET_READ)),
) -> MarketDashboardConfig:
    """获取行情监控仪表盘配置。"""
    service = get_market_service()
    try:
        return MarketDashboardConfig.model_validate(service.get_config(user_id=current_user.id))
    except MarketConfigError as exc:
        raise HTTPException(status_code=HTTPStatus.SERVICE_UNAVAILABLE, detail=str(exc)) from exc


@router.put("/config", response_model=MarketDashboardConfig)
def update_market_config(
    config: MarketDashboardConfig,
    current_user: CurrentUser = Depends(require_permissions(Permission.MARKET_WRITE)),
) -> MarketDashboardConfig:
    """保存行情监控仪表盘配置。"""
    service = get_market_service()
    try:
        return MarketDashboardConfig.model_validate(
            service.save_config(config.model_dump(), user_id=current_user.id)
        )
    except MarketConfigError as exc:
        raise HTTPException(status_code=HTTPStatus.SERVICE_UNAVAILABLE, detail=str(exc)) from exc


@router.get("/index-quotes", response_model=MarketQuotesResponse)
def get_index_quotes(
    current_user: CurrentUser = Depends(require_permissions(Permission.MARKET_READ)),
) -> MarketQuotesResponse:
    """拉取所有启用指数的实时报价。"""
    service = get_market_service()
    try:
        quotes = [
            QuoteItem.model_validate(q)
            for q in service.get_index_quotes(
                user_id=current_user.id, settings=get_effective_settings(current_user.id)
            )
        ]
    except LongbridgeUnavailableError as exc:
        raise HTTPException(status_code=HTTPStatus.SERVICE_UNAVAILABLE, detail=str(exc)) from exc
    return MarketQuotesResponse(quotes=quotes, total=len(quotes))


@router.get("/stock-quotes", response_model=MarketQuotesResponse)
def get_stock_quotes(
    category: WatchlistCategory | None = None,
    current_user: CurrentUser = Depends(require_permissions(Permission.MARKET_READ)),
) -> MarketQuotesResponse:
    """拉取自选股列表的实时报价，可按市场分类过滤。"""
    market_svc = get_market_service()
    watchlist_svc = get_watchlist_service()
    try:
        items = watchlist_svc.list_items(category=category, user_id=current_user.id)
        raw = market_svc.get_watchlist_quotes(
            items, settings=get_effective_settings(current_user.id)
        )
        quotes = [QuoteItem.model_validate(q) for q in raw]
    except LongbridgeUnavailableError as exc:
        raise HTTPException(status_code=HTTPStatus.SERVICE_UNAVAILABLE, detail=str(exc)) from exc
    return MarketQuotesResponse(quotes=quotes, total=len(quotes))


@router.get("/candlesticks", response_model=CandlesticksResponse)
def get_candlesticks(
    symbol: str,
    period: str = "1D",
    count: int = 200,
    current_user: CurrentUser = Depends(require_permissions(Permission.MARKET_READ)),
) -> CandlesticksResponse:
    """拉取指定标的 K 线数据。period: 1D | 1W | 1M。"""
    service = get_market_service()
    try:
        data = service.get_candlesticks(
            symbol, period, count, settings=get_effective_settings(current_user.id)
        )
    except LongbridgeUnavailableError as exc:
        raise HTTPException(status_code=HTTPStatus.SERVICE_UNAVAILABLE, detail=str(exc)) from exc
    return CandlesticksResponse.model_validate(data)


@router.get("/intraday", response_model=IntradayResponse)
def get_intraday(
    symbol: str,
    since: int | None = None,
    trade_sessions: Literal["intraday", "all"] = "intraday",
    window: Literal["trading_day", "regular_open"] = "trading_day",
    current_user: CurrentUser = Depends(require_permissions(Permission.MARKET_READ)),
) -> IntradayResponse:
    """拉取今日分时数据。since 可用于增量返回指定时间戳后的数据。"""
    service = get_market_service()
    try:
        settings = get_effective_settings(current_user.id)
        if window == "regular_open":
            return service.get_intraday_from_regular_open(symbol, since=since, settings=settings)
        data = service.get_intraday(
            symbol,
            since=since,
            trade_sessions="all" if trade_sessions == "all" else None,
            settings=settings,
            include_session=True,
        )
    except LongbridgeUnavailableError as exc:
        raise HTTPException(status_code=HTTPStatus.SERVICE_UNAVAILABLE, detail=str(exc)) from exc
    return IntradayResponse.model_validate(data)


@router.get("/intraday/history", response_model=IntradayResponse)
def get_historical_intraday(
    symbol: str,
    trading_date: date,
    current_user: CurrentUser = Depends(require_permissions(Permission.MARKET_READ)),
) -> IntradayResponse:
    """拉取所选交易日的盘中分时。"""
    try:
        return get_market_service().get_historical_intraday(
            symbol, trading_date, settings=get_effective_settings(current_user.id)
        )
    except LongbridgeUnavailableError as exc:
        raise HTTPException(status_code=HTTPStatus.SERVICE_UNAVAILABLE, detail=str(exc)) from exc


@router.get("/capital-flow", response_model=CapitalFlowResponse)
def get_capital_flow(
    symbol: str,
    current_user: CurrentUser = Depends(require_permissions(Permission.MARKET_READ)),
) -> CapitalFlowResponse:
    """拉取指定标的当日资金净流入时序。"""
    service = get_market_service()
    try:
        data = service.get_capital_flow(symbol, settings=get_effective_settings(current_user.id))
    except ValueError as exc:
        raise HTTPException(status_code=HTTPStatus.BAD_REQUEST, detail=str(exc)) from exc
    except LongbridgeUnavailableError as exc:
        raise HTTPException(status_code=HTTPStatus.SERVICE_UNAVAILABLE, detail=str(exc)) from exc
    return CapitalFlowResponse.model_validate(data)


@router.get("/temperature", response_model=MarketTemperatureResponse)
def get_market_temperature(
    market: str = "US",
    current_user: CurrentUser = Depends(require_permissions(Permission.MARKET_READ)),
) -> MarketTemperatureResponse:
    """获取美股、港股、A 股或新加坡的市场温度。"""
    service = get_market_service()
    try:
        data = service.get_market_temperature(
            market, settings=get_effective_settings(current_user.id)
        )
    except ValueError as exc:
        raise HTTPException(status_code=HTTPStatus.BAD_REQUEST, detail=str(exc)) from exc
    except LongbridgeUnavailableError as exc:
        raise HTTPException(status_code=HTTPStatus.SERVICE_UNAVAILABLE, detail=str(exc)) from exc
    return MarketTemperatureResponse.model_validate(data)
