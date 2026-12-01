"""图像模型工具协议和兼容服务的响应投影。"""

from typing import Literal

from pydantic import ConfigDict, Field

from app.constants.image_models import IMAGE_PATH_MAX_CHARS, IMAGE_PROMPT_MAX_CHARS
from app.schemas.base import AppModel


class GenerateImageRequest(AppModel):
    model_config = ConfigDict(extra="forbid", strict=True, str_strip_whitespace=True)

    prompt: str = Field(min_length=1, max_length=IMAGE_PROMPT_MAX_CHARS)
    size: Literal["auto", "1024x1024", "1536x1024", "1024x1536"] | None = None


class OCRImageRequest(AppModel):
    model_config = ConfigDict(extra="forbid", strict=True, str_strip_whitespace=True)

    path: str = Field(min_length=1, max_length=IMAGE_PATH_MAX_CHARS)


class ImageArtifact(AppModel):
    artifact_id: str = Field(pattern=r"^[0-9a-f]{32}$")
    width: int = Field(gt=0)
    height: int = Field(gt=0)
    files: dict[str, str]


class GeneratedImage(ImageArtifact):
    model: str
    image_path: str


class OCRImageResult(AppModel):
    model: str
    path: str
    text: str


class ImageData(AppModel):
    b64_json: str = Field(min_length=1)


class ImageGenerationResponse(AppModel):
    data: list[ImageData] = Field(min_length=1)


class OCRTextPart(AppModel):
    type: Literal["text"]
    text: str


class OCRMessage(AppModel):
    content: str | list[OCRTextPart]


class OCRChoice(AppModel):
    message: OCRMessage
    finish_reason: str | None = None


class OCRCompletion(AppModel):
    choices: list[OCRChoice] = Field(min_length=1)
