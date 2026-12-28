"""管理当前调用用户的到价提醒。"""

from typing import Any

from app.core.tools.base_tool import BaseTool, ToolResult
from app.core.tools.call_context import ToolCallContext
from app.schemas.price_alerts import PriceAlertToolRequest, PriceAlertWrite


class PriceAlertsTool(BaseTool):
    name = "price_alerts"
    description = (
        "管理股价提醒。List, set, rearm or delete the current user's one-time price alerts. "
        "Set one or both thresholds in the stock's quote currency. An omitted threshold is "
        "preserved. Use list to find rule IDs. Rules monitor regular-session trades. "
        "Push notifications require a device enabled in Companies → Price alerts."
    )
    params = PriceAlertToolRequest.model_json_schema()

    def __init__(self, user_id: str | None = None, price_alert_service: Any = None):
        self.user_id = user_id
        self.price_alert_service = price_alert_service

    def is_read_only(self, params: dict[str, Any]) -> bool:
        return params.get("action") == "list"

    def execute(self, params: dict[str, Any]) -> ToolResult:
        return self.execute_tool(params)

    def invoke(self, params: dict[str, Any], context: ToolCallContext) -> ToolResult:
        from app.core.tools.service_provider import resolve_tool_service

        # 规则归属只取经过鉴权的调用上下文，模型参数不能指定账户。
        if not context.user_id:
            return ToolResult.fail("Price alerts require an authenticated user")
        request = PriceAlertToolRequest.model_validate(params)
        service = self.price_alert_service or resolve_tool_service("price_alerts")
        if service is None:
            return ToolResult.fail("Price alert service is not available")
        if request.action == "set":
            rule = PriceAlertWrite.model_validate(request)
            service.save(context.user_id, rule, partial=True)
        elif request.rule_id is not None:
            try:
                service.change(context.user_id, request.rule_id, rearm=request.action == "rearm")
            except KeyError:
                return ToolResult.fail("Price alert not found")
        return ToolResult.success(service.summary(context.user_id))
