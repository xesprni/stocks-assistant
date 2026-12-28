"""SQLite-backed portfolio service with Longbridge quote enrichment."""

from __future__ import annotations

from collections.abc import Sequence
from datetime import datetime
from decimal import Decimal, InvalidOperation
from pathlib import Path
from typing import Any

from app.constants.portfolio import DEFAULT_TRANSACTION_LIMIT, MAX_TRANSACTION_LIMIT
from app.core.market.errors import LongbridgeUnavailableError
from app.core.market.longbridge_context import content_language, credential_signature
from app.core.market.quote_adapter import fetch_static_info, serialize_quote
from app.core.orm.repositories.portfolio import PortfolioRepository
from app.core.portfolio.names import PortfolioNames
from app.core.portfolio.symbols import canonical_portfolio_symbol
from app.core.portfolio.valuation import CostBasisValuation, portfolio_quote, value_portfolio
from app.core.portfolio.valuation import money as _money
from app.core.portfolio.valuation import ratio as _ratio
from app.core.watchlist.service import LongbridgeSearchClient
from app.schemas.portfolio import (
    PortfolioItem,
    PortfolioItemCreate,
    PortfolioItemUpdate,
    PortfolioListResponse,
    PortfolioLocalSnapshot,
    PortfolioMarket,
    PortfolioSearchResult,
    PortfolioSellRequest,
    PortfolioSellResponse,
    PortfolioSettings,
    PortfolioTransaction,
    PortfolioTransactionListResponse,
)


def _now() -> str:
    return datetime.now().isoformat(timespec="seconds")


def _decimal(value: Any) -> Decimal | None:
    if value is None:
        return None
    text = str(value).replace(",", "").strip()
    if not text:
        return None
    try:
        number = Decimal(text)
        return number if number.is_finite() else None
    except (InvalidOperation, TypeError, ValueError):
        return None


def _decimal_text(value: Any) -> str | None:
    number = _decimal(value)
    if number is None:
        return None
    return format(number.normalize(), "f")


def _non_negative_decimal(value: Any) -> Decimal | None:
    number = _decimal(value)
    return number if number is not None and number >= 0 else None


def _canonical_symbol(symbol: str, market: PortfolioMarket | None = None) -> str:
    return canonical_portfolio_symbol(symbol, market)


def _market_from_symbol(symbol: str) -> PortfolioMarket:
    suffix = symbol.rsplit(".", 1)[-1].upper() if "." in symbol else ""
    return "US" if suffix == "US" else "H" if suffix == "HK" else "A"


class PortfolioService:
    """Local portfolio CRUD and quote enrichment."""

    def __init__(self, workspace_dir: str, repository: PortfolioRepository | None = None):
        root = Path(workspace_dir).expanduser()
        self.db_path = root / "portfolio" / "portfolio.db"
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self.repository = repository or PortfolioRepository(self.db_path)
        self.longbridge = LongbridgeSearchClient()
        self.names = PortfolioNames()

    def list_items(
        self, market: PortfolioMarket, user_id: str | None = None, settings: Any = None
    ) -> PortfolioListResponse:
        rows, cash_amount = self.repository.snapshot(market, user_id=user_id)

        quote_error = None
        try:
            items, total_assets, cash_ratio, unpriced_symbols = self._enrich_items(
                rows, cash_amount, settings=settings
            )
            if unpriced_symbols:
                quote_error = (
                    "Missing live quotes for "
                    + ", ".join(unpriced_symbols)
                    + "; cost basis was used for valuation."
                )
        except LongbridgeUnavailableError as exc:
            # 行情不可用时仍返回本地持仓，前端可以展示静态数据并提示 quote_error。
            quote_error = str(exc)
            unpriced_symbols = [row["symbol"] for row in rows]
            items, total_assets, cash_ratio = self._build_enriched_items(rows, cash_amount, {}, {})

        self._fill_names(items, settings)
        return PortfolioListResponse(
            market=market,
            total_capital=cash_amount,
            total_assets=total_assets,
            cash_ratio=cash_ratio,
            items=items,
            total=len(items),
            quote_error=quote_error,
            valuation_complete=not unpriced_symbols,
            unpriced_symbols=unpriced_symbols,
            asset_snapshots=self.repository.list_asset_snapshots(market, user_id),
        )

    def get_local_snapshot(
        self, market: PortfolioMarket, user_id: str | None = None
    ) -> PortfolioLocalSnapshot:
        """Expose local holdings and cash without requesting quotes or applying valuation."""
        rows, cash_amount = self.repository.snapshot(market, user_id=user_id)
        return PortfolioLocalSnapshot(
            market=market,
            total_capital=cash_amount,
            total_assets=None,
            cash_ratio=None,
            items=[self._empty_enriched_item(row) for row in rows],
            total=len(rows),
            quote_error=None,
        )

    def get_settings(
        self, market: PortfolioMarket, user_id: str | None = None
    ) -> PortfolioSettings:
        row = self.repository.get_settings(market, user_id=user_id)
        if row:
            return PortfolioSettings.model_validate(row)
        return PortfolioSettings(market=market, total_capital="0")

    def save_settings(
        self, market: PortfolioMarket, total_capital: str, user_id: str | None = None
    ) -> PortfolioSettings:
        number = _decimal(total_capital)
        if number is None or not number.is_finite() or number < 0:
            raise ValueError("total_capital must be a finite non-negative number")
        value = _decimal_text(number) or "0"
        return PortfolioSettings.model_validate(
            self.repository.save_settings(market, value, user_id, _now())
        )

    def list_transactions(
        self,
        market: PortfolioMarket,
        user_id: str | None = None,
        limit: int = DEFAULT_TRANSACTION_LIMIT,
        settings: Any = None,
    ) -> PortfolioTransactionListResponse:
        normalized_limit = min(max(int(limit), 1), MAX_TRANSACTION_LIMIT)
        transactions = self.repository.list_transactions(
            market, user_id=user_id, limit=normalized_limit
        )
        result = PortfolioTransactionListResponse(
            market=market,
            transactions=[PortfolioTransaction.model_validate(item) for item in transactions],
            total=len(transactions),
        )
        self._fill_names(result.transactions, settings)
        return result

    def _fill_names(
        self, items: Sequence[PortfolioItem | PortfolioTransaction], settings: Any
    ) -> None:
        if items:
            self.names.fill(
                items,
                credential_signature(settings),
                content_language(settings),
                lambda symbols: fetch_static_info(
                    self.longbridge._quote_context(settings=settings), symbols
                ),
            )

    def add_item(self, item: PortfolioItemCreate, user_id: str | None = None) -> PortfolioItem:
        now = _now()
        payload = item.model_dump()
        payload["user_id"] = user_id or ""
        payload["symbol"] = _canonical_symbol(item.symbol, item.market)
        payload["shares"] = self._validated_optional_amount(item.shares, "shares")
        payload["cost_price"] = self._validated_optional_amount(item.cost_price, "cost_price")
        payload["updated_at"] = now
        payload["created_at"] = now
        return self._empty_enriched_item(self.repository.add_item(payload))

    def seed_sample_items(self, user_id: str) -> list[PortfolioItem]:
        """仅为空组合创建显式标记的教学持仓，不请求行情也不覆盖真实数据。"""
        existing = sum(
            (self.repository.list_items(market, user_id=user_id) for market in ("US", "A", "H")), []
        )
        if existing:
            return []
        samples = [
            PortfolioItemCreate(
                market="US",
                symbol="AAPL.US",
                name="Apple",
                shares="10",
                cost_price="150",
                note="[Sample] Replace with your actual holding",
            ),
            PortfolioItemCreate(
                market="A",
                symbol="600519.SH",
                name="贵州茅台",
                shares="1",
                cost_price="1500",
                note="[Sample] 请替换为真实持仓",
            ),
        ]
        return [self.add_item(item, user_id=user_id) for item in samples]

    def update_item(
        self, item_id: int, item: PortfolioItemUpdate, user_id: str | None = None
    ) -> PortfolioItem:
        patch = item.model_dump(exclude_unset=True)
        if not patch:
            return self.get_item(item_id, user_id=user_id)

        if "symbol" in patch and patch["symbol"] is not None:
            market = patch.get("market")
            if market is None:
                current = self.get_item(item_id, user_id=user_id)
                market = current.market
            patch["symbol"] = _canonical_symbol(patch["symbol"], market)
        elif "market" in patch:
            raise ValueError("changing market requires an explicit matching symbol")
        if "shares" in patch:
            patch["shares"] = self._validated_optional_amount(patch["shares"], "shares")
        if "cost_price" in patch:
            patch["cost_price"] = self._validated_optional_amount(patch["cost_price"], "cost_price")

        # patch 字段来自 Pydantic schema 的白名单，动态拼接只覆盖请求中出现的列。
        patch["updated_at"] = _now()
        return self._empty_enriched_item(
            self.repository.update_item(item_id, patch, user_id=user_id)
        )

    def sell_item(
        self, item_id: int, request: PortfolioSellRequest, user_id: str | None = None
    ) -> PortfolioSellResponse:
        with self.repository.sale(item_id, user_id=user_id) as sale:
            current = sale.item
            shares_to_sell = _decimal(request.shares)
            sell_price = _decimal(request.price)
            if shares_to_sell is None or shares_to_sell <= 0:
                raise ValueError("shares must be greater than 0")
            if sell_price is None or sell_price <= 0:
                raise ValueError("price must be greater than 0")

            current_shares = _decimal(current.get("shares")) or Decimal("0")
            if shares_to_sell > current_shares:
                raise ValueError("shares exceed current holding")

            amount = shares_to_sell * sell_price
            cost_price = _decimal(current.get("cost_price"))
            realized_pnl = (
                (sell_price - cost_price) * shares_to_sell if cost_price is not None else None
            )
            market = current["market"]
            cash = _decimal(sale.total_capital) or Decimal("0")
            remaining_shares = current_shares - shares_to_sell
            updated_at = _now()

            transaction = {
                "user_id": user_id or "",
                "market": market,
                "symbol": current["symbol"],
                "name": current.get("name") or "",
                "side": "sell",
                "shares": _decimal_text(shares_to_sell) or "0",
                "price": _decimal_text(sell_price) or "0",
                "amount": _money(amount) or "0.00",
                "realized_pnl": _money(realized_pnl),
                "note": request.note.strip(),
                "created_at": updated_at,
            }
            item, saved_transaction, setting = sale.record(
                remaining_shares=_decimal_text(remaining_shares) or "0",
                total_capital=_decimal_text(cash + amount) or "0",
                transaction=transaction,
                updated_at=updated_at,
            )
        return PortfolioSellResponse(
            item=self._empty_enriched_item(item),
            transaction=PortfolioTransaction.model_validate(saved_transaction),
            total_capital=setting["total_capital"],
        )

    def get_item(self, item_id: int, user_id: str | None = None) -> PortfolioItem:
        return self._empty_enriched_item(self.repository.get_item(item_id, user_id=user_id))

    def delete_item(self, item_id: int, user_id: str | None = None) -> None:
        if not self.repository.delete_item(item_id, user_id=user_id):
            raise KeyError(item_id)

    def search(
        self, query: str, market: PortfolioMarket, limit: int, settings: Any = None
    ) -> list[PortfolioSearchResult]:
        results = []
        for item in self.longbridge.search(
            query=query, category=market, limit=limit, settings=settings
        ):
            if item.category not in ("US", "A", "H"):
                continue
            results.append(
                PortfolioSearchResult(
                    market=item.category,
                    symbol=item.symbol,
                    name=item.name or item.name_cn or item.name_en or "",
                    currency=item.currency,
                    last_done=item.last_done,
                    change_rate=item.change_rate,
                )
            )
        return results

    def _enrich_items(
        self,
        rows: list[dict[str, Any]],
        cash_amount: str,
        settings: Any = None,
    ) -> tuple[list[PortfolioItem], str, str | None, list[str]]:
        if not rows:
            cash = _decimal(cash_amount) or Decimal("0")
            return [], _money(cash) or "0.00", _ratio(Decimal("100")) if cash > 0 else None, []

        symbols = [row["symbol"] for row in rows]
        quotes, calc_indexes = self._fetch_live_data(symbols, settings=settings)
        unpriced_symbols = [
            symbol
            for symbol in symbols
            if _non_negative_decimal(quotes.get(symbol, {}).get("last_done")) is None
        ]
        enriched, total_assets, cash_ratio = self._build_enriched_items(
            rows, cash_amount, quotes, calc_indexes
        )
        return enriched, total_assets, cash_ratio, unpriced_symbols

    def _build_enriched_items(
        self,
        rows: list[dict[str, Any]],
        cash_amount: str,
        quotes: dict[str, dict[str, Any]],
        calc_indexes: dict[str, dict[str, Any]],
    ) -> tuple[list[PortfolioItem], str, str | None]:
        valuation = value_portfolio(
            rows, quotes, _decimal(cash_amount) or Decimal("0"), CostBasisValuation()
        )
        enriched = []
        for item in valuation.items:
            row = self._empty_enriched_item(item.row)
            row.shares = _decimal_text(item.shares)
            row.cost_price = _decimal_text(item.cost_price)
            row.currency = item.quote.get("currency", "")
            row.current_price = _decimal_text(item.current_price)
            row.change_value = item.quote.get("change_value")
            row.change_rate = item.quote.get("change_rate")
            row.pe_ttm_ratio = calc_indexes.get(item.symbol, {}).get("pe_ttm_ratio")
            row.stock_value = _money(item.stock_value)
            row.position_ratio = _ratio(item.position)
            row.pnl_ratio = _ratio(item.pnl)
            if item.source == "live":
                row.valuation_price_source = "live"
            elif item.source == "cost":
                row.valuation_price_source = "cost"
            else:
                row.valuation_price_source = "unavailable"
            enriched.append(row)
        return enriched, _money(valuation.total_assets) or "0.00", _ratio(valuation.cash_ratio)

    def _empty_enriched_item(self, row: dict[str, Any]) -> PortfolioItem:
        # ORM 行只在适配边界解析；后续调用方持有明确的业务模型。
        return PortfolioItem(
            id=row["id"],
            market=row["market"],
            symbol=row["symbol"],
            name=row.get("name", ""),
            note=row.get("note", ""),
            shares=_decimal_text(_non_negative_decimal(row.get("shares"))),
            cost_price=_decimal_text(_non_negative_decimal(row.get("cost_price"))),
            created_at=row["created_at"],
            updated_at=row["updated_at"],
        )

    @staticmethod
    def _validated_optional_amount(value: Any, field: str) -> str | None:
        if value in (None, ""):
            return None
        number = _decimal(value)
        if number is None or not number.is_finite() or number < 0:
            raise ValueError(f"{field} must be a finite non-negative number")
        return _decimal_text(number)

    def _fetch_live_data(
        self, symbols: list[str], settings: Any = None
    ) -> tuple[dict[str, dict[str, Any]], dict[str, dict[str, Any]]]:
        try:
            from longbridge.openapi import CalcIndex
        except ImportError as exc:
            raise LongbridgeUnavailableError("Longbridge SDK is not installed") from exc

        ctx = self.longbridge._quote_context(settings=settings)
        try:
            raw_quotes = list(ctx.quote(symbols))
        except Exception as exc:
            raise LongbridgeUnavailableError(str(exc)) from exc

        quotes: dict[str, dict[str, Any]] = {}
        for quote in raw_quotes:
            regular = serialize_quote(quote)
            symbol = regular.symbol
            if not symbol:
                continue
            snapshot = portfolio_quote(regular)
            currency = str(getattr(quote, "currency", "") or "")
            quotes[symbol] = {
                "last_done": _decimal_text(snapshot.last_done),
                "currency": currency.rsplit(".", 1)[-1].upper(),
                "change_value": _money(_decimal(snapshot.change_value))
                if snapshot is regular
                else snapshot.change_value,
                "change_rate": snapshot.change_rate,
            }

        calc_indexes: dict[str, dict[str, Any]] = {}
        try:
            raw_calc_indexes = list(ctx.calc_indexes(symbols, [CalcIndex.PeTtmRatio]))
        except Exception:
            # PE-TTM 是增强展示字段，失败不影响基础报价和持仓估值。
            raw_calc_indexes = []
        for calc in raw_calc_indexes:
            symbol = str(getattr(calc, "symbol", "") or "").upper()
            if not symbol:
                continue
            calc_indexes[symbol] = {
                "pe_ttm_ratio": _decimal_text(getattr(calc, "pe_ttm_ratio", None)),
            }

        return quotes, calc_indexes
