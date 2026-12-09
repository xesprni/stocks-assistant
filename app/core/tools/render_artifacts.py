"""Resolve private rendering artifacts without exposing arbitrary workspace files."""

import tempfile
import uuid
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from re import fullmatch

from app.constants.rendering import (
    _IMAGE_FILES as _IMAGE_FILES,
)
from app.core.tools.paths import resolve_workspace_path


@contextmanager
def new_image_artifact(workspace: Path) -> Iterator[tuple[Path, Path]]:
    """给制图和生图提供相同的私有产物路径；文件全部写完后一次发布。"""
    if workspace.is_symlink() or workspace.parent.is_symlink():
        raise ValueError("Invalid user workspace")
    for directory in (workspace / "artifacts", workspace / "artifacts/renderings"):
        if directory.is_symlink():
            raise ValueError(
                "Rendering directories cannot be symbolic links outside workspace or inside it"
            )
    base = resolve_workspace_path(workspace, "artifacts/renderings")
    base.mkdir(parents=True, exist_ok=True)
    final_dir = base / uuid.uuid4().hex
    with tempfile.TemporaryDirectory(prefix=".render-", dir=base) as scratch:
        work = Path(scratch)
        yield work, final_dir
        work.rename(final_dir)


def rendered_image_path(workspace_dir: str, artifact_id: str, filename: str) -> Path:
    if fullmatch(r"[0-9a-f]{32}", artifact_id) is None or filename not in _IMAGE_FILES:
        raise ValueError("Invalid rendering artifact")
    workspace = Path(workspace_dir).expanduser()
    # 用户目录、制图目录和文件均禁止符号链接，避免跨用户读取或文件类型替换。
    if workspace.is_symlink() or workspace.parent.is_symlink():
        raise ValueError("Invalid user workspace")
    root = workspace.resolve(strict=True)
    candidate = root
    for component in ("artifacts", "renderings", artifact_id, filename):
        candidate /= component
        if candidate.is_symlink():
            raise ValueError("Rendering artifact cannot be a symbolic link")
    resolved = candidate.resolve(strict=True)
    if not resolved.is_relative_to(root) or not resolved.is_file():
        raise ValueError("Invalid rendering artifact")
    return resolved
