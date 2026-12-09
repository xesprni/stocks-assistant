"""工具系统 API Schema"""

from typing import Any

from pydantic import Field

from app.schemas.base import AppModel as BaseModel
from app.schemas.image_models import ImageArtifact


class ToolInfo(BaseModel):
    """工具信息"""

    name: str  # 工具名称
    description: str  # 工具描述
    parameters: dict[str, Any]  # 参数 JSON Schema
    source: str = "builtin"
    server_name: str | None = None
    enabled: bool = True


class ToolListResponse(BaseModel):
    """工具列表响应"""

    tools: list[ToolInfo]  # 工具列表
    total: int  # 总数


class ToolExecuteRequest(BaseModel):
    """工具执行请求"""

    arguments: dict[str, Any] = {}  # 工具参数


class ToolExecuteResponse(BaseModel):
    """工具执行响应"""

    status: str  # 执行状态（success/error）
    result: Any  # 执行结果
    evidence: list[dict[str, Any]] = Field(default_factory=list)
    sources: list[dict[str, Any]] = Field(default_factory=list)
    rendered_images: list[ImageArtifact] = Field(default_factory=list)
    execution_time: float = 0.0  # 执行耗时（秒）
