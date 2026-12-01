"""Portfolio symbol normalization shared by HTTP and Agent entry points."""

from __future__ import annotations

from app.constants.portfolio import (
    _SUFFIX_MARKETS as _SUFFIX_MARKETS,
)
from app.schemas.portfolio import PortfolioMarket


def symbol_market(symbol: str) -> PortfolioMarket | None:
    _, separator, suffix = symbol.rpartition(".")
    return _SUFFIX_MARKETS.get(suffix.upper()) if separator else None


def canonical_portfolio_symbol(symbol: str, market: PortfolioMarket | None = None) -> str:
    normalized = str(symbol or "").strip().upper()
    if not normalized:
        raise ValueError("symbol is required")

    suffix_market = symbol_market(normalized)
    if suffix_market:
        base, _, suffix = normalized.rpartition(".")
        if market and suffix_market != market:
            raise ValueError(f"symbol suffix .{suffix} does not match market {market}")
        if suffix == "HK" and base.isdigit():
            base = str(int(base))
        return f"{base}.{suffix}"

    if not market:
        return normalized
    if market == "US":
        return f"{normalized}.US"
    if market == "H":
        if not normalized.isdigit():
            raise ValueError("Hong Kong shorthand symbol must be numeric")
        return f"{int(normalized)}.HK"
    suffix = "SH" if normalized.startswith(("5", "6", "9")) else "SZ"
    return f"{normalized}.{suffix}"
