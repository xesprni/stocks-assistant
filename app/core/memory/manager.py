import asyncio
import hashlib
import json
import logging
import math
import re
import threading
from datetime import datetime
from pathlib import Path
from typing import Any

from app.constants.memory import MAX_MEMORY_FILE_BYTES, MEMORY_ALLOWED_SUFFIXES
from app.core.memory.chunker import TextChunker
from app.core.memory.config import MemoryConfig
from app.core.memory.embedding import (
    EmbeddingProvider,
    EmbeddingUnavailableError,
)
from app.core.memory.storage import MemoryChunk, MemoryStorage, SearchResult
from app.core.memory.summarizer import MemoryFlushManager, create_memory_files_if_needed
from app.core.safe_fs import (
    resolve_within_root,
    safe_read_text,
    safe_unlink,
    safe_write_text,
    validate_relative_path,
)
from app.schemas.memory import MemoryClearResult, MemoryDeleteResult, MemoryStatusResponse

logger = logging.getLogger("stocks-assistant.memory")


class MemoryManager:
    """记忆管理器 - 长期记忆的高层接口

    核心功能：
    - 混合搜索：向量搜索（语义）+ 关键词搜索（FTS5），加权融合
    - 时序衰减：带有日期的每日记忆文件按指数衰减降低权重
    - 增量同步：基于文件哈希检测变更，仅重新索引有变化的文件
    - 记忆写入：支持添加新的记忆内容（自动分块和向量化）
    - 记忆刷新：上下文裁剪时异步摘要写入每日记忆文件
    """

    def __init__(
        self,
        config: MemoryConfig | None = None,
        embedding_provider: EmbeddingProvider | None = None,
        llm_provider=None,
    ):
        self.config = config or MemoryConfig()
        self.owner_user_id = self.config.owner_user_id

        db_path = self.config.get_db_path()
        self.storage = MemoryStorage(db_path)
        self._index_lock = threading.RLock()
        self._pending_embeddings: set[str] = set()

        self.chunker = TextChunker(
            max_tokens=self.config.chunk_max_tokens,
            overlap_tokens=self.config.chunk_overlap_tokens,
        )

        # 仅接受外部注入的 EmbeddingProvider（由应用 SQLite 有效配置组装），不再读取环境变量回退。
        self.embedding_provider = embedding_provider
        if self.embedding_provider is None:
            logger.info(
                "[MemoryManager] Memory will work with keyword search only (no vector search)"
            )

        workspace_dir = self.config.get_workspace()
        self.flush_manager = MemoryFlushManager(
            workspace_dir=workspace_dir,
            llm_provider=llm_provider,
        )

        self._init_workspace()
        # 首次检索前至少同步一次，确保进程启动前已存在的用户知识也进入索引。
        self._dirty = True

    def _init_workspace(self):
        memory_dir = self.config.get_memory_dir()
        memory_dir.mkdir(parents=True, exist_ok=True)
        workspace_dir = self.config.get_workspace()
        create_memory_files_if_needed(workspace_dir)

    async def search(
        self,
        query: str,
        user_id: str | None = None,
        max_results: int | None = None,
        min_score: float | None = None,
        include_shared: bool = True,
    ) -> list[SearchResult]:
        """混合搜索记忆（向量 + 关键词，加权融合 + 时序衰减）"""
        max_results = max_results or self.config.max_results
        min_score = min_score or self.config.min_score

        scopes = []
        if include_shared:
            scopes.append("shared")
        if user_id:
            scopes.append("user")
        if not scopes:
            return []

        retry_embeddings = self._pending_embeddings and not self._embedding_in_cooldown()
        if self.config.sync_on_search and (self._dirty or retry_embeddings):
            await self.sync()

        return await asyncio.to_thread(
            self._search_sync,
            query,
            user_id,
            scopes,
            max_results,
            min_score,
        )

    def _search_sync(
        self,
        query: str,
        user_id: str | None,
        scopes: list[str],
        max_results: int,
        min_score: float,
    ) -> list[SearchResult]:
        """在线程池执行 embedding 与 SQLite 检索，避免阻塞 API 事件循环。"""
        vector_results = []
        embedding_provider = self.embedding_provider
        vector_available = embedding_provider is not None and not self._embedding_in_cooldown()
        if vector_available and embedding_provider is not None:
            try:
                query_embedding = embedding_provider.embed(query)
                vector_results = self.storage.search_vector(
                    query_embedding=query_embedding,
                    user_id=user_id,
                    scopes=scopes,
                    limit=max_results * 2,
                )
                logger.info("[MemoryManager] Vector search found %s results", len(vector_results))
            except Exception as e:
                vector_available = False
                logger.warning("[MemoryManager] Vector search failed: %s", e)

        keyword_results = self.storage.search_keyword(
            query=query,
            user_id=user_id,
            scopes=scopes,
            limit=max_results * 2,
        )
        logger.info("[MemoryManager] Keyword search found %s results", len(keyword_results))

        merged = self._merge_results(
            vector_results,
            keyword_results,
            self.config.vector_weight,
            # 向量接口不可用时，关键词结果使用完整权重，避免被混合权重误过滤。
            self.config.keyword_weight if vector_available else 1.0,
        )
        filtered = [r for r in merged if r.score >= min_score]
        return filtered[:max_results]

    async def add_memory(
        self,
        content: str,
        user_id: str | None = None,
        scope: str = "shared",
        source: str = "memory",
        path: str | None = None,
        metadata: dict[str, Any] | None = None,
    ):
        """添加新的记忆内容（追加到固定文件后重新索引）"""
        await asyncio.to_thread(
            self._add_memory_sync,
            content,
            user_id,
            scope,
            source,
            path,
            metadata,
        )

    def _resolve_memory_file_boundary(
        self,
        path: str,
        *,
        user_id: str | None = None,
        scope: str = "shared",
    ) -> tuple[Path, Path, Path]:
        """在服务层强制校验记忆文件归属目录、.md 后缀与无符号链接边界。"""
        workspace_dir = self.config.get_workspace().resolve()
        rel = validate_relative_path(path)
        resolved = (workspace_dir / rel).resolve()
        if not resolved.is_relative_to(workspace_dir):
            raise PermissionError("Memory path outside workspace")

        effective_owner = self.owner_user_id or (user_id if scope == "user" else None)
        if self.owner_user_id and user_id and user_id != self.owner_user_id:
            raise PermissionError("Cannot access another user's memory")

        if effective_owner:
            if any(sep in effective_owner for sep in ("/", "\\", "..")):
                raise ValueError("Invalid user_id")
            user_root = (workspace_dir / "memory" / "users" / effective_owner).resolve()
            if not resolved.is_relative_to(user_root):
                raise PermissionError("Memory path outside current user's memory directory")
            resolved, canonical_sub = resolve_within_root(
                user_root,
                resolved.relative_to(user_root),
                allowed_suffixes=MEMORY_ALLOWED_SUFFIXES,
            )
            return user_root, canonical_sub, resolved

        resolved, canonical_rel = resolve_within_root(
            workspace_dir,
            rel,
            allowed_suffixes=MEMORY_ALLOWED_SUFFIXES,
        )
        if canonical_rel.as_posix() == "MEMORY.md":
            return workspace_dir, Path("MEMORY.md"), resolved
        memory_root = (workspace_dir / "memory").resolve()
        if not resolved.is_relative_to(memory_root):
            raise PermissionError("Memory path outside memory directory")
        return memory_root, resolved.relative_to(memory_root), resolved

    def _add_memory_sync(
        self,
        content: str,
        user_id: str | None,
        scope: str,
        source: str,
        path: str | None,
        metadata: dict[str, Any] | None,
    ) -> None:
        if not content.strip():
            return

        effective_owner = self.owner_user_id or (user_id if scope == "user" else None)
        if not path:
            path = f"memory/users/{effective_owner}/MEMORY.md" if effective_owner else "MEMORY.md"

        allowed_root, sub_rel, file_path = self._resolve_memory_file_boundary(
            path, user_id=user_id, scope=scope
        )

        # add_memory 现在在线程池执行，同一文件的“读旧内容 → 追加 → 重建索引”
        # 必须整体串行，否则两个并发追加会互相覆盖。RLock 允许索引阶段重入。
        with self._index_lock:
            try:
                existing = safe_read_text(
                    allowed_root,
                    sub_rel,
                    max_bytes=MAX_MEMORY_FILE_BYTES,
                    allowed_suffixes=MEMORY_ALLOWED_SUFFIXES,
                )
            except FileNotFoundError:
                existing = ""
            timestamp = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
            entry = f"## {timestamp}\n\n{content.strip()}\n"
            separator = "\n" if existing.strip() else ""
            if existing and not existing.endswith("\n"):
                existing += "\n"
            safe_write_text(
                allowed_root,
                sub_rel,
                f"{existing}{separator}{entry}",
                max_bytes=MAX_MEMORY_FILE_BYTES,
                allowed_suffixes=MEMORY_ALLOWED_SUFFIXES,
                create_parents=True,
            )

            # 同一文件追加后整文件重建索引，避免旧 chunk 行号与新内容失配。
            self._sync_file_sync(file_path, source, scope, user_id, metadata=metadata)

    async def sync(self, force: bool = False):
        """同步记忆文件到索引

        扫描工作空间中的 MEMORY.md、memory/、knowledge/ 目录，
        在线程池完成磁盘枚举与增量索引，避免阻塞事件循环。
        """
        await asyncio.to_thread(self._sync_all_sync, force)

    def _sync_all_sync(self, force: bool = False) -> None:
        workspace_dir = self.config.get_workspace().resolve()
        for path in tuple(self._pending_embeddings):
            if not (workspace_dir / path).is_file():
                self._pending_embeddings.discard(path)

        from app.core.knowledge.service import KnowledgeService

        if self.owner_user_id:
            user_memory_dir = workspace_dir / "memory" / "users" / self.owner_user_id
            if user_memory_dir.exists():
                for file_path in user_memory_dir.rglob("*.md"):
                    if file_path.is_symlink() or any(
                        part.startswith(".") for part in file_path.relative_to(workspace_dir).parts
                    ):
                        continue
                    self._sync_file_sync(file_path, "memory", "user", self.owner_user_id)
            user_workspace = workspace_dir / "users" / self.owner_user_id
            user_memory_file = user_workspace / "MEMORY.md"
            if user_memory_file.exists() and not user_memory_file.is_symlink():
                self._sync_file_sync(user_memory_file, "memory", "user", self.owner_user_id)
            user_memory_dir = user_workspace / "memory"
            if user_memory_dir.exists():
                for file_path in user_memory_dir.rglob("*.md"):
                    if file_path.is_symlink() or any(
                        part.startswith(".") for part in file_path.relative_to(workspace_dir).parts
                    ):
                        continue
                    self._sync_file_sync(file_path, "memory", "user", self.owner_user_id)
            for file_path in KnowledgeService(str(user_workspace)).markdown_files():
                self._sync_file_sync(file_path, "knowledge", "user", self.owner_user_id)
            self._dirty = False
            return

        memory_file = workspace_dir / "MEMORY.md"
        if memory_file.exists() and not memory_file.is_symlink():
            self._sync_file_sync(memory_file, "memory", "shared", None)

        memory_dir = workspace_dir / "memory"
        if memory_dir.exists():
            for file_path in memory_dir.rglob("*.md"):
                if file_path.is_symlink() or any(
                    part.startswith(".") for part in file_path.relative_to(workspace_dir).parts
                ):
                    continue
                rel_path = file_path.relative_to(workspace_dir)
                parts = rel_path.parts

                if "daily" in parts:
                    if "users" in parts or len(parts) > 3:
                        user_idx = parts.index("daily") + 1
                        user_id = parts[user_idx] if user_idx < len(parts) else None
                        scope = "user"
                    else:
                        user_id = None
                        scope = "shared"
                elif "users" in parts:
                    user_idx = parts.index("users") + 1
                    user_id = parts[user_idx] if user_idx < len(parts) else None
                    scope = "user"
                else:
                    user_id = None
                    scope = "shared"

                self._sync_file_sync(file_path, "memory", scope, user_id)

        for file_path in KnowledgeService(str(workspace_dir)).markdown_files():
            self._sync_file_sync(file_path, "knowledge", "shared", None)

        self._dirty = False

    async def index_file(
        self,
        file_path: Path,
        *,
        source: str,
        scope: str = "user",
        user_id: str | None = None,
        metadata: dict[str, Any] | None = None,
    ) -> None:
        """增量索引一个已写入工作空间的文件。"""
        workspace_dir = self.config.get_workspace().resolve()
        resolved = file_path.resolve()
        if not resolved.is_relative_to(workspace_dir):
            raise ValueError("Index path outside workspace")
        effective_user_id = user_id or self.owner_user_id
        if self.owner_user_id and effective_user_id != self.owner_user_id:
            raise ValueError("Cannot index another user's file")
        # 只规范化受信任的工作区根（例如 macOS /var 别名），保留后续路径的链接信息。
        lexical = file_path.absolute()
        original_root = self.config.get_workspace().absolute()
        relative = (
            lexical.relative_to(original_root)
            if lexical.is_relative_to(original_root)
            else lexical.relative_to(workspace_dir)
        )
        await self._sync_file(
            workspace_dir / relative, source, scope, effective_user_id, metadata=metadata
        )

    async def _sync_file(
        self,
        file_path: Path,
        source: str,
        scope: str,
        user_id: str | None,
        metadata: dict[str, Any] | None = None,
    ):
        """同步单个文件到索引（基于哈希的增量更新）"""
        await asyncio.to_thread(self._sync_file_sync, file_path, source, scope, user_id, metadata)

    def _sync_file_sync(
        self,
        file_path: Path,
        source: str,
        scope: str,
        user_id: str | None,
        metadata: dict[str, Any] | None = None,
    ) -> None:
        # 同一用户的索引更新串行执行，保证“删除旧 chunks → 写新 chunks →
        # 更新文件 hash”是不可交错的，同时避免共享 embedding provider 被并发调用。
        with self._index_lock:
            self._sync_file_locked(file_path, source, scope, user_id, metadata)

    def _sync_file_locked(
        self,
        file_path: Path,
        source: str,
        scope: str,
        user_id: str | None,
        metadata: dict[str, Any] | None = None,
    ) -> None:
        workspace_dir = self.config.get_workspace().resolve()
        if source == "knowledge":
            from app.core.knowledge.service import KnowledgeService

            root = workspace_dir / "users" / user_id if user_id else workspace_dir
            relative = file_path.relative_to(root / "knowledge")
            content = KnowledgeService(str(root)).read_file(relative.as_posix()).content
        else:
            file_path = file_path.resolve()
            if not file_path.is_relative_to(workspace_dir):
                raise ValueError("Index path outside workspace")
            rel = file_path.relative_to(workspace_dir)
            content = safe_read_text(
                workspace_dir,
                rel,
                max_bytes=MAX_MEMORY_FILE_BYTES,
                allowed_suffixes=MEMORY_ALLOWED_SUFFIXES,
            )
        file_hash = self._index_hash(content)
        rel_path = str(file_path.relative_to(workspace_dir))

        stored_hash = self.storage.get_file_hash(rel_path)
        if stored_hash == file_hash:
            self._pending_embeddings.discard(rel_path)
            return

        chunks = self.chunker.chunk_text(content)
        texts = [chunk.text for chunk in chunks]
        keyword_only = self.embedding_provider is None or self._embedding_in_cooldown()
        embeddings = [None] * len(texts)
        if texts and self.embedding_provider:
            if not keyword_only:
                try:
                    embeddings = self.embedding_provider.embed_batch(texts)
                except EmbeddingUnavailableError as exc:
                    keyword_only = True
                    logger.warning("[MemoryManager] Indexing with keyword search only: %s", exc)
            if keyword_only:
                self._pending_embeddings.add(rel_path)

        if keyword_only:
            # 单独标记无向量索引；重启或服务恢复后仍可补齐，不能误认为向量已同步。
            file_hash = self._index_hash(content, keyword_only=True)
            if stored_hash == file_hash:
                return

        # 自动补向量没有新元数据，复用同一文本版本的来源，避免丢失研究文档关联。
        previous_chunks = {}
        if metadata is None and stored_hash == self._index_hash(content, keyword_only=True):
            previous_chunks = {row["id"]: row for row in self.storage.get_chunks_by_path(rel_path)}
        memory_chunks = []
        for chunk, embedding in zip(chunks, embeddings, strict=False):
            chunk_id = self._generate_chunk_id(rel_path, chunk.start_line, chunk.end_line)
            chunk_hash = MemoryStorage.compute_hash(chunk.text)
            previous = previous_chunks.get(chunk_id)
            chunk_source, chunk_metadata = source, metadata
            if previous is not None and previous["hash"] == chunk_hash:
                chunk_source = previous["source"]
                chunk_metadata = json.loads(previous["metadata"]) if previous["metadata"] else None
            memory_chunks.append(
                MemoryChunk(
                    id=chunk_id,
                    user_id=user_id,
                    scope=scope,
                    source=chunk_source,
                    path=rel_path,
                    start_line=chunk.start_line,
                    end_line=chunk.end_line,
                    text=chunk.text,
                    embedding=embedding,
                    hash=chunk_hash,
                    metadata=chunk_metadata,
                )
            )

        stat = file_path.stat()
        # 网络/套餐不可用时原子更新文本索引；其他异常仍保留旧索引，避免半成品覆盖。
        self.storage.replace_file_chunks(
            memory_chunks,
            path=rel_path,
            source=memory_chunks[0].source if memory_chunks else source,
            file_hash=file_hash,
            mtime=int(stat.st_mtime),
            size=stat.st_size,
        )
        if not keyword_only:
            self._pending_embeddings.discard(rel_path)

    def flush_memory(
        self,
        messages: list,
        user_id: str | None = None,
        reason: str = "threshold",
        max_messages: int = 10,
        context_summary_callback=None,
    ) -> bool:
        """刷新对话摘要到每日记忆文件（异步执行，不阻塞主流程）"""
        success = self.flush_manager.flush_from_messages(
            messages=messages,
            user_id=user_id,
            reason=reason,
            max_messages=max_messages,
            context_summary_callback=context_summary_callback,
        )
        if success:
            self._dirty = True
        return success

    def get_status(self) -> MemoryStatusResponse:
        stats = self.storage.get_stats()
        vector_available = self.embedding_provider is not None and not self._embedding_in_cooldown()
        return MemoryStatusResponse(
            chunks=stats.chunks,
            files=stats.files,
            workspace=str(self.config.get_workspace()),
            dirty=self._dirty,
            embedding_enabled=self.embedding_provider is not None,
            embedding_provider=self.config.embedding_provider
            if self.embedding_provider
            else "disabled",
            embedding_model=self.config.embedding_model if self.embedding_provider else "N/A",
            search_mode="hybrid (vector + keyword)" if vector_available else "keyword only (FTS5)",
        )

    def _embedding_in_cooldown(self) -> bool:
        return bool(getattr(self.embedding_provider, "in_cooldown", False))

    def mark_dirty(self):
        self._dirty = True

    def delete_memory_path(self, path: str, delete_file: bool = True) -> MemoryDeleteResult:
        """Delete a memory path from the index and optionally from disk."""
        workspace_dir = self.config.get_workspace().resolve()
        allowed_root, sub_rel, file_path = self._resolve_memory_file_boundary(
            path,
            user_id=self.owner_user_id,
            scope="user" if self.owner_user_id else "shared",
        )
        canonical_path = file_path.relative_to(workspace_dir).as_posix()

        deleted_file = False
        if delete_file:
            deleted_file = safe_unlink(
                allowed_root, sub_rel, allowed_suffixes=MEMORY_ALLOWED_SUFFIXES
            )

        deleted_index = self.storage.delete_indexed_file(canonical_path)
        self._pending_embeddings.discard(canonical_path)
        self._dirty = False
        return MemoryDeleteResult(
            deleted_file=deleted_file,
            deleted_chunks=deleted_index.deleted_chunks,
            deleted_index_files=deleted_index.deleted_index_files,
        )

    def clear_user_memory(self, user_id: str) -> MemoryClearResult:
        """Clear all markdown memory files and indexed chunks for one user."""
        if not user_id or any(sep in user_id for sep in ("/", "\\", "..")):
            raise ValueError("user_id is required")

        workspace_dir = self.config.get_workspace().resolve()
        user_prefix = f"memory/users/{user_id}/"
        user_dir = (workspace_dir / user_prefix).resolve()
        if not user_dir.is_relative_to(workspace_dir / "memory" / "users"):
            raise ValueError("Memory path outside workspace")

        deleted_files = 0
        if user_dir.exists():
            for file_path in user_dir.rglob("*.md"):
                if not file_path.is_symlink() and file_path.is_file():
                    file_path.unlink()
                    deleted_files += 1

        deleted_chunks = 0
        deleted_index_files = 0
        for row in self.storage.list_indexed_files():
            path = str(row["path"])
            if not path.startswith(user_prefix):
                continue
            result = self.storage.delete_indexed_file(path)
            self._pending_embeddings.discard(path)
            deleted_chunks += result.deleted_chunks
            deleted_index_files += result.deleted_index_files

        self._dirty = False
        return MemoryClearResult(
            deleted_files=deleted_files,
            deleted_chunks=deleted_chunks,
            deleted_index_files=deleted_index_files,
        )

    def close(self):
        self.storage.close()

    def _generate_chunk_id(self, path: str, start_line: int, end_line: int) -> str:
        """生成块唯一标识（基于路径和行号的 MD5 哈希）"""
        content = f"{path}:{start_line}:{end_line}"
        return hashlib.md5(content.encode("utf-8")).hexdigest()

    def _index_hash(self, content: str, *, keyword_only: bool = False) -> str:
        """Hash file content together with the embedding config signature."""
        content_hash = MemoryStorage.compute_hash(content)
        signature = (
            self.config.embedding_signature
            or f"{self.config.embedding_provider}:{self.config.embedding_model}"
        )
        if keyword_only or self.embedding_provider is None:
            signature = f"keyword-only:{signature}"
        return MemoryStorage.compute_hash(f"{content_hash}\nembedding:{signature}")

    @staticmethod
    def _compute_temporal_decay(path: str, half_life_days: float = 30.0) -> float:
        """计算时序衰减系数

        带有日期的每日记忆文件（如 2025-03-01.md）按指数衰减降低权重。
        MEMORY.md 和无日期文件为"常青"内容，不衰减（权重=1.0）。
        半衰期默认 30 天：30 天前的记忆权重减半。
        """
        match = re.search(r"(\d{4})-(\d{2})-(\d{2})\.md$", path)
        if not match:
            return 1.0
        try:
            file_date = datetime(int(match.group(1)), int(match.group(2)), int(match.group(3)))
            age_days = (datetime.now() - file_date).days
            if age_days <= 0:
                return 1.0
            decay_lambda = math.log(2) / half_life_days
            return math.exp(-decay_lambda * age_days)
        except (ValueError, OverflowError):
            return 1.0

    def _merge_results(
        self,
        vector_results: list[SearchResult],
        keyword_results: list[SearchResult],
        vector_weight: float,
        keyword_weight: float,
    ) -> list[SearchResult]:
        """融合向量搜索和关键词搜索结果

        对同一块在不同搜索中的得分进行加权平均，
        并应用时序衰减调整最终分数。
        """
        merged_map = {}
        for result in vector_results:
            key = (result.path, result.start_line, result.end_line)
            merged_map[key] = {"result": result, "vector_score": result.score, "keyword_score": 0.0}

        for result in keyword_results:
            key = (result.path, result.start_line, result.end_line)
            if key in merged_map:
                merged_map[key]["keyword_score"] = result.score
            else:
                merged_map[key] = {
                    "result": result,
                    "vector_score": 0.0,
                    "keyword_score": result.score,
                }

        merged_results = []
        for entry in merged_map.values():
            combined_score = (
                vector_weight * entry["vector_score"] + keyword_weight * entry["keyword_score"]
            )
            result = entry["result"]
            decay = self._compute_temporal_decay(result.path)
            combined_score *= decay
            merged_results.append(
                SearchResult(
                    path=result.path,
                    start_line=result.start_line,
                    end_line=result.end_line,
                    score=combined_score,
                    snippet=result.snippet,
                    source=result.source,
                    user_id=result.user_id,
                )
            )

        merged_results.sort(key=lambda r: r.score, reverse=True)
        return merged_results
