"""Agent-facing local portfolio management tool."""

from __future__ import annotations

from datetime import datetime
from decimal import Decimal, InvalidOperation
from typing import Any

from pydantic import ValidationError

from app.constants.common import OperationStatus
from app.constants.market import DEFAULT_SYMBOL_SEARCH_LIMIT, MAX_SYMBOL_SEARCH_LIMIT
from app.constants.tools import PORTFOLIO_ACTION_ALIASES, PORTFOLIO_MARKET_ALIASES
from app.core.market.errors import LongbridgeUnavailableError
from app.core.portfolio.symbols import canonical_portfolio_symbol
from app.core.tools.base_tool import BaseTool, ToolResult
from app.core.tools.parameters import bounded_positive_int, optional_positive_int
from app.core.tools.portfolio_output import PORTFOLIO_FIELDS as PORTFOLIO_FIELDS
from app.core.tools.portfolio_output import (
    portfolio_snapshot,
    sanitize_portfolio_item,
    sanitize_portfolio_list,
)
from app.schemas.portfolio import (
    PortfolioItem,
    PortfolioItemCreate,
    PortfolioItemUpdate,
    PortfolioListResponse,
    PortfolioMarket,
    PortfolioPositionFields,
    PortfolioSearchResult,
    PortfolioSettings,
)
from app.schemas.tool_outputs import (
    PortfolioDeletionResult,
    PortfolioMutationResult,
    PortfolioSettingsResult,
    PortfolioToolList,
    PortfolioToolSearch,
    ToolItemResult,
)


class PortfolioTool(BaseTool):
    name: str = "portfolio"
    description: str = (
        "管理当前用户本地持仓记录时使用此工具。Use this internal bookkeeping tool to list, "
        "get, search, add/upsert, update, delete, adjust share quantities, or set the cash "
        "amount of the user's local portfolio. It only changes local portfolio records and "
        "never places real trades or orders. Symbols use Longbridge format such as AAPL.US "
        "or 600519.SH; US/A-share shorthand symbols are normalized when market is provided."
    )
    params: dict = {
        "type": "object",
        "properties": {
            "action": {
                "type": "string",
                "enum": [
                    "list",
                    "get",
                    "search",
                    "add",
                    "create",
                    "upsert",
                    "update",
                    "delete",
                    "remove",
                    "adjust_shares",
                    "set_total_capital",
                    "set_cash",
                ],
                "description": "Portfolio operation to run.",
            },
            "market": {
                "type": "string",
                "enum": ["US", "A", "H", "ALL"],
                "description": "Portfolio market. US = US stocks, A = A-shares, H = Hong Kong, ALL is only valid for list.",
            },
            "item_id": {
                "type": "integer",
                "description": "Portfolio item id for get/update/delete.",
            },
            "id": {"type": "integer", "description": "Alias for item_id."},
            "symbol": {
                "type": "string",
                "description": "Symbol to select or create. For update/delete/get, this selects the existing holding.",
            },
            "new_symbol": {
                "type": "string",
                "description": "Optional replacement symbol when action=update.",
            },
            "new_market": {
                "type": "string",
                "enum": ["US", "A", "H"],
                "description": "Optional replacement market when action=update.",
            },
            "name": {"type": "string", "description": "Holding display name."},
            "shares": {"type": "string", "description": "Final share quantity to store."},
            "shares_delta": {
                "type": "string",
                "description": "Positive or negative share quantity change for action=adjust_shares.",
            },
            "delta": {"type": "string", "description": "Alias for shares_delta."},
            "cost_price": {"type": "string", "description": "Final average cost price to store."},
            "trade_price": {
                "type": "string",
                "description": "Trade price used by adjust_shares to recompute average cost for share increases.",
            },
            "note": {"type": "string", "description": "Holding note."},
            "total_capital": {
                "type": "string",
                "description": "Cash amount / portfolio-level capital field for set_total_capital or set_cash.",
            },
            "cash": {"type": "string", "description": "Alias for total_capital."},
            "delete_when_zero": {
                "type": "boolean",
                "description": "For adjust_shares, delete the holding if the resulting shares are zero.",
                "default": False,
            },
            "query": {
                "type": "string",
                "description": "Search query for Longbridge symbol lookup.",
            },
            "q": {"type": "string", "description": "Alias for query."},
            "limit": {
                "type": "integer",
                "minimum": 1,
                "maximum": MAX_SYMBOL_SEARCH_LIMIT,
                "default": DEFAULT_SYMBOL_SEARCH_LIMIT,
            },
        },
        "required": ["action"],
    }

    def is_read_only(self, params: dict[str, Any]) -> bool:
        return str(params.get("action") or "").strip().lower() in {"search", "list", "get"}

    def __init__(
        self, portfolio_service: Any = None, user_id: str | None = None, settings: Any = None
    ):
        self.portfolio_service = portfolio_service
        self.user_id = user_id
        self.settings = settings

    def execute(self, params: dict[str, Any]) -> ToolResult:
        service = self._get_portfolio_service()
        if service is None:
            return ToolResult.fail("Portfolio service not initialized")

        action = self._normalize_action(params.get("action"))
        handlers = {
            "list": self._list,
            "get": self._get,
            "search": self._search,
            "upsert": self._upsert,
            "update": self._update,
            "delete": self._delete,
            "adjust_shares": self._adjust_shares,
            "set_total_capital": self._set_total_capital,
        }
        handler = handlers.get(action)
        if handler is None:
            return ToolResult.fail(f"Unknown action: {params.get('action')}")

        try:
            return ToolResult.success(handler(service, params))
        except LongbridgeUnavailableError as exc:
            return ToolResult.fail(str(exc))
        except (KeyError, LookupError) as exc:
            return ToolResult.fail(str(exc) or "Portfolio item not found")
        except (TypeError, ValueError, ValidationError, InvalidOperation) as exc:
            return ToolResult.fail(str(exc))

    def _get_portfolio_service(self):
        if self.portfolio_service is not None:
            return self.portfolio_service
        try:
            from app.deps import get_portfolio_service

            return get_portfolio_service()
        except Exception:
            return None

    def _list(self, service: Any, params: dict[str, Any]) -> PortfolioToolList:
        market = self._market(params.get("market") or "US", required=True, allow_all=True)
        if market is None:
            raise ValueError("market is required")
        markets = ["US", "A", "H"] if market == "ALL" else [market]
        results = [
            self._sanitize_portfolio_list(
                service.list_items(item_market, user_id=self.user_id, settings=self.settings)
            )
            for item_market in markets
        ]
        return PortfolioToolList(market=market, **portfolio_snapshot(results).model_dump())

    def _get(self, service: Any, params: dict[str, Any]) -> ToolItemResult[PortfolioPositionFields]:
        item = self._find_item(service, params)
        return ToolItemResult[PortfolioPositionFields](
            source="portfolio", item=self._sanitize_item(item)
        )

    def _search(self, service: Any, params: dict[str, Any]) -> PortfolioToolSearch:
        query = str(params.get("query") or params.get("q") or params.get("symbol") or "").strip()
        if not query:
            raise ValueError("query is required for search")
        market = self._require_market(params.get("market") or "US")
        limit = self._bounded_int(
            params.get("limit"),
            default=DEFAULT_SYMBOL_SEARCH_LIMIT,
            minimum=1,
            maximum=MAX_SYMBOL_SEARCH_LIMIT,
            name="limit",
        )
        results = [
            self._sanitize_search_result(item)
            for item in service.search(
                query=query, market=market, limit=limit, settings=self.settings
            )
        ]
        return PortfolioToolSearch(
            source="longbridge",
            generated_at=datetime.now().isoformat(timespec="seconds"),
            query=query,
            market=market,
            results=results,
            total=len(results),
        )

    def _upsert(self, service: Any, params: dict[str, Any]) -> PortfolioMutationResult:
        existing = self._try_find_item(service, params)
        if existing:
            item = self._update_existing(service, existing, params, allow_symbol_replacement=False)
            operation = "update"
        else:
            item = PortfolioItem.model_validate(
                service.add_item(self._create_payload(params), user_id=self.user_id)
            )
            operation = "create"
        return PortfolioMutationResult(
            status=OperationStatus.OK, operation=operation, item=self._sanitize_item(item)
        )

    def _update(self, service: Any, params: dict[str, Any]) -> PortfolioMutationResult:
        current = self._find_item(service, params)
        item = self._update_existing(service, current, params, allow_symbol_replacement=True)
        return PortfolioMutationResult(
            status=OperationStatus.OK, operation="update", item=self._sanitize_item(item)
        )

    def _delete(self, service: Any, params: dict[str, Any]) -> PortfolioDeletionResult:
        item = self._find_item(service, params)
        service.delete_item(int(item.id), user_id=self.user_id)
        return PortfolioDeletionResult(
            status=OperationStatus.OK, operation="delete", deleted_item=self._sanitize_item(item)
        )

    def _adjust_shares(
        self, service: Any, params: dict[str, Any]
    ) -> PortfolioMutationResult | PortfolioDeletionResult:
        delta = self._decimal(
            params.get("shares_delta")
            if params.get("shares_delta") is not None
            else params.get("delta"),
            "shares_delta",
            required=True,
        )
        if delta is None or delta == 0:
            raise ValueError("shares_delta must not be zero")

        current = self._try_find_item(service, params)
        if current is None:
            if delta < 0:
                raise LookupError("Portfolio item not found")
            payload = self._create_payload({**params, "shares": self._decimal_text(delta)})
            item = PortfolioItem.model_validate(service.add_item(payload, user_id=self.user_id))
            return PortfolioMutationResult(
                status=OperationStatus.OK, operation="create", item=self._sanitize_item(item)
            )

        current_shares = self._decimal(current.shares, "current shares") or Decimal("0")
        next_shares = current_shares + delta
        if next_shares < 0:
            raise ValueError("shares_delta would make shares negative")
        if next_shares == 0 and self._bool(params.get("delete_when_zero")):
            service.delete_item(int(current.id), user_id=self.user_id)
            return PortfolioDeletionResult(
                status=OperationStatus.OK,
                operation="delete",
                deleted_item=self._sanitize_item(current),
            )

        patch: dict[str, Any] = {"shares": self._decimal_text(next_shares)}
        next_cost = self._adjusted_cost_price(current, delta, next_shares, params)
        if next_cost is not None:
            patch["cost_price"] = self._decimal_text(next_cost)
        if "note" in params:
            patch["note"] = str(params.get("note") or "")
        item = PortfolioItem.model_validate(
            service.update_item(int(current.id), PortfolioItemUpdate(**patch), user_id=self.user_id)
        )
        return PortfolioMutationResult(
            status=OperationStatus.OK, operation="adjust_shares", item=self._sanitize_item(item)
        )

    def _set_total_capital(self, service: Any, params: dict[str, Any]) -> PortfolioSettingsResult:
        market = self._require_market(params.get("market") or "US")
        amount = (
            params.get("total_capital")
            if params.get("total_capital") is not None
            else params.get("cash")
        )
        if amount is None or str(amount).strip() == "":
            raise ValueError("total_capital or cash is required")
        saved = PortfolioSettings.model_validate(
            service.save_settings(market, str(amount), user_id=self.user_id)
        )
        return PortfolioSettingsResult(
            status=OperationStatus.OK,
            operation="set_total_capital",
            settings=self._sanitize_settings(saved),
        )

    def _update_existing(
        self,
        service: Any,
        current: PortfolioItem,
        params: dict[str, Any],
        *,
        allow_symbol_replacement: bool,
    ) -> PortfolioItem:
        patch: dict[str, Any] = {}
        if allow_symbol_replacement and params.get("new_market") not in (None, ""):
            patch["market"] = self._market(params.get("new_market"))
        if allow_symbol_replacement and params.get("new_symbol"):
            patch["symbol"] = str(params.get("new_symbol") or "").strip().upper()
            patch.setdefault("market", self._market(params.get("new_market") or current.market))
        for field in ("name", "shares", "cost_price", "note"):
            if field not in params:
                continue
            value = params.get(field)
            if field in {"shares", "cost_price"} and value is not None:
                patch[field] = str(value)
            else:
                patch[field] = "" if value is None and field in {"name", "note"} else value
        if not patch:
            return current
        return PortfolioItem.model_validate(
            service.update_item(int(current.id), PortfolioItemUpdate(**patch), user_id=self.user_id)
        )

    def _create_payload(self, params: dict[str, Any]) -> PortfolioItemCreate:
        market = self._require_market(params.get("market"))
        symbol = str(params.get("symbol") or "").strip().upper()
        if not symbol:
            raise ValueError("symbol is required")
        cost_price = params.get("cost_price")
        if cost_price is None and params.get("trade_price") is not None:
            cost_price = params.get("trade_price")
        return PortfolioItemCreate(
            market=market,
            symbol=symbol,
            name=str(params.get("name") or ""),
            shares=str(params.get("shares")) if params.get("shares") is not None else None,
            cost_price=str(cost_price) if cost_price is not None else None,
            note=str(params.get("note") or ""),
        )

    def _find_item(self, service: Any, params: dict[str, Any]) -> PortfolioItem:
        raw_item_id = (
            params.get("item_id") if params.get("item_id") is not None else params.get("id")
        )
        item_id = self._optional_int(raw_item_id, "item_id")
        if item_id is not None:
            return PortfolioItem.model_validate(service.get_item(item_id, user_id=self.user_id))

        symbol = str(params.get("symbol") or "").strip().upper()
        if not symbol:
            raise ValueError("item_id or symbol is required")

        candidates = self._find_symbol_matches(service, symbol, params.get("market"))
        if len(candidates) > 1:
            raise ValueError("Multiple portfolio items match symbol; provide market or item_id")
        if not candidates:
            raise LookupError("Portfolio item not found")
        return candidates[0]

    def _try_find_item(self, service: Any, params: dict[str, Any]) -> PortfolioItem | None:
        try:
            return self._find_item(service, params)
        except (KeyError, LookupError, ValueError):
            return None

    def _find_symbol_matches(
        self, service: Any, symbol: str, market_value: Any
    ) -> list[PortfolioItem]:
        markets = self._candidate_markets(symbol, market_value)
        matches: list[PortfolioItem] = []
        for market in markets:
            canonical = self._canonical_symbol(symbol, market)
            for item in self._local_items(service, market):
                item_symbol = str(item.symbol or "").upper()
                if item_symbol == canonical or (
                    "." not in symbol and item_symbol.split(".", 1)[0] == symbol
                ):
                    matches.append(item)
        return matches

    def _local_items(self, service: Any, market: str) -> list[PortfolioItem]:
        repository = getattr(service, "repository", None)
        if repository is not None and hasattr(repository, "list_items"):
            return [
                PortfolioItem.model_validate(row)
                for row in repository.list_items(market, user_id=self.user_id)
            ]
        data = PortfolioListResponse.model_validate(
            service.list_items(market, user_id=self.user_id, settings=None)
        )
        return data.items

    def _adjusted_cost_price(
        self,
        current: PortfolioItem,
        delta: Decimal,
        next_shares: Decimal,
        params: dict[str, Any],
    ) -> Decimal | None:
        if params.get("cost_price") not in (None, "") and params.get("trade_price") in (None, ""):
            return self._decimal(params.get("cost_price"), "cost_price")

        trade_price = self._decimal(params.get("trade_price"), "trade_price")
        current_cost = self._decimal(current.cost_price, "current cost_price")
        current_shares = self._decimal(current.shares, "current shares") or Decimal("0")
        if trade_price is None:
            return current_cost
        if delta <= 0 or next_shares <= 0:
            return current_cost
        if current_cost is None or current_shares <= 0:
            return trade_price
        return ((current_shares * current_cost) + (delta * trade_price)) / next_shares

    @staticmethod
    def _normalize_action(value: Any) -> str:
        action = str(value or "").strip().lower().replace("-", "_")
        aliases = PORTFOLIO_ACTION_ALIASES
        return aliases.get(action, action)

    @classmethod
    def _require_market(cls, value: Any) -> PortfolioMarket:
        market = cls._market(value, required=True)
        if market == "US":
            return "US"
        if market == "A":
            return "A"
        if market == "H":
            return "H"
        raise ValueError("market must be one of: US, A, H")

    @staticmethod
    def _market(value: Any, required: bool = False, allow_all: bool = False) -> str | None:
        if value is None or value == "":
            if required:
                raise ValueError("market is required")
            return None
        normalized = str(value).strip().upper().replace("-", "").replace("_", "")
        aliases = PORTFOLIO_MARKET_ALIASES
        market = aliases.get(normalized, normalized)
        allowed = {"US", "A", "H"} | ({"ALL"} if allow_all else set())
        if market not in allowed:
            suffix = "US, A, H, ALL" if allow_all else "US, A, H"
            raise ValueError(f"market must be one of: {suffix}")
        return market

    @classmethod
    def _candidate_markets(cls, symbol: str, market_value: Any) -> list[str]:
        market = cls._market(market_value) if market_value not in (None, "") else None
        if market:
            return [market]
        suffix = symbol.rsplit(".", 1)[-1].upper() if "." in symbol else ""
        if suffix == "US":
            return ["US"]
        if suffix in {"SH", "SZ"}:
            return ["A"]
        if suffix == "HK":
            return ["H"]
        return ["US", "A", "H"]

    @staticmethod
    def _canonical_symbol(symbol: str, market: str | None = None) -> str:
        return canonical_portfolio_symbol(symbol, market)  # type: ignore[arg-type]

    _optional_int = staticmethod(optional_positive_int)

    _bounded_int = staticmethod(bounded_positive_int)

    @staticmethod
    def _decimal(value: Any, name: str, required: bool = False) -> Decimal | None:
        if value is None or value == "":
            if required:
                raise ValueError(f"{name} is required")
            return None
        text = str(value).replace(",", "").strip()
        try:
            return Decimal(text)
        except (InvalidOperation, TypeError, ValueError) as exc:
            raise ValueError(f"{name} must be a number") from exc

    @staticmethod
    def _decimal_text(value: Decimal) -> str:
        return format(value.normalize(), "f")

    @staticmethod
    def _bool(value: Any) -> bool:
        if isinstance(value, bool):
            return value
        return str(value or "").strip().lower() in {"1", "true", "yes", "y", "on"}

    _sanitize_portfolio_list = staticmethod(sanitize_portfolio_list)

    _sanitize_item = staticmethod(sanitize_portfolio_item)

    @staticmethod
    def _sanitize_settings(settings: PortfolioSettings | dict[str, Any]) -> PortfolioSettings:
        return PortfolioSettings.model_validate(settings)

    @staticmethod
    def _sanitize_search_result(
        item: PortfolioSearchResult | dict[str, Any],
    ) -> PortfolioSearchResult:
        return PortfolioSearchResult.model_validate(item)
