"""Interactive Brokers TWS/Gateway adapter。

``ib_insync`` 负责调用 TWS/Gateway。没有安装或 TWS 未连接时，服务会返回明确的不可用状态，
不会悄悄切换到另一个交易通道。
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, cast


class IBKRUnavailableError(RuntimeError):
    """IBKR 客户端未安装、未连接或交易失败。"""


@dataclass(frozen=True)
class IBKROrderResult:
    order_id: str
    status: str


class IBKRAdapter:
    """对 TWS/Gateway 的最小同步封装，默认只建立连接而不发送订单。"""

    def __init__(
        self,
        host: str,
        port: int,
        client_id: int,
        account: str = "",
        *,
        ib: Any | None = None,
    ) -> None:
        self.host = host
        self.port = port
        self.client_id = client_id
        self.account = account.strip()
        self._ib = ib
        self._connected = False

    @property
    def connected(self) -> bool:
        return self._connected and self._ib is not None

    def connect(self, timeout: float = 5.0) -> bool:
        if self._ib is None:
            try:
                from ib_insync import IB
            except ImportError as exc:
                raise IBKRUnavailableError(
                    "ib_insync is not installed. Install it and connect TWS or IB Gateway first."
                ) from exc
            self._ib = cast(Any, IB)()
        try:
            if not self._ib.isConnected():
                self._ib.connect(self.host, self.port, clientId=self.client_id, timeout=timeout)
            self._connected = bool(self._ib.isConnected())
        except Exception as exc:
            self._connected = False
            raise IBKRUnavailableError(f"IBKR connection failed: {exc}") from exc
        if not self._connected:
            raise IBKRUnavailableError("IBKR connection failed")
        return True

    def disconnect(self) -> None:
        if self._ib is not None and self._connected:
            try:
                self._ib.disconnect()
            finally:
                self._connected = False

    def place_market_order(self, symbol: str, action: str, quantity: int) -> IBKROrderResult:
        if action not in {"buy", "sell"}:
            raise ValueError("IBKR order action must be buy or sell")
        if quantity <= 0:
            raise ValueError("IBKR order quantity must be positive")
        if not self.connected:
            raise IBKRUnavailableError("IBKR is not connected")
        try:
            from ib_insync import MarketOrder, Stock

            raw_symbol = symbol.split(".", 1)[0].strip().upper()
            contract = Stock(raw_symbol, "SMART", "USD")
            order = MarketOrder(action.upper(), quantity)
            if self.account:
                order.account = self.account
            trade = cast(Any, self._ib).placeOrder(contract, order)
            order_id = str(getattr(getattr(trade, "order", None), "orderId", ""))
            status = str(getattr(getattr(trade, "orderStatus", None), "status", "submitted"))
            return IBKROrderResult(order_id=order_id, status=status)
        except IBKRUnavailableError:
            raise
        except Exception as exc:
            raise IBKRUnavailableError(f"IBKR order failed: {exc}") from exc
