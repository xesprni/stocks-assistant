"""供主 Agent、子 Agent 和调度共用的图像模型工具。"""

from typing import Any

from app.constants.image_models import OCR_EVIDENCE_PREVIEW_CHARS
from app.core.image_models.service import ImageModelService
from app.core.tools.base_tool import BaseTool, ToolResult
from app.core.tools.call_context import ToolCallContext
from app.core.tools.evidence import evidence_for_source, evidence_metadata, source_reference
from app.schemas.image_models import GenerateImageRequest, OCRImageRequest


class GenerateImageTool(BaseTool):
    name = "generate_image"
    description = (
        "Generate an original illustration, cover or creative image from a text prompt "
        "using the configured image generation model. "
        "Returns a PNG workspace path and a previewable artifact. Use render_image for "
        "charts that must reproduce exact financial data."
    )
    params = GenerateImageRequest.model_json_schema()

    def __init__(self, service: ImageModelService):
        self.service = service

    def invoke(self, params: dict[str, Any], context: ToolCallContext) -> ToolResult:
        result = self.service.generate(
            GenerateImageRequest.model_validate(params), context.raise_if_cancelled
        )
        return ToolResult.success(result, ext_data={"rendered_images": [result]})

    def execute(self, params: dict[str, Any]) -> ToolResult:
        return self.execute_tool(params)


class OCRImageTool(BaseTool):
    read_only = True
    name = "ocr_image"
    description = (
        "Transcribe visible text, numbers and tables from a PNG or JPEG in the current user's "
        "workspace with the configured OCR model. Use the workspace file path; the result "
        "contains text and can be used even when the main model accepts text only."
    )
    params = OCRImageRequest.model_json_schema()

    def __init__(self, service: ImageModelService):
        self.service = service

    def invoke(self, params: dict[str, Any], context: ToolCallContext) -> ToolResult:
        result = self.service.recognize(
            OCRImageRequest.model_validate(params), context.raise_if_cancelled
        )
        # 来源与短摘录随委派结果回传；完整识别文字保留在工具结果里。
        source = source_reference(
            source_type="ocr",
            provider=result.model,
            title=result.path,
            locator="OCR",
        )
        evidence = evidence_for_source(source, excerpt=result.text[:OCR_EVIDENCE_PREVIEW_CHARS])
        return ToolResult.success(result, ext_data=evidence_metadata([evidence]))

    def execute(self, params: dict[str, Any]) -> ToolResult:
        return self.execute_tool(params)
