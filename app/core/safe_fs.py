"""安全文件系统边界辅助工具。

使用 dir_fd 逐级遍历目录并附加 O_NOFOLLOW / O_NONBLOCK 与 S_ISREG 检查，
防止路径穿越、符号链接逃逸、FIFO 阻塞和大文件内存打满。
"""

from __future__ import annotations

import errno
import os
import stat
from collections.abc import Iterator
from contextlib import contextmanager, suppress
from pathlib import Path

_dir_flags = os.O_DIRECTORY | os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0)
_read_flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0)
_write_flags = (
    os.O_WRONLY
    | os.O_CREAT
    | os.O_TRUNC
    | getattr(os, "O_NOFOLLOW", 0)
    | getattr(os, "O_NONBLOCK", 0)
)


def validate_relative_path(raw_path: str | Path) -> Path:
    """校验相对路径不包含 NUL 字节、绝对路径或上级穿越段。"""
    text = str(raw_path)
    if not text or "\x00" in text:
        raise ValueError("Invalid path")
    # 兼容 Windows 风格反斜杠输入，避免拼接后产生意外分段。
    normalized = text.replace("\\", "/")
    rel = Path(normalized)
    if rel.is_absolute() or any(part == ".." for part in rel.parts):
        raise ValueError("Path traversal is not allowed")
    clean_parts = tuple(part for part in rel.parts if part not in {"", "."})
    if not clean_parts:
        raise ValueError("Invalid path")
    return Path(*clean_parts)


def resolve_within_root(
    root: Path,
    relative_path: str | Path,
    *,
    allowed_suffixes: frozenset[str] | None = None,
) -> tuple[Path, Path]:
    """解析路径并确保其严格位于指定根目录内，返回 (解析后绝对路径, 规范相对路径)。"""
    root_resolved = root.resolve()
    rel = validate_relative_path(relative_path)
    resolved = (root_resolved / rel).resolve()
    if not resolved.is_relative_to(root_resolved):
        raise PermissionError("Path outside allowed directory")
    canonical_rel = resolved.relative_to(root_resolved)
    if not canonical_rel.parts:
        raise ValueError("Path cannot point to directory root")
    if allowed_suffixes is not None and resolved.suffix.lower() not in allowed_suffixes:
        raise ValueError(f"Unsupported file type: {resolved.suffix or '(none)'}")
    # 额外核对原始相对路径分段，避免目录内符号链接重定向到同目录其他文件。
    if rel != canonical_rel:
        raise PermissionError("Symbolic links are not allowed")
    return resolved, canonical_rel


@contextmanager
def _open_parent_dir_fd(
    root: Path,
    rel_parts: tuple[str, ...],
    *,
    create: bool = False,
) -> Iterator[int]:
    root_resolved = root.resolve()
    if create:
        root_resolved.mkdir(parents=True, exist_ok=True)
    fd = os.open(root_resolved, _dir_flags)
    try:
        for part in rel_parts[:-1]:
            if create:
                with suppress(FileExistsError):
                    os.mkdir(part, mode=0o700, dir_fd=fd)
            try:
                child = os.open(part, _dir_flags, dir_fd=fd)
            except OSError as exc:
                if exc.errno in {errno.ELOOP, errno.ENOTDIR}:
                    raise PermissionError("Symbolic links are not allowed") from exc
                raise
            os.close(fd)
            fd = child
        yield fd
    finally:
        os.close(fd)


def safe_read_bytes(
    root: Path,
    relative_path: str | Path,
    *,
    max_bytes: int,
    allowed_suffixes: frozenset[str] | None = None,
) -> bytes:
    """在根目录边界内安全读取普通文件字节，拒绝符号链接、非普通文件与超长内容。"""
    _, rel = resolve_within_root(root, relative_path, allowed_suffixes=allowed_suffixes)
    with _open_parent_dir_fd(root, rel.parts, create=False) as dir_fd:
        try:
            file_fd = os.open(rel.parts[-1], _read_flags, dir_fd=dir_fd)
        except OSError as exc:
            if exc.errno == errno.ELOOP:
                raise PermissionError("Symbolic links are not allowed") from exc
            raise
        try:
            st = os.fstat(file_fd)
            if not stat.S_ISREG(st.st_mode):
                raise PermissionError("Target is not a regular file")
            if st.st_size > max_bytes:
                raise ValueError(f"File exceeds maximum allowed size ({max_bytes} bytes)")
            chunks: list[bytes] = []
            total = 0
            while True:
                chunk = os.read(file_fd, min(65536, max_bytes - total + 1))
                if not chunk:
                    break
                total += len(chunk)
                if total > max_bytes:
                    raise ValueError(f"File exceeds maximum allowed size ({max_bytes} bytes)")
                chunks.append(chunk)
            return b"".join(chunks)
        finally:
            os.close(file_fd)


def safe_read_text(
    root: Path,
    relative_path: str | Path,
    *,
    max_bytes: int,
    encoding: str = "utf-8",
    allowed_suffixes: frozenset[str] | None = None,
) -> str:
    """在根目录边界内安全读取 UTF-8 文本文件。"""
    raw = safe_read_bytes(
        root,
        relative_path,
        max_bytes=max_bytes,
        allowed_suffixes=allowed_suffixes,
    )
    return raw.decode(encoding)


def safe_write_bytes(
    root: Path,
    relative_path: str | Path,
    data: bytes,
    *,
    max_bytes: int | None = None,
    allowed_suffixes: frozenset[str] | None = None,
    create_parents: bool = True,
    mode: int = 0o600,
) -> Path:
    """在根目录边界内安全写入普通文件，拒绝通过符号链接覆写目标。"""
    if max_bytes is not None and len(data) > max_bytes:
        raise ValueError(f"Content exceeds maximum allowed size ({max_bytes} bytes)")
    resolved, rel = resolve_within_root(root, relative_path, allowed_suffixes=allowed_suffixes)
    with _open_parent_dir_fd(root, rel.parts, create=create_parents) as dir_fd:
        try:
            file_fd = os.open(rel.parts[-1], _write_flags, mode=mode, dir_fd=dir_fd)
        except OSError as exc:
            if exc.errno == errno.ELOOP:
                raise PermissionError("Symbolic links are not allowed") from exc
            raise
        try:
            st = os.fstat(file_fd)
            if not stat.S_ISREG(st.st_mode):
                raise PermissionError("Target is not a regular file")
            view = memoryview(data)
            written = 0
            while written < len(data):
                count = os.write(file_fd, view[written:])
                if count <= 0:
                    raise OSError("Short write")
                written += count
        finally:
            os.close(file_fd)
    return resolved


def safe_write_text(
    root: Path,
    relative_path: str | Path,
    content: str,
    *,
    max_bytes: int | None = None,
    encoding: str = "utf-8",
    allowed_suffixes: frozenset[str] | None = None,
    create_parents: bool = True,
    mode: int = 0o600,
) -> Path:
    """在根目录边界内安全写入文本文件。"""
    return safe_write_bytes(
        root,
        relative_path,
        content.encode(encoding),
        max_bytes=max_bytes,
        allowed_suffixes=allowed_suffixes,
        create_parents=create_parents,
        mode=mode,
    )


def safe_unlink(
    root: Path,
    relative_path: str | Path,
    *,
    allowed_suffixes: frozenset[str] | None = None,
) -> bool:
    """在根目录边界内安全删除普通文件，拒绝删除符号链接或目录。"""
    _, rel = resolve_within_root(root, relative_path, allowed_suffixes=allowed_suffixes)
    try:
        with _open_parent_dir_fd(root, rel.parts, create=False) as dir_fd:
            leaf = rel.parts[-1]
            try:
                st = os.lstat(leaf, dir_fd=dir_fd)
            except FileNotFoundError:
                return False
            if stat.S_ISLNK(st.st_mode):
                raise PermissionError("Symbolic links are not allowed")
            if stat.S_ISDIR(st.st_mode):
                raise ValueError("Cannot delete a directory as a file")
            if not stat.S_ISREG(st.st_mode):
                raise PermissionError("Target is not a regular file")
            os.unlink(leaf, dir_fd=dir_fd)
            return True
    except FileNotFoundError:
        return False
