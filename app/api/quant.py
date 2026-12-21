"""AI 量化研究、回测和 IBKR 交易 API。"""

from http import HTTPStatus
from typing import Literal, NoReturn, cast

from fastapi import APIRouter, Depends, HTTPException, Query

from app.config import Settings, get_effective_settings
from app.constants.quant import (
    MAX_QUANT_SYMBOL_LENGTH,
    MIN_QUANT_SYMBOL_LENGTH,
    QUANT_DEFAULT_BARS,
    QUANT_DEFAULT_RECORD_LIMIT,
    QUANT_MAX_BARS,
    QUANT_MAX_RECORD_LIMIT,
    QUANT_MIN_BARS,
)
from app.constants.security import Permission
from app.core.market.errors import LongbridgeUnavailableError
from app.core.quant.ibkr import IBKRUnavailableError
from app.core.quant.records import QuantRecordService
from app.core.quant.runner import QuantAutoRunner
from app.core.quant.service import QuantRiskError, QuantService, QuantTradingDisabledError
from app.core.security import CurrentUser, require_permissions
from app.deps import get_quant_auto_runner, get_quant_record_service, get_quant_service
from app.schemas.quant import (
    QuantAutoRunnerStatusResponse,
    QuantAutoRunRequest,
    QuantAutoRunResponse,
    QuantBacktestRequest,
    QuantBacktestResponse,
    QuantMetricsResponse,
    QuantOrderRequest,
    QuantOrderResponse,
    QuantOverviewResponse,
    QuantSignalResponse,
    QuantStatusResponse,
    QuantTradeListResponse,
)

router = APIRouter()


def _settings(current_user: CurrentUser) -> Settings:
    return get_effective_settings(current_user.id)


def _service() -> QuantService:
    return cast(QuantService, get_quant_service())


def _records() -> QuantRecordService:
    return cast(QuantRecordService, get_quant_record_service())


def _auto_runner() -> QuantAutoRunner:
    return cast(QuantAutoRunner, get_quant_auto_runner())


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
        return _service().signal(
            symbol, period, count, _settings(current_user), user_id=current_user.id
        )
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
            user_id=current_user.id,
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
        _service().record_order_rejection(
            request,
            _settings(current_user),
            user_id=current_user.id,
            detail=str(exc),
        )
        _raise_service_error(exc)


@router.get("/trades", response_model=QuantTradeListResponse)
def list_quant_trades(
    limit: int = Query(default=QUANT_DEFAULT_RECORD_LIMIT, ge=1, le=QUANT_MAX_RECORD_LIMIT),
    symbol: str | None = Query(
        default=None, min_length=MIN_QUANT_SYMBOL_LENGTH, max_length=MAX_QUANT_SYMBOL_LENGTH
    ),
    current_user: CurrentUser = Depends(require_permissions(Permission.QUANT_READ)),
) -> QuantTradeListResponse:
    """读取当前用户的量化交易审计记录。"""
    return _records().list_trades(current_user.id, limit=limit, symbol=symbol)


@router.get("/metrics", response_model=QuantMetricsResponse)
def get_quant_metrics(
    current_user: CurrentUser = Depends(require_permissions(Permission.QUANT_READ)),
) -> QuantMetricsResponse:
    """读取模型运行和交易审计聚合指标。"""
    return _records().metrics(current_user.id)


@router.get("/overview", response_model=QuantOverviewResponse)
def get_quant_overview(
    current_user: CurrentUser = Depends(require_permissions(Permission.QUANT_READ)),
) -> QuantOverviewResponse:
    """返回详情页所需的状态、指标、最新信号和交易记录。"""
    records = _records()
    metrics = records.metrics(current_user.id)
    trades = records.list_trades(current_user.id, limit=QUANT_DEFAULT_RECORD_LIMIT).trades
    runs = records.list_model_runs(current_user.id, limit=QUANT_MAX_RECORD_LIMIT).runs
    latest_signal = next((run for run in runs if run.kind in {"signal", "auto_run"}), None)
    signal = (
        QuantSignalResponse(
            symbol=latest_signal.symbol,
            action=latest_signal.action,
            score=float(latest_signal.score or 0.0),
            confidence=float(latest_signal.confidence or 0.0),
            rationale=[],
            as_of=None,
            model_version=latest_signal.model_version,
        )
        if latest_signal
        else None
    )
    latest_backtest_run = next((run for run in runs if run.kind == "backtest"), None)
    latest_backtest = None
    if latest_backtest_run is not None:
        settings = _settings(current_user)
        initial_capital = float(settings.quant_initial_capital)
        final_equity = float(
            latest_backtest_run.metrics.get("final_equity")
            or initial_capital * (1 + float(latest_backtest_run.total_return_pct or 0) / 100)
        )
        latest_backtest = QuantBacktestResponse(
            symbol=latest_backtest_run.symbol,
            period=latest_backtest_run.period,
            bars=latest_backtest_run.bars,
            initial_capital=initial_capital,
            final_equity=max(0.0, final_equity),
            total_return_pct=float(latest_backtest_run.total_return_pct or 0.0),
            annualized_return_pct=float(latest_backtest_run.annualized_return_pct or 0.0),
            max_drawdown_pct=float(latest_backtest_run.max_drawdown_pct or 0.0),
            win_rate_pct=float(latest_backtest_run.win_rate_pct or 0.0),
            trades=int(latest_backtest_run.trades or 0),
            model_version=latest_backtest_run.model_version,
            equity_curve=[],
        )
    return QuantOverviewResponse(
        status=_service().get_status(_settings(current_user)),
        metrics=metrics,
        latest_signal=signal,
        latest_backtest=latest_backtest,
        trades=trades,
    )


@router.post("/auto-run", response_model=QuantAutoRunResponse)
def run_quant_auto_once(
    request: QuantAutoRunRequest,
    current_user: CurrentUser = Depends(require_permissions(Permission.QUANT_TRADE)),
) -> QuantAutoRunResponse:
    """显式触发一轮自动扫描，仍经量化开关、IBKR 和仓位风控校验。"""
    try:
        return _service().run_auto_once(
            current_user.id,
            _settings(current_user),
            symbols=request.symbols,
            period=request.period,
            count=request.count,
        )
    except Exception as exc:
        _raise_service_error(exc)


@router.get("/auto/status", response_model=QuantAutoRunnerStatusResponse)
async def get_quant_auto_status(
    current_user: CurrentUser = Depends(require_permissions(Permission.QUANT_READ)),
) -> QuantAutoRunnerStatusResponse:
    return _auto_runner().status(current_user.id)


@router.post("/auto/start", response_model=QuantAutoRunnerStatusResponse)
async def start_quant_auto_runner(
    current_user: CurrentUser = Depends(require_permissions(Permission.QUANT_TRADE)),
) -> QuantAutoRunnerStatusResponse:
    try:
        return await _auto_runner().start(current_user.id, _settings(current_user))
    except Exception as exc:
        _raise_service_error(exc)


@router.post("/auto/stop", response_model=QuantAutoRunnerStatusResponse)
async def stop_quant_auto_runner(
    current_user: CurrentUser = Depends(require_permissions(Permission.QUANT_TRADE)),
) -> QuantAutoRunnerStatusResponse:
    return await _auto_runner().stop(current_user.id)
