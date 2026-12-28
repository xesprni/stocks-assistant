"""网页搜索工具

通过 HTTP API 执行网页搜索，返回搜索结果摘要和来源元数据。
"""

import logging
import os
from typing import Any

import httpx

from app.constants.tools import WEB_REQUEST_TIMEOUT_SECONDS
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
        # SQLite 中的用户有效配置优先；环境变量仅保留给旧部署做兼容回退。
        api_url = str(
            self.config.get("api_url")
            or os.environ.get("SEARCH_API_URL")
            or "https://api.bocha.cn/v1/web-search"
        )
        api_key = str(
            self.config.get("api_key")
            or os.environ.get("SEARCH_API_KEY")
            or os.environ.get("BOCHA_API_KEY", "")
        )
        if not api_key:
            return ToolResult.fail("Error: No SEARCH_API_KEY or BOCHA_API_KEY configured")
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
