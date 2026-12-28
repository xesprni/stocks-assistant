"""Agent-facing quant research and explicitly confirmed IBKR tool."""

from __future__ import annotations

from decimal import Decimal
from typing import Any

from app.constants.quant import (
    DEFAULT_QUANT_INITIAL_CAPITAL,
    QUANT_DEFAULT_BARS,
    QUANT_MAX_BARS,
    QUANT_MAX_ORDER_QUANTITY,
    QUANT_MIN_BARS,
)
from app.core.quant.service import QuantRiskError, QuantService, QuantTradingDisabledError
from app.core.tools.base_tool import BaseTool, ToolResult
from app.schemas.quant import QuantOrderRequest


class QuantTool(BaseTool):
    name = "quant"
    description = (
        "Run historical quant research and, only when settings enable automatic trading, submit an "
        "explicitly confirmed IBKR order. Research uses Longbridge OHLCV history. Never submit an "
        "order without confirm=true, a limit_price, and a clear user instruction."
    )
    read_only = False
    params = {
        "type": "object",
        "properties": {
            "action": {
                "type": "string",
                "enum": ["signal", "backtest", "order"],
                "description": "Research signal, historical backtest, or explicitly confirmed order.",
            },
            "symbol": {"type": "string", "description": "Longbridge symbol, such as AAPL.US."},
            "period": {"type": "string", "enum": ["1D", "1W", "1M"], "default": "1D"},
            "count": {
                "type": "integer",
                "minimum": QUANT_MIN_BARS,
                "maximum": QUANT_MAX_BARS,
                "default": QUANT_DEFAULT_BARS,
            },
            "initial_capital": {
                "type": "number",
                "minimum": 0,
                "default": DEFAULT_QUANT_INITIAL_CAPITAL,
            },
            "order_action": {"type": "string", "enum": ["buy", "sell"]},
            "quantity": {"type": "integer", "minimum": 1, "maximum": QUANT_MAX_ORDER_QUANTITY},
            "limit_price": {"type": "number", "exclusiveMinimum": 0},
            "confirm": {"type": "boolean", "default": False},
        },
        "required": ["action", "symbol"],
    }

    def __init__(
        self,
        quant_service: QuantService | None = None,
        user_id: str | None = None,
        settings: Any = None,
    ) -> None:
        self.quant_service = quant_service
        self.user_id = user_id
        self.settings = settings

    def is_read_only(self, params: dict[str, Any]) -> bool:
        return str(params.get("action") or "").strip().lower() in {"signal", "backtest"}

    def execute(self, params: dict[str, Any]) -> ToolResult:
        service = self.quant_service or self._get_service()
        if service is None:
            return ToolResult.fail("Quant service not initialized")
        if self.settings is None:
            return ToolResult.fail("Quant settings are not available")
        action = str(params.get("action") or "").strip().lower()
        symbol = str(params.get("symbol") or "").strip().upper()
        if not symbol:
            return ToolResult.fail("symbol is required")
        try:
            count = int(params.get("count", QUANT_DEFAULT_BARS))
            period = str(params.get("period") or "1D")
            if action == "signal":
                return ToolResult.success(
                    service.signal(symbol, period, count, self.settings, user_id=self.user_id)
                )
            if action == "backtest":
                return ToolResult.success(
                    service.backtest(
                        symbol,
                        period,
                        count,
                        float(params.get("initial_capital", DEFAULT_QUANT_INITIAL_CAPITAL)),
                        self.settings,
                        user_id=self.user_id,
                    )
                )
            if action == "order":
                order_action = params.get("order_action")
                if order_action == "buy":
                    normalized_action = "buy"
                elif order_action == "sell":
                    normalized_action = "sell"
                else:
                    return ToolResult.fail("order_action must be 'buy' or 'sell'")
                request = QuantOrderRequest(
                    symbol=symbol,
                    action=normalized_action,
                    quantity=int(params.get("quantity", 0)),
                    limit_price=Decimal(str(params.get("limit_price")))
                    if params.get("limit_price") is not None
                    else None,
                    confirm=bool(params.get("confirm", False)),
                )
                try:
                    result = service.place_order(request, self.settings, user_id=self.user_id)
                except Exception as exc:
                    if self.user_id:
                        service.record_order_rejection(
                            request,
                            self.settings,
                            user_id=self.user_id,
                            detail=str(exc),
                        )
                    raise
                return ToolResult.success(result)
            return ToolResult.fail(f"Unknown quant action: {action}")
        except (QuantTradingDisabledError, QuantRiskError, ValueError, TypeError) as exc:
            return ToolResult.fail(str(exc))

    def _get_service(self) -> QuantService | None:
        try:
            from app.deps import get_quant_service

            return get_quant_service()
        except Exception:
            return None
