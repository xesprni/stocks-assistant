"""AI 量化研究、回测和 IBKR 交易 API。"""

from http import HTTPStatus
from typing import Literal, NoReturn, cast

from fastapi import APIRouter, Depends, HTTPException, Query

from app.config import Settings, get_effective_settings
from app.constants.quant import (
    MAX_QUANT_SYMBOL_LENGTH,
    MIN_QUANT_SYMBOL_LENGTH,
    QUANT_DEFAULT_BARS,
    QUANT_MAX_BARS,
    QUANT_MIN_BARS,
)
from app.constants.security import Permission
from app.core.market.errors import LongbridgeUnavailableError
from app.core.quant.ibkr import IBKRUnavailableError
from app.core.quant.service import QuantRiskError, QuantService, QuantTradingDisabledError
from app.core.security import CurrentUser, require_permissions
from app.deps import get_quant_service
from app.schemas.quant import (
    QuantBacktestRequest,
    QuantBacktestResponse,
    QuantOrderRequest,
    QuantOrderResponse,
    QuantSignalResponse,
    QuantStatusResponse,
)

router = APIRouter()


def _settings(current_user: CurrentUser) -> Settings:
    return get_effective_settings(current_user.id)


def _service() -> QuantService:
    return cast(QuantService, get_quant_service())


def _raise_service_error(exc: Exception) -> NoReturn:
    if isinstance(exc, QuantTradingDisabledError):
        raise HTTPException(status_code=HTTPStatus.FORBIDDEN, detail=str(exc)) from exc
    if isinstance(exc, QuantRiskError):
        raise HTTPException(status_code=HTTPStatus.UNPROCESSABLE_ENTITY, detail=str(exc)) from exc
    if isinstance(exc, LongbridgeUnavailableError):
        raise HTTPException(status_code=HTTPStatus.SERVICE_UNAVAILABLE, detail=str(exc)) from exc
    if isinstance(exc, IBKRUnavailableError):
        raise HTTPException(status_code=HTTPStatus.SERVICE_UNAVAILABLE, detail=str(exc)) from exc
    raise HTTPException(status_code=HTTPStatus.BAD_REQUEST, detail=str(exc)) from exc


@router.get("/status", response_model=QuantStatusResponse)
def get_quant_status(
    current_user: CurrentUser = Depends(require_permissions(Permission.QUANT_READ)),
) -> QuantStatusResponse:
    """读取量化开关、IBKR 配置和风险门禁状态。"""
    return _service().get_status(_settings(current_user))


@router.get("/signal", response_model=QuantSignalResponse)
def get_quant_signal(
    symbol: str = Query(
        min_length=MIN_QUANT_SYMBOL_LENGTH,
        max_length=MAX_QUANT_SYMBOL_LENGTH,
    ),
    period: Literal["1D", "1W", "1M"] = "1D",
    count: int = Query(default=QUANT_DEFAULT_BARS, ge=QUANT_MIN_BARS, le=QUANT_MAX_BARS),
    current_user: CurrentUser = Depends(require_permissions(Permission.QUANT_READ)),
) -> QuantSignalResponse:
    """基于历史 OHLCV 计算可解释的研究信号。"""
    try:
        return _service().signal(symbol, period, count, _settings(current_user))
    except Exception as exc:
        _raise_service_error(exc)


@router.post("/backtest", response_model=QuantBacktestResponse)
def run_quant_backtest(
    request: QuantBacktestRequest,
    current_user: CurrentUser = Depends(require_permissions(Permission.QUANT_READ)),
) -> QuantBacktestResponse:
    """使用历史 K 线执行基线模型回测。"""
    try:
        return _service().backtest(
            request.symbol,
            request.period,
            request.count,
            request.initial_capital,
            _settings(current_user),
        )
    except Exception as exc:
        _raise_service_error(exc)


@router.post("/orders", response_model=QuantOrderResponse)
def submit_quant_order(
    request: QuantOrderRequest,
    current_user: CurrentUser = Depends(require_permissions(Permission.QUANT_TRADE)),
) -> QuantOrderResponse:
    """提交经设置开关、确认标记和仓位限额检查的 IBKR 订单。"""
    try:
        return _service().place_order(
            request,
            _settings(current_user),
            user_id=current_user.id,
        )
    except Exception as exc:
        _raise_service_error(exc)
