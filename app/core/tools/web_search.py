"""网页搜索工具

通过 HTTP API 执行网页搜索，返回搜索结果摘要和来源元数据。
"""

import logging
from typing import Any

import httpx

from app.constants.configuration import DEFAULT_SEARCH_API_URL
from app.constants.tools import WEB_REQUEST_TIMEOUT_SECONDS
from app.core.public_http import validate_outbound_url
from app.core.tools.base_tool import BaseTool, ToolResult
from app.core.tools.evidence import (
    evidence_for_source,
    evidence_metadata,
    source_reference,
    utc_now_iso,
)

logger = logging.getLogger("stocks-assistant.tools.web_search")


class WebSearchTool(BaseTool):
    read_only = True
    name: str = "web_search"
    description: str = (
        "Search the web for real-time information. Returns titles, URLs, and snippets."
    )
    params: dict = {
        "type": "object",
        "properties": {
            "query": {"type": "string", "description": "Search query string"},
            "count": {"type": "integer", "description": "Number of results (1-50, default: 10)"},
        },
        "required": ["query"],
    }

    def __init__(self, config: dict | None = None):
        super().__init__()
        self.config = config or {}

    def execute(self, params: dict[str, Any]) -> ToolResult:
        query = params.get("query", "").strip()
        if not query:
            return ToolResult.fail("Error: query is required")
        count = min(max(params.get("count", 10), 1), 50)
        # 配置来自应用 SQLite 有效配置（由 builtin_registry 注入），不再从环境变量回退。
        api_url = str(self.config.get("api_url") or DEFAULT_SEARCH_API_URL).strip()
        api_key = str(self.config.get("api_key") or "").strip()
        if not api_key:
            return ToolResult.fail("Error: Web search API key is not configured")
        try:
            validate_outbound_url(api_url, allow_local=False, resolve_dns=False)
        except ValueError as exc:
            return ToolResult.fail(f"Error: Invalid search_api_url: {exc}")
        try:
            resp = httpx.post(
                api_url,
                headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"},
                json={"query": query, "count": count},
                timeout=WEB_REQUEST_TIMEOUT_SECONDS,
            )
            resp.raise_for_status()
            data = resp.json()
            pages = data.get("data", {}).get("webPages", {}).get("value", [])
            results = [
                {
                    "title": p.get("name", ""),
                    "url": p.get("url", ""),
                    "snippet": p.get("snippet", ""),
                }
                for p in pages
            ]
            fetched_at = utc_now_iso()
            evidence = []
            for item in results:
                source = source_reference(
                    source_type="web_search_result",
                    provider="Bocha Web Search",
                    title=item["title"] or item["url"] or query,
                    url=item["url"] or None,
                    fetched_at=fetched_at,
                )
                evidence.append(evidence_for_source(source, excerpt=item["snippet"] or None))
            return ToolResult.success(
                {
                    "query": query,
                    "count": len(results),
                    "results": results,
                    "fetched_at": fetched_at,
                },
                ext_data=evidence_metadata(evidence),
            )
        except httpx.HTTPStatusError as e:
            return ToolResult.fail(f"Search API error: HTTP {e.response.status_code}")
        except Exception as e:
            return ToolResult.fail(f"Search failed: {e}")
