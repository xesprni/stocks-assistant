"""可解释的量化基线模型。

模型只使用历史 OHLCV，不把未来数据带入特征。它用于研究和回测，结果不代表收益保证。
"""

from __future__ import annotations

import math
from collections.abc import Sequence
from dataclasses import dataclass
from statistics import mean, pstdev
from typing import Any, Literal

from app.constants.quant import QUANT_MIN_BARS, QUANT_MODEL_VERSION


@dataclass(frozen=True)
class CandlePoint:
    timestamp: int
    close: float
    volume: float


@dataclass(frozen=True)
class SignalDecision:
    action: Literal["buy", "hold", "sell"]
    score: float
    confidence: float
    rationale: tuple[str, ...]
    as_of: int | None


@dataclass(frozen=True)
class BacktestResult:
    final_equity: float
    total_return_pct: float
    annualized_return_pct: float
    max_drawdown_pct: float
    win_rate_pct: float
    trades: int
    equity_curve: tuple[tuple[int, float], ...]


def _number(value: Any) -> float:
    try:
        number = float(str(value).replace(",", "").strip())
    except (TypeError, ValueError):
        return 0.0
    return number if math.isfinite(number) else 0.0


def normalize_bars(bars: Sequence[Any]) -> list[CandlePoint]:
    """将 Longbridge/Pydantic K 线转换为有限数值，并丢弃无效收盘价。"""

    normalized: list[CandlePoint] = []
    for bar in bars:
        try:
            timestamp = int(getattr(bar, "timestamp", 0) or 0)
        except (TypeError, ValueError):
            # 外部行情响应可能带有空字符串或非数字时间戳，丢弃该根 K 线而不中断整次研究。
            continue
        close = _number(getattr(bar, "close", 0))
        if timestamp <= 0 or close <= 0:
            continue
        normalized.append(
            CandlePoint(
                timestamp=timestamp,
                close=close,
                volume=max(0.0, _number(getattr(bar, "volume", 0))),
            )
        )
    return normalized


def _clamp(value: float, lower: float = -1.0, upper: float = 1.0) -> float:
    return min(upper, max(lower, value))


def _signal_action(score: float) -> Literal["buy", "hold", "sell"]:
    if score >= 0.2:
        return "buy"
    if score <= -0.2:
        return "sell"
    return "hold"


class AdaptiveMomentumModel:
    """趋势、动量和均值回归的可解释组合模型。"""

    version = QUANT_MODEL_VERSION
    fast_window = 10
    slow_window = 30
    momentum_window = 20

    def predict(self, bars: Sequence[Any]) -> SignalDecision:
        points = normalize_bars(bars)
        if len(points) < QUANT_MIN_BARS:
            raise ValueError(f"At least {QUANT_MIN_BARS} valid bars are required")
        closes = [point.close for point in points]
        fast = mean(closes[-self.fast_window :])
        slow = mean(closes[-self.slow_window :])
        momentum = closes[-1] / closes[-self.momentum_window] - 1.0
        returns = [closes[i] / closes[i - 1] - 1.0 for i in range(1, len(closes))]
        volatility = pstdev(returns[-self.momentum_window :]) if len(returns) > 1 else 0.0
        volumes = [point.volume for point in points]
        recent_volume = mean(volumes[-self.momentum_window :])
        volume_ratio = volumes[-1] / recent_volume if recent_volume > 0 else 1.0

        trend_score = _clamp((fast / slow - 1.0) * 30.0)
        momentum_score = _clamp(momentum * 8.0)
        # 偏离慢均线过大时降低追涨权重，减少单一趋势特征的极端值。
        mean_reversion_score = _clamp((slow / closes[-1] - 1.0) * 12.0)
        volume_score = _clamp((volume_ratio - 1.0) * 2.0)
        score = _clamp(
            0.45 * trend_score
            + 0.30 * momentum_score
            + 0.15 * mean_reversion_score
            + 0.10 * volume_score
        )
        confidence = _clamp(abs(score) * 1.5 * max(0.1, 1.0 - volatility * 4.0), 0.0, 1.0)
        action = _signal_action(score)
        rationale = (
            f"fast_ma={fast:.4f}, slow_ma={slow:.4f}",
            f"momentum_{self.momentum_window}={momentum:.2%}",
            f"volume_ratio={volume_ratio:.2f}",
            f"realized_volatility={volatility:.2%}",
        )
        return SignalDecision(
            action=action,
            score=score,
            confidence=confidence,
            rationale=rationale,
            as_of=points[-1].timestamp,
        )

    def backtest(self, bars: Sequence[Any], initial_capital: float) -> BacktestResult:
        points = normalize_bars(bars)
        if len(points) < QUANT_MIN_BARS:
            raise ValueError(f"At least {QUANT_MIN_BARS} valid bars are required")
        if not math.isfinite(initial_capital) or initial_capital <= 0:
            raise ValueError("initial_capital must be a finite positive number")

        equity = float(initial_capital)
        peak = equity
        max_drawdown = 0.0
        position = 0
        trades = 0
        wins = 0
        invested_periods = 0
        curve: list[tuple[int, float]] = [(points[0].timestamp, equity)]
        for index in range(1, len(points)):
            period_return = points[index].close / points[index - 1].close - 1.0
            if position:
                equity = max(0.0, equity * (1.0 + period_return))
                invested_periods += 1
                if period_return > 0:
                    wins += 1
            if index + 1 >= QUANT_MIN_BARS:
                decision = self.predict(points[: index + 1])
                next_position = 1 if decision.action == "buy" else 0
            else:
                next_position = 0
            if next_position != position:
                trades += 1
                position = next_position
            peak = max(peak, equity)
            max_drawdown = max(max_drawdown, (peak - equity) / peak if peak else 0.0)
            curve.append((points[index].timestamp, equity))

        total_return = equity / initial_capital - 1.0
        # 日线按 252 个交易日年化。对周/月数据仅给出同一尺度的近似，明确由调用者解释。
        periods_per_year = 252.0
        annualized = (1.0 + total_return) ** (periods_per_year / max(1, len(points) - 1)) - 1.0
        return BacktestResult(
            final_equity=equity,
            total_return_pct=total_return * 100.0,
            annualized_return_pct=annualized * 100.0,
            max_drawdown_pct=max_drawdown * 100.0,
            win_rate_pct=(wins / invested_periods * 100.0) if invested_periods else 0.0,
            trades=trades,
            equity_curve=tuple(curve),
        )
