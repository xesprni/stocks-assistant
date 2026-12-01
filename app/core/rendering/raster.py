"""工作区图片读取和解码校验，供视觉检查、OCR 和生图共用。"""

import io
import os
import stat
from dataclasses import dataclass
from pathlib import Path

from PIL import Image

from app.constants.tools import MAX_IMAGE_BYTES, MAX_IMAGE_PIXELS
from app.core.tools.paths import resolve_workspace_path


@dataclass(frozen=True)
class RasterImage:
    data: bytes
    mime_type: str
    width: int
    height: int


def inspect_raster(data: bytes, max_pixels: int = MAX_IMAGE_PIXELS) -> RasterImage:
    try:
        with Image.open(io.BytesIO(data), formats=("PNG", "JPEG")) as picture:
            width, height = picture.size
            if width * height > max_pixels:
                raise ValueError("Image exceeds the pixel limit; use a smaller image or crop")
            if getattr(picture, "n_frames", 1) != 1:
                raise ValueError("Animated images are not supported")
            mime_type = "image/png" if picture.format == "PNG" else "image/jpeg"
            picture.verify()
        # verify 校验容器，重新打开并解码可识别截断的像素数据。
        with Image.open(io.BytesIO(data), formats=("PNG", "JPEG")) as picture:
            picture.load()
    except (OSError, SyntaxError, Image.DecompressionBombError) as exc:
        raise ValueError("Invalid PNG or JPEG image") from exc
    return RasterImage(data, mime_type, width, height)


def read_workspace_image(
    workspace: Path, path: str, max_bytes: int = MAX_IMAGE_BYTES, max_pixels: int = MAX_IMAGE_PIXELS
) -> tuple[str, RasterImage]:
    target = resolve_workspace_path(workspace, path)
    if not target.is_file():
        raise ValueError("Image file not found")
    # 只从普通文件有界读取，打开时防止末级文件被替换为软链接或阻塞设备。
    flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0)
    with os.fdopen(os.open(target, flags), "rb") as handle:
        if not stat.S_ISREG(os.fstat(handle.fileno()).st_mode):
            raise ValueError("Expected a regular image file")
        data = handle.read(max_bytes + 1)
    if len(data) > max_bytes:
        raise ValueError("Image exceeds the file size limit; use a smaller image or crop")
    return target.relative_to(workspace.resolve()).as_posix(), inspect_raster(data, max_pixels)
