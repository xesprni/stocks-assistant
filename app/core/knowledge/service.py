"""知识库服务

基于 Markdown 文件的个人知识库，提供：
- 目录树浏览
- 文件内容读取
- 文件/URL 保存
- 知识图谱构建（基于 Markdown 内部链接）

知识库目录结构：workspace/knowledge/**/*.md
"""

import errno
import logging
import os
import re
import stat
from contextlib import contextmanager, suppress
from itertools import islice
from pathlib import Path
from urllib.parse import unquote, urlparse

import httpx

from app.constants.common import OperationStatus
from app.constants.knowledge import (
    KNOWLEDGE_FETCH_TIMEOUT_SECONDS,
    MAX_KNOWLEDGE_DEPTH,
    MAX_KNOWLEDGE_ENTRIES,
    MAX_KNOWLEDGE_FILE_BYTES,
    MAX_KNOWLEDGE_FILENAME_CHARS,
    MAX_KNOWLEDGE_GRAPH_BYTES,
    MAX_KNOWLEDGE_LINKS,
    MAX_KNOWLEDGE_NAME_ATTEMPTS,
    MAX_KNOWLEDGE_TITLE_BYTES,
)
from app.constants.knowledge import (
    MAX_KNOWLEDGE_CHARS as MAX_KNOWLEDGE_CHARS,
)
from app.constants.knowledge import (
    MAX_URL_BYTES as MAX_URL_BYTES,
)
from app.constants.knowledge import (
    TEXT_EXTENSIONS as TEXT_EXTENSIONS,
)
from app.core.html_text import HTMLTextExtractor
from app.core.public_http import fetch_public
from app.schemas.knowledge import (
    KnowledgeContent,
    KnowledgeDirectory,
    KnowledgeFileEntry,
    KnowledgeGraph,
    KnowledgeLink,
    KnowledgeNode,
    KnowledgeSaveResponse,
    KnowledgeStats,
    KnowledgeTree,
)

logger = logging.getLogger("stocks-assistant.knowledge")


class _HTMLTextExtractor(HTMLTextExtractor):
    block_tags = frozenset(
        [
            "article",
            "aside",
            "blockquote",
            "br",
            "div",
            "footer",
            "h1",
            "h2",
            "h3",
            "h4",
            "h5",
            "h6",
            "header",
            "li",
            "main",
            "p",
            "pre",
            "section",
            "table",
            "tr",
        ]
    )
    capture_title = True


class KnowledgeService:
    """知识库服务

    管理 workspace/knowledge/ 目录下的 Markdown 知识文件。
    """

    def __init__(self, workspace_root: str):
        self.workspace_root = workspace_root
        self.knowledge_dir = os.path.join(workspace_root, "knowledge")
        self.knowledge_path = Path(self.knowledge_dir).absolute()

    @contextmanager
    def _directory(self, relative: Path, *, create: bool = False):
        if (
            relative.is_absolute()
            or ".." in relative.parts
            or len(relative.parts) > MAX_KNOWLEDGE_DEPTH
        ):
            raise ValueError("invalid knowledge directory")
        # 目录描述符固定每一层；即使扫描后有目录被替换为链接，读写也不能离开工作区。
        flags = os.O_DIRECTORY | os.O_RDONLY | os.O_NOFOLLOW
        fd = os.open(self.workspace_root, flags)
        try:
            for part in ("knowledge", *relative.parts):
                if create:
                    with suppress(FileExistsError):
                        os.mkdir(part, mode=0o700, dir_fd=fd)
                try:
                    child = os.open(part, flags, dir_fd=fd)
                except OSError as exc:
                    if exc.errno in {errno.ELOOP, errno.ENOTDIR}:
                        raise ValueError("Invalid knowledge directory") from exc
                    raise
                os.close(fd)
                fd = child
            yield fd
        finally:
            os.close(fd)

    def _entries(self):
        remaining = MAX_KNOWLEDGE_ENTRIES

        def walk(directory: Path):
            nonlocal remaining
            if remaining <= 0:
                return
            with self._directory(directory) as fd, os.scandir(fd) as entries:
                names = sorted(islice(entries, remaining), key=lambda item: item.name)
                remaining -= len(names)
                for entry in names:
                    if entry.name.startswith("."):
                        continue
                    rel = directory / entry.name
                    try:
                        if (
                            entry.is_dir(follow_symlinks=False)
                            and len(rel.parts) <= MAX_KNOWLEDGE_DEPTH
                        ):
                            yield rel, None
                            yield from walk(rel)
                        elif entry.name.endswith(".md") and entry.is_file(follow_symlinks=False):
                            yield rel, entry.stat(follow_symlinks=False).st_size
                    except (OSError, ValueError):
                        continue

        with suppress(FileNotFoundError, NotADirectoryError, ValueError):
            yield from walk(Path("."))

    def markdown_files(self):
        for relative, size in self._entries():
            if size is not None and size <= MAX_KNOWLEDGE_FILE_BYTES:
                yield self.knowledge_path / relative

    def _read(self, rel: Path, *, title: bool = False) -> str:
        if rel.is_absolute() or ".." in rel.parts or not rel.name:
            raise ValueError("invalid path")
        with self._directory(rel.parent) as fd:
            try:
                handle = os.open(rel.name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=fd)
            except OSError as exc:
                if isinstance(exc, FileNotFoundError):
                    raise
                raise ValueError("Invalid knowledge file") from exc
            with os.fdopen(handle, "rb") as stream:
                info = os.fstat(stream.fileno())
                if not stat.S_ISREG(info.st_mode):
                    raise ValueError("Invalid knowledge file")
                if title:
                    return (
                        stream.readline(MAX_KNOWLEDGE_TITLE_BYTES)
                        .decode("utf-8", "replace")
                        .strip()
                    )
                if info.st_size > MAX_KNOWLEDGE_FILE_BYTES:
                    raise ValueError("Knowledge file is too large")
                data = stream.read(MAX_KNOWLEDGE_FILE_BYTES + 1)
                if len(data) > MAX_KNOWLEDGE_FILE_BYTES:
                    raise ValueError("Knowledge file is too large")
                return data.decode("utf-8")

    def list_tree(self) -> KnowledgeTree:
        result = KnowledgeTree(
            root_files=[], tree=[], stats=KnowledgeStats(pages=0, size=0), enabled=True
        )
        directories = {Path("."): (result.root_files, result.tree)}
        for path, size in self._entries():
            files, children = directories[path.parent]
            if size is None:
                directory = KnowledgeDirectory(dir=path.name, files=[], children=[])
                children.append(directory)
                directories[path] = (directory.files, directory.children)
            else:
                title = path.stem
                with suppress(OSError, ValueError):
                    first = self._read(path, title=True)
                    if first.startswith("# "):
                        title = first[2:].strip()
                result.stats.pages += 1
                result.stats.size += size
                files.append(KnowledgeFileEntry(name=path.name, title=title, size=size))
        return result

    def read_file(self, rel_path: str) -> KnowledgeContent:
        return KnowledgeContent(content=self._read(Path(rel_path)), path=rel_path)

    def save_text_file(
        self,
        filename: str,
        content: str,
        directory: str | None = None,
        *,
        source_url: str | None = None,
    ) -> KnowledgeSaveResponse:
        """Save user-provided text as a Markdown knowledge file."""
        if not isinstance(content, str) or not content.strip():
            raise ValueError("content is required")
        if len(content) > MAX_KNOWLEDGE_CHARS:
            raise ValueError(f"content is too large; limit is {MAX_KNOWLEDGE_CHARS} characters")

        safe_name = self._markdown_filename(filename)
        rel_dir = self._safe_directory(directory)
        title = Path(safe_name).stem.replace("-", " ").replace("_", " ").strip() or "Knowledge"
        document = self._format_markdown_document(
            title=title, content=content, source_url=source_url
        )
        data = document.encode("utf-8")
        directory_path = Path(rel_dir)
        with self._directory(directory_path, create=True) as fd:
            for index in range(1, MAX_KNOWLEDGE_NAME_ATTEMPTS):
                name = safe_name if index == 1 else f"{Path(safe_name).stem}-{index}.md"
                try:
                    handle = os.open(
                        name, os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_WRONLY, 0o600, dir_fd=fd
                    )
                except FileExistsError:
                    continue
                with os.fdopen(handle, "wb") as stream:
                    stream.write(data)
                break
            else:
                raise ValueError("unable to allocate a unique filename")
        rel_saved = (directory_path / name).as_posix()
        size = len(data)
        logger.info("Saved knowledge file: %s", rel_saved)
        return KnowledgeSaveResponse(
            status=OperationStatus.OK, path=rel_saved, size=size, source=source_url
        )

    def save_url(
        self, url: str, filename: str | None = None, directory: str | None = None
    ) -> KnowledgeSaveResponse:
        """Fetch an HTTP(S) URL and save its readable content as Markdown."""
        parsed = urlparse(url)
        if parsed.scheme not in {"http", "https"} or not parsed.netloc:
            raise ValueError("url must be an absolute http(s) URL")

        content_type, raw, final_url = self._fetch_url(url)
        charset = self._charset_from_content_type(content_type) or "utf-8"
        text = raw.decode(charset, errors="replace").replace("\x00", "")
        if len(text) > MAX_KNOWLEDGE_CHARS:
            text = text[:MAX_KNOWLEDGE_CHARS] + "\n\n[Content truncated while importing URL.]"

        final_parsed = urlparse(final_url)
        ext = Path(final_parsed.path).suffix.lower()
        title = ""
        if "html" in content_type.lower() or ext in {".html", ".htm", ""}:
            extractor = _HTMLTextExtractor()
            extractor.feed(text)
            title = extractor.title
            text = extractor.text or text

        target_name = filename or self._filename_from_url(final_url, title)
        return self.save_text_file(target_name, text, directory, source_url=final_url)

    def _fetch_url(self, url: str) -> tuple[str, bytes, str]:
        try:
            response = fetch_public(
                url, max_bytes=MAX_URL_BYTES, timeout=KNOWLEDGE_FETCH_TIMEOUT_SECONDS
            )
        except httpx.HTTPError as exc:
            raise ValueError(f"Unable to fetch URL: {exc}") from exc
        return response.headers.get("content-type", ""), response.content, str(response.url)

    def _safe_directory(self, directory: str | None) -> str:
        if not directory:
            return ""
        parts = []
        for raw_part in directory.replace("\\", "/").split("/"):
            part = self._safe_name(raw_part)
            if part:
                parts.append(part)
        return "/".join(parts)

    def _markdown_filename(self, filename: str) -> str:
        raw = Path(filename or "knowledge.md").name.strip()
        stem = self._safe_name(Path(raw).stem) or "knowledge"
        suffix = Path(raw).suffix.lower()
        if suffix and suffix not in TEXT_EXTENSIONS:
            raise ValueError(f"unsupported file type: {suffix}")
        return f"{stem}.md"

    def _filename_from_url(self, url: str, title: str = "") -> str:
        parsed = urlparse(url)
        name = unquote(Path(parsed.path).name or "").strip()
        if name:
            return name
        if title:
            return f"{title}.md"
        return f"{parsed.netloc}.md"

    def _safe_name(self, value: str) -> str:
        normalized = re.sub(r"\s+", "-", value.strip())
        normalized = re.sub(r"[^\w.\-]+", "-", normalized, flags=re.UNICODE)
        normalized = normalized.strip(".-")
        return normalized[:MAX_KNOWLEDGE_FILENAME_CHARS]

    def _format_markdown_document(self, title: str, content: str, source_url: str | None) -> str:
        body = content.replace("\r\n", "\n").replace("\r", "\n").replace("\x00", "").strip()
        prefix = ""
        if not body.lstrip().startswith("#"):
            prefix = f"# {title}\n\n"
        if source_url:
            source_block = f"> Source: {source_url}\n\n"
            if prefix:
                return f"{prefix}{source_block}{body}\n"
            return f"{source_block}{body}\n"
        return f"{prefix}{body}\n"

    def _charset_from_content_type(self, content_type: str) -> str | None:
        match = re.search(r"charset=([^;\s]+)", content_type, flags=re.IGNORECASE)
        return match.group(1).strip("\"'") if match else None

    def build_graph(self) -> KnowledgeGraph:
        """构建知识图谱（基于 Markdown 内部链接 [[target]] 或 [text](target.md)）"""
        knowledge_path = Path(self.knowledge_dir)
        if not knowledge_path.is_dir():
            return KnowledgeGraph(nodes=[], links=[])
        nodes, links = {}, []
        link_re = re.compile(r"\[([^\]]*)\]\(([^)]+\.md)\)")
        budget = MAX_KNOWLEDGE_GRAPH_BYTES
        for relative, size in self._entries():
            if size is None or size > min(budget, MAX_KNOWLEDGE_FILE_BYTES):
                continue
            budget -= size
            md_file = knowledge_path / relative
            rel = relative.as_posix()
            if rel in ("index.md", "log.md"):
                continue
            parts = rel.split("/")
            category = parts[0] if len(parts) > 1 else "root"
            title = md_file.stem.replace("-", " ").title()
            try:
                content = self._read(relative)
                first_line = content.strip().split("\n")[0]
                if first_line.startswith("# "):
                    title = first_line[2:].strip()
                for match in islice(link_re.finditer(content), MAX_KNOWLEDGE_LINKS - len(links)):
                    resolved = Path(os.path.normpath(md_file.parent / match.group(2)))
                    try:
                        target_rel = str(resolved.relative_to(knowledge_path))
                    except ValueError:
                        continue
                    if target_rel != rel:
                        links.append(KnowledgeLink(source=rel, target=target_rel))
            except Exception:
                pass
            nodes[rel] = KnowledgeNode(id=rel, label=title, category=category)
        valid_ids = set(nodes.keys())
        seen, deduped = set(), []
        for link in links:
            if link.source in valid_ids and link.target in valid_ids:
                key = tuple(sorted([link.source, link.target]))
                if key not in seen:
                    seen.add(key)
                    deduped.append(link)
        return KnowledgeGraph(nodes=list(nodes.values()), links=deduped)
