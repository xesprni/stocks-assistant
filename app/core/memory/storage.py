"""记忆存储层 - 基于 SQLite + FTS5 的混合搜索引擎

存储结构：
- chunks 表：存储所有记忆块（含向量嵌入和元数据）
- files 表：追踪已索引的文件（用于增量同步）
- chunks_fts 虚拟表：FTS5 全文索引（自动通过触发器同步）

搜索能力：
- 向量搜索：基于余弦相似度的语义搜索
- 关键词搜索：FTS5 全文搜索 + CJK 词汇 LIKE 搜索
"""

import hashlib
import heapq
import json
import math
import re
import sqlite3
import threading
from dataclasses import dataclass
from functools import wraps
from pathlib import Path
from typing import Any

from app.constants.memory import (
    MAX_CJK_KEYWORD_TOKENS,
)
from app.constants.memory import (
    VECTOR_SEARCH_MAX_CANDIDATES as VECTOR_SEARCH_MAX_CANDIDATES,
)

# 向量搜索候选集上限。超过此数量的 embedding 不会被加载到内存参与相似度计算，
# 防止大规模记忆库导致 O(n) 扫描和内存压力。实际结果仍按 limit 截断。
from app.core.memory.search_filters import scope_filter
from app.schemas.memory import MemoryIndexDeleteResult, MemoryStorageStats


def _locked(method):
    """Serialize access to the shared check_same_thread=False SQLite connection."""

    @wraps(method)
    def wrapper(self, *args, **kwargs):
        with self._lock:
            return method(self, *args, **kwargs)

    return wrapper


@dataclass
class MemoryChunk:
    """记忆块数据结构"""

    id: str  # 块唯一标识（MD5 哈希）
    user_id: str | None  # 用户 ID（为空表示共享）
    scope: str  # 作用域：shared / user / session
    source: str  # 来源：memory / knowledge / session
    path: str  # 文件相对路径
    start_line: int  # 起始行号
    end_line: int  # 结束行号
    text: str  # 块文本内容
    embedding: list[float] | None  # 向量嵌入
    hash: str  # 内容哈希（用于变更检测）
    metadata: dict[str, Any] | None = None  # 额外元数据


@dataclass
class SearchResult:
    """搜索结果"""

    path: str  # 文件路径
    start_line: int  # 起始行号
    end_line: int  # 结束行号
    score: float  # 相关度分数（0-1）
    snippet: str  # 内容摘要
    source: str  # 来源标识
    user_id: str | None = None  # 用户 ID


class MemoryStorage:
    """记忆存储引擎

    基于 SQLite 的混合搜索引擎，支持：
    - 向量搜索（余弦相似度）
    - 关键词搜索（FTS5 全文 + CJK 词汇匹配）
    - 增量文件同步（基于内容哈希）
    - 自动数据库完整性检查和恢复
    """

    def __init__(self, db_path: Path):
        self.db_path = db_path
        self.conn: sqlite3.Connection | None = None
        self.fts5_available = False
        self._lock = threading.RLock()
        # 缓存已解析的 (chunk_hash, vector, norm)，避免每次语义检索重复 json.loads 与算模长。
        self._vector_cache: dict[str, tuple[str, list[float], float]] = {}
        self._init_db()

    def _require_conn(self) -> sqlite3.Connection:
        if self.conn is None:
            raise RuntimeError("Memory storage connection is closed")
        return self.conn

    def _check_fts5(self) -> bool:
        """通过 compile_options 检测 FTS5，避免每次启动执行 CREATE/DROP DDL 写盘。"""
        conn = self._require_conn()
        try:
            options = {row[0] for row in conn.execute("PRAGMA compile_options").fetchall()}
            return "ENABLE_FTS5" in options
        except sqlite3.Error:
            return False

    def _init_db(self):
        """初始化数据库：创建表、索引、FTS5 虚拟表和触发器"""
        try:
            self.conn = sqlite3.connect(str(self.db_path), check_same_thread=False)
            self.conn.row_factory = sqlite3.Row
            self.fts5_available = self._check_fts5()
            try:
                # 轻量探活替代冷启动全库 PRAGMA integrity_check，仅出错时重建损坏索引库。
                self.conn.execute("SELECT name FROM sqlite_master LIMIT 1").fetchone()
            except sqlite3.DatabaseError:
                if self.conn:
                    self.conn.close()
                self.db_path.unlink(missing_ok=True)
                self.conn = sqlite3.connect(str(self.db_path), check_same_thread=False)
                self.conn.row_factory = sqlite3.Row
            self.conn.execute("PRAGMA journal_mode=WAL")
            self.conn.execute("PRAGMA synchronous=NORMAL")
            self.conn.execute("PRAGMA temp_store=MEMORY")
            self.conn.execute("PRAGMA busy_timeout=15000")
        except Exception as e:
            raise RuntimeError(f"Database init failed: {e}") from e

        self.conn.execute("""
            CREATE TABLE IF NOT EXISTS chunks (
                id TEXT PRIMARY KEY, user_id TEXT, scope TEXT NOT NULL DEFAULT 'shared',
                source TEXT NOT NULL DEFAULT 'memory', path TEXT NOT NULL,
                start_line INTEGER NOT NULL, end_line INTEGER NOT NULL, text TEXT NOT NULL,
                embedding TEXT, hash TEXT NOT NULL, metadata TEXT,
                created_at INTEGER DEFAULT (strftime('%s','now')),
                updated_at INTEGER DEFAULT (strftime('%s','now')))
        """)
        self.conn.execute("CREATE INDEX IF NOT EXISTS idx_chunks_user ON chunks(user_id)")
        self.conn.execute("CREATE INDEX IF NOT EXISTS idx_chunks_scope ON chunks(scope)")
        self.conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_chunks_scope_user ON chunks(scope, user_id)"
        )
        self.conn.execute("CREATE INDEX IF NOT EXISTS idx_chunks_hash ON chunks(path, hash)")

        if self.fts5_available:
            self.conn.execute("""
                CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(
                    text, id UNINDEXED, user_id UNINDEXED, path UNINDEXED,
                    source UNINDEXED, scope UNINDEXED, content='chunks', content_rowid='rowid')
            """)
            self.conn.execute(
                "CREATE TRIGGER IF NOT EXISTS chunks_ai AFTER INSERT ON chunks BEGIN INSERT INTO chunks_fts(rowid,text,id,user_id,path,source,scope) VALUES(new.rowid,new.text,new.id,new.user_id,new.path,new.source,new.scope); END"
            )
            self.conn.execute(
                "CREATE TRIGGER IF NOT EXISTS chunks_ad AFTER DELETE ON chunks BEGIN DELETE FROM chunks_fts WHERE rowid=old.rowid; END"
            )
            self.conn.execute(
                "CREATE TRIGGER IF NOT EXISTS chunks_au AFTER UPDATE ON chunks BEGIN UPDATE chunks_fts SET text=new.text,id=new.id,user_id=new.user_id,path=new.path,source=new.source,scope=new.scope WHERE rowid=new.rowid; END"
            )

        self.conn.execute("""
            CREATE TABLE IF NOT EXISTS files (
                path TEXT PRIMARY KEY, source TEXT NOT NULL DEFAULT 'memory',
                hash TEXT NOT NULL, mtime INTEGER NOT NULL, size INTEGER NOT NULL,
                updated_at INTEGER DEFAULT (strftime('%s','now')))
        """)
        self.conn.execute("CREATE INDEX IF NOT EXISTS idx_files_source ON files(source)")
        self.conn.commit()

    @_locked
    def save_chunks_batch(self, chunks: list[MemoryChunk]):
        """批量保存记忆块（INSERT OR REPLACE）"""
        conn = self._require_conn()
        conn.executemany(
            "INSERT OR REPLACE INTO chunks (id,user_id,scope,source,path,start_line,end_line,text,embedding,hash,metadata,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,strftime('%s','now'))",
            [
                (
                    c.id,
                    c.user_id,
                    c.scope,
                    c.source,
                    c.path,
                    c.start_line,
                    c.end_line,
                    c.text,
                    json.dumps(c.embedding) if c.embedding else None,
                    c.hash,
                    json.dumps(c.metadata) if c.metadata else None,
                )
                for c in chunks
            ],
        )
        conn.commit()
        self._vector_cache.clear()

    @_locked
    def replace_file_chunks(
        self,
        chunks: list[MemoryChunk],
        *,
        path: str,
        source: str,
        file_hash: str,
        mtime: int,
        size: int,
    ) -> None:
        """Atomically replace one file's chunks and metadata."""
        conn = self._require_conn()
        rows = [
            (
                chunk.id,
                chunk.user_id,
                chunk.scope,
                chunk.source,
                chunk.path,
                chunk.start_line,
                chunk.end_line,
                chunk.text,
                json.dumps(chunk.embedding) if chunk.embedding else None,
                chunk.hash,
                json.dumps(chunk.metadata) if chunk.metadata else None,
            )
            for chunk in chunks
        ]
        try:
            conn.execute("BEGIN IMMEDIATE")
            conn.execute("DELETE FROM chunks WHERE path = ?", (path,))
            if rows:
                conn.executemany(
                    "INSERT OR REPLACE INTO chunks (id,user_id,scope,source,path,start_line,end_line,text,embedding,hash,metadata,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,strftime('%s','now'))",
                    rows,
                )
            conn.execute(
                "INSERT OR REPLACE INTO files (path,source,hash,mtime,size,updated_at) VALUES (?,?,?,?,?,strftime('%s','now'))",
                (path, source, file_hash, mtime, size),
            )
            conn.commit()
            self._vector_cache.clear()
        except Exception:
            conn.rollback()
            raise

    @_locked
    def delete_by_path(self, path: str):
        """按文件路径删除所有关联的记忆块"""
        conn = self._require_conn()
        conn.execute("DELETE FROM chunks WHERE path = ?", (path,))
        conn.commit()
        self._vector_cache.clear()

    @_locked
    def delete_file_metadata(self, path: str) -> int:
        """Delete indexed file metadata for a path."""
        conn = self._require_conn()
        cursor = conn.execute("DELETE FROM files WHERE path = ?", (path,))
        conn.commit()
        return cursor.rowcount

    @_locked
    def delete_indexed_file(self, path: str) -> MemoryIndexDeleteResult:
        """Delete both chunks and file metadata for a path."""
        conn = self._require_conn()
        chunk_cursor = conn.execute("DELETE FROM chunks WHERE path = ?", (path,))
        file_cursor = conn.execute("DELETE FROM files WHERE path = ?", (path,))
        conn.commit()
        self._vector_cache.clear()
        return MemoryIndexDeleteResult(
            deleted_chunks=chunk_cursor.rowcount, deleted_index_files=file_cursor.rowcount
        )

    @_locked
    def list_indexed_files(self, source: str | None = None) -> list[dict]:
        """List files tracked in the memory index."""
        conn = self._require_conn()
        if source:
            rows = conn.execute(
                "SELECT path, source, size, mtime FROM files WHERE source = ? ORDER BY path",
                (source,),
            ).fetchall()
        else:
            rows = conn.execute(
                "SELECT path, source, size, mtime FROM files ORDER BY path"
            ).fetchall()
        return [dict(row) for row in rows]

    @_locked
    def get_chunks_by_path(self, path: str) -> list[sqlite3.Row]:
        return (
            self._require_conn()
            .execute(
                "SELECT * FROM chunks WHERE path = ? ORDER BY start_line ASC",
                (path,),
            )
            .fetchall()
        )

    @_locked
    def get_file_hash(self, path: str) -> str | None:
        """获取已存储的文件内容哈希（用于增量同步）"""
        row = (
            self._require_conn()
            .execute("SELECT hash FROM files WHERE path = ?", (path,))
            .fetchone()
        )
        return row["hash"] if row else None

    @_locked
    def update_file_metadata(self, path: str, source: str, file_hash: str, mtime: int, size: int):
        conn = self._require_conn()
        conn.execute(
            "INSERT OR REPLACE INTO files (path,source,hash,mtime,size,updated_at) VALUES (?,?,?,?,?,strftime('%s','now'))",
            (path, source, file_hash, mtime, size),
        )
        conn.commit()

    def search_vector(
        self,
        query_embedding: list[float],
        user_id: str | None = None,
        scopes: list[str] | None = None,
        limit: int = 10,
    ) -> list[SearchResult]:
        """向量搜索：预计算查询模长 + math.sumprod，仅按 Top-K 回查正文减少内存与 CPU。"""
        if not query_embedding or limit <= 0:
            return []
        q_norm = math.sqrt(math.sumprod(query_embedding, query_embedding))
        if not q_norm:
            return []
        q_len = len(query_embedding)

        predicate, scope_params = scope_filter(user_id, scopes)
        q = (
            f"SELECT id, hash, embedding FROM chunks "
            f"WHERE {predicate} AND embedding IS NOT NULL "
            f"ORDER BY updated_at DESC LIMIT ?"
        )
        params = [*scope_params, VECTOR_SEARCH_MAX_CANDIDATES]
        with self._lock:
            rows = self._require_conn().execute(q, params).fetchall()
            cache_snapshot = dict(self._vector_cache)

        scored: list[tuple[float, str]] = []
        new_cache_entries: dict[str, tuple[str, list[float], float]] = {}
        for row in rows:
            chunk_id = row["id"]
            chunk_hash = row["hash"]
            cached = cache_snapshot.get(chunk_id)
            if cached is not None and cached[0] == chunk_hash:
                emb, emb_norm = cached[1], cached[2]
            else:
                emb = json.loads(row["embedding"])
                if not emb:
                    continue
                emb_norm = math.sqrt(math.sumprod(emb, emb))
                new_cache_entries[chunk_id] = (chunk_hash, emb, emb_norm)
            if len(emb) != q_len or not emb_norm:
                continue
            sim = math.sumprod(query_embedding, emb) / (q_norm * emb_norm)
            if sim > 0:
                scored.append((sim, chunk_id))

        if new_cache_entries:
            with self._lock:
                if len(self._vector_cache) + len(new_cache_entries) > VECTOR_SEARCH_MAX_CANDIDATES:
                    self._vector_cache.clear()
                self._vector_cache.update(new_cache_entries)

        if not scored:
            return []
        top_items = heapq.nlargest(limit, scored, key=lambda item: item[0])
        top_ids = [chunk_id for _, chunk_id in top_items]
        placeholders = ",".join("?" for _ in top_ids)
        with self._lock:
            detail_rows = (
                self._require_conn()
                .execute(f"SELECT * FROM chunks WHERE id IN ({placeholders})", top_ids)
                .fetchall()
            )
        by_id = {row["id"]: row for row in detail_rows}
        return [
            self._search_result(by_id[chunk_id], score)
            for score, chunk_id in top_items
            if chunk_id in by_id
        ]

    @_locked
    def search_keyword(
        self,
        query: str,
        user_id: str | None = None,
        scopes: list[str] | None = None,
        limit: int = 10,
    ) -> list[SearchResult]:
        """关键词搜索：FTS5 全文搜索 + CJK 词汇 LIKE 匹配

        优先使用 FTS5（支持英文和分词），回退到 CJK 词汇 LIKE 匹配。
        """
        if self.fts5_available:
            fts_results = self._search_fts5(query, user_id, scopes, limit)
            if fts_results:
                return fts_results
        # 去重并截断 CJK LIKE 词数，避免长查询拼接过多全表扫描条件引发 CPU 抖动。
        cjk_words = list(dict.fromkeys(re.findall(r"[一-鿿]{2,}", query)))[:MAX_CJK_KEYWORD_TOKENS]
        if not cjk_words:
            return []
        predicate, scope_params = scope_filter(user_id, scopes)
        where = " OR ".join("text LIKE ?" for _ in cjk_words)
        q = f"SELECT * FROM chunks WHERE ({where}) AND {predicate} LIMIT ?"
        params = [*(f"%{word}%" for word in cjk_words), *scope_params, limit]
        try:
            rows = self._require_conn().execute(q, params).fetchall()
            return [self._search_result(row, 0.5) for row in rows]
        except sqlite3.Error:
            return []

    def _search_fts5(self, query: str, user_id, scopes, limit):
        tokens = re.findall(r"[A-Za-z0-9_]+", query)
        if not tokens:
            return []
        fts_query = " OR ".join(f'"{t}"' for t in tokens)
        predicate, scope_params = scope_filter(user_id, scopes, qualified=True)
        sql = (
            "SELECT chunks.*, bm25(chunks_fts) as rank FROM chunks_fts "
            "JOIN chunks ON chunks.id=chunks_fts.id "
            f"WHERE chunks_fts MATCH ? AND {predicate} ORDER BY rank LIMIT ?"
        )
        try:
            rows = self._require_conn().execute(sql, [fts_query, *scope_params, limit]).fetchall()
            return [self._search_result(row, 1 / (1 + max(0, row["rank"]))) for row in rows]
        except sqlite3.Error:
            return []

    @staticmethod
    def _search_result(row: sqlite3.Row, score: float) -> SearchResult:
        return SearchResult(
            path=row["path"],
            start_line=row["start_line"],
            end_line=row["end_line"],
            score=score,
            snippet=MemoryStorage._truncate(row["text"], 500),
            source=row["source"],
            user_id=row["user_id"],
        )

    @_locked
    def get_stats(self) -> MemoryStorageStats:
        """获取存储统计信息"""
        conn = self._require_conn()
        return MemoryStorageStats(
            chunks=conn.execute("SELECT COUNT(*) as c FROM chunks").fetchone()["c"],
            files=conn.execute("SELECT COUNT(*) as c FROM files").fetchone()["c"],
        )

    @_locked
    def close(self):
        if self.conn:
            try:
                self.conn.commit()
                self.conn.close()
                self.conn = None
            except Exception:
                pass

    @staticmethod
    def _cosine_sim(v1: list[float], v2: list[float]) -> float:
        if len(v1) != len(v2) or not v1:
            return 0.0
        n1 = math.sqrt(math.sumprod(v1, v1))
        n2 = math.sqrt(math.sumprod(v2, v2))
        return math.sumprod(v1, v2) / (n1 * n2) if n1 and n2 else 0.0

    @staticmethod
    def _truncate(text: str, max_chars: int) -> str:
        return text if len(text) <= max_chars else text[:max_chars] + "..."

    @staticmethod
    def compute_hash(content: str) -> str:
        return hashlib.sha256(content.encode("utf-8")).hexdigest()
