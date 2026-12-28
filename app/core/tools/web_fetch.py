"""网页抓取工具

抓取指定 URL 的网页内容，提取纯文本供 Agent 分析。
"""

import logging
from typing import Any
from urllib.parse import urlparse

import httpx

from app.constants.knowledge import MAX_URL_BYTES
from app.constants.tools import WEB_REQUEST_TIMEOUT_SECONDS
from app.core.html_text import HTMLTextExtractor
from app.core.public_http import fetch_public
from app.core.tools.base_tool import BaseTool, ToolResult
from app.core.tools.evidence import (
    evidence_for_source,
    evidence_metadata,
    source_reference,
    utc_now_iso,
)

logger = logging.getLogger("stocks-assistant.tools.web_fetch")


class WebFetchTool(BaseTool):
    read_only = True
    name: str = "web_fetch"
    description: str = "Fetch content from a URL. Extracts readable text from HTML pages."
    params: dict = {
        "type": "object",
        "properties": {"url": {"type": "string", "description": "HTTP/HTTPS URL to fetch"}},
        "required": ["url"],
    }

    def __init__(self, config: dict | None = None):
        super().__init__()
        self.config = config or {}

    def execute(self, params: dict[str, Any]) -> ToolResult:
        url = params.get("url", "").strip()
        if not url:
            return ToolResult.fail("Error: url is required")
        parsed = urlparse(url)
        if parsed.scheme not in ("http", "https"):
            return ToolResult.fail("Error: URL must start with http:// or https://")
        try:
            resp = fetch_public(url, max_bytes=MAX_URL_BYTES, timeout=WEB_REQUEST_TIMEOUT_SECONDS)
            html = resp.text
            title, text = self._extract_html(html)
            fetched_at = utc_now_iso()
            source = source_reference(
                source_type="web_page",
                provider=resp.url.host or parsed.netloc,
                title=title,
                url=str(resp.url),
                published_at=resp.headers.get("last-modified"),
                fetched_at=fetched_at,
            )
            return ToolResult.success(
                {"title": title, "url": str(resp.url), "content": text, "fetched_at": fetched_at},
                ext_data=evidence_metadata(
                    [evidence_for_source(source, excerpt=text[:500] or None)]
                ),
            )
        except httpx.TimeoutException:
            return ToolResult.fail("Error: Request timed out")
        except httpx.HTTPStatusError as e:
            return ToolResult.fail(f"Error: HTTP {e.response.status_code}")
        except Exception as e:
            return ToolResult.fail(f"Error: {e}")

    @staticmethod
    def _extract_html(html: str) -> tuple[str, str]:
        extractor = _WebPageTextExtractor()
        extractor.feed(html)
        extractor.close()
        return extractor.title or "Untitled", extractor.text

    @classmethod
    def _extract_title(cls, html: str) -> str:
        return cls._extract_html(html)[0]

    @classmethod
    def _extract_text(cls, html: str) -> str:
        return cls._extract_html(html)[1]


class _WebPageTextExtractor(HTMLTextExtractor):
    block_tags = frozenset(
        {
            "address",
            "article",
            "aside",
            "blockquote",
            "br",
            "dd",
            "div",
            "dl",
            "dt",
            "figcaption",
            "figure",
            "footer",
            "h1",
            "h2",
            "h3",
            "h4",
            "h5",
            "h6",
            "header",
            "hr",
            "li",
            "main",
            "nav",
            "ol",
            "p",
            "pre",
            "section",
            "table",
            "td",
            "th",
            "tr",
            "ul",
        }
    )
    capture_title = True
