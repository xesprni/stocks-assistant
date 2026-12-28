from types import SimpleNamespace
from typing import Any

from app.core.fundamentals.service import FundamentalService, _plain
from app.core.serialization import to_payload
from app.schemas.dashboard import DashboardSymbolInsightsResponse


class SdkLikeMetrics:
    __slots__ = ("pb", "pe")

    def __init__(self, pe="12.3", pb="4.5"):
        self.pe = pe
        self.pb = pb


class SdkLikeObject:
    __slots__ = ("items", "metrics", "name")

    def __init__(self):
        self.name = "Example Inc."
        self.metrics = SdkLikeMetrics()
        self.items = [{"event": "Dividend"}]


WeirdDictObject = type("WeirdDictObject", (), {"__dict__": property(lambda self: {}.items)})


class FakeQuoteContext:
    def filings(self, symbol):
        payload = SdkLikeObject()
        payload.items = [{"symbol": symbol, "title": "Annual filing"}]
        return payload


class FakeFundamentalContext:
    def company(self, symbol) -> Any:
        payload = SdkLikeObject()
        payload.name = symbol
        return payload

    def dividend(self, symbol):
        payload = SdkLikeObject()
        payload.items = [{"symbol": symbol, "desc": "Cash dividend"}]
        return payload

    def institution_rating(self, symbol):
        return SdkLikeObject()

    def corp_action(self, symbol):
        payload = SdkLikeObject()
        payload.items = [{"symbol": symbol, "type": "split"}]
        return payload


class FakeFundamentalService(FundamentalService):
    def __init__(self):
        super().__init__()
        self.financial_report_calls = 0
        self.fundamental_context_calls = 0
        self.quote_context_calls = 0

    def _quote_context(self, settings=None):
        self.quote_context_calls += 1
        return FakeQuoteContext()

    def _fundamental_context(self, settings=None):
        self.fundamental_context_calls += 1
        return FakeFundamentalContext()

    def get_financial_reports(self, *args, **kwargs):
        self.financial_report_calls += 1
        return to_payload(super().get_financial_reports(*args, **kwargs))


def test_plain_serializes_descriptor_backed_sdk_objects():
    plain = _plain(SdkLikeObject())

    assert plain == {
        "items": [{"event": "Dividend"}],
        "metrics": {"pb": "4.5", "pe": "12.3"},
        "name": "Example Inc.",
    }


def test_plain_handles_sdk_objects_with_non_mapping_dict_attribute():
    plain = _plain(WeirdDictObject())

    assert isinstance(plain, str)

    section = to_payload(FundamentalService._section_from_raw(WeirdDictObject()))
    assert section["available"] is True
    assert section["data"] == {}
    assert section["items"] == []


def test_section_from_raw_extracts_items_and_preserves_statement_data():
    section = to_payload(
        FundamentalService._section_from_raw(
            {"statements": [{"code": "IS"}, {"code": "BS"}], "symbol": "AAPL.US"},
            collection_keys=("statements",),
        )
    )

    assert section["available"] is True
    assert section["total"] == 2
    assert section["items"] == [{"code": "IS"}, {"code": "BS"}]
    assert section["data"]["statements"] == [{"code": "IS"}, {"code": "BS"}]


def test_section_from_raw_extracts_list_items_from_sdk_payload():
    section = to_payload(
        FundamentalService._section_from_raw(
            {"list": [{"desc": "Dividend"}], "symbol": "AAPL.US"},
            collection_keys=("list",),
        )
    )

    assert section["available"] is True
    assert section["total"] == 1
    assert section["items"] == [{"desc": "Dividend"}]
    assert "list" not in section["data"]


def test_security_insights_skip_financial_reports_and_parse_descriptor_sections():
    service = FakeFundamentalService()

    payload = to_payload(service.get_security_insights("aapl.us"))

    assert service.financial_report_calls == 0
    assert "financial_reports" not in payload
    assert payload["company"]["data"]["name"] == "AAPL.US"
    assert "valuation" not in payload
    assert payload["dividends"]["items"] == [{"symbol": "AAPL.US", "desc": "Cash dividend"}]
    assert payload["corporate_actions"]["items"] == [{"symbol": "AAPL.US", "type": "split"}]

    response_payload = DashboardSymbolInsightsResponse(**payload).model_dump()
    assert "financial_reports" not in response_payload


def test_security_insights_uses_process_cache_for_repeated_symbol():
    service = FakeFundamentalService()

    first = to_payload(service.get_security_insights("aapl.us"))
    second = to_payload(service.get_security_insights("AAPL.US"))

    assert first == second
    assert service.fundamental_context_calls == 1
    assert service.quote_context_calls == 1

    service.clear_cache()
    to_payload(service.get_security_insights("AAPL.US"))
    assert service.fundamental_context_calls == 2
    assert service.quote_context_calls == 2


def test_security_insights_cache_keeps_each_users_content_language():
    class LocalizedContext(FakeFundamentalContext):
        def __init__(self, language):
            self.language = language

        def company(self, symbol):
            return {
                "name": symbol,
                "profile": "公司简介" if self.language == "zh" else "Company profile",
            }

    class LocalizedService(FakeFundamentalService):
        def _fundamental_context(self, settings=None):
            self.fundamental_context_calls += 1
            assert settings is not None
            return LocalizedContext(settings.app_language)

    service = LocalizedService()
    credentials = {
        "longbridge_app_key": "key",
        "longbridge_app_secret": "secret",
        "longbridge_access_token": "token",
    }
    chinese = SimpleNamespace(**credentials, app_language="zh")
    english = SimpleNamespace(**credentials, app_language="en")

    zh_payload = to_payload(service.get_security_insights("AAPL.US", settings=chinese))
    en_payload = to_payload(service.get_security_insights("AAPL.US", settings=english))
    assert zh_payload["company"]["data"]["profile"] == "公司简介"
    assert en_payload["company"]["data"]["profile"] == "Company profile"

    # 切回原语言应命中对应缓存，不能串用英文结果，也不必再次调用长桥。
    assert to_payload(service.get_security_insights("AAPL.US", settings=chinese)) == zh_payload
    assert to_payload(service.get_security_insights("AAPL.US", settings=english)) == en_payload
    assert service.fundamental_context_calls == 2
