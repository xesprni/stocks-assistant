"""SQLite engine/session helpers for the ORM layer."""

from __future__ import annotations

import os
import sqlite3
from collections.abc import Iterator
from contextlib import contextmanager, suppress
from pathlib import Path

from sqlalchemy import create_engine, event
from sqlalchemy.engine import Engine
from sqlalchemy.orm import Session, sessionmaker


def _tighten_sqlite_permissions(path: Path) -> None:
    """将本地 SQLite 数据库及 WAL/SHM 伴随文件收紧为 0600，避免同机其他账号读取。"""
    if os.name != "posix":
        return
    for candidate in (path, Path(f"{path}-wal"), Path(f"{path}-shm")):
        if candidate.exists() and not candidate.is_symlink():
            with suppress(OSError):
                os.chmod(candidate, 0o600)


def create_sqlite_engine(db_path: str | Path, *, timeout: int = 30) -> Engine:
    """Create a configured SQLAlchemy engine for a local SQLite file."""
    path = Path(db_path).expanduser()
    path.parent.mkdir(parents=True, exist_ok=True)
    engine = create_engine(
        f"sqlite:///{path}",
        connect_args={"check_same_thread": False, "timeout": timeout},
        future=True,
    )

    @event.listens_for(engine, "connect")
    def _set_sqlite_pragmas(dbapi_connection, _connection_record) -> None:
        cursor = dbapi_connection.cursor()
        cursor.execute("PRAGMA foreign_keys = ON")
        cursor.execute("PRAGMA journal_mode = WAL")
        cursor.execute("PRAGMA synchronous = NORMAL")
        cursor.execute("PRAGMA temp_store = MEMORY")
        cursor.execute("PRAGMA busy_timeout = 15000")
        cursor.close()
        _tighten_sqlite_permissions(path)

    return engine


def create_session_factory(engine: Engine) -> sessionmaker[Session]:
    """Return the project's standard synchronous session factory."""
    return sessionmaker(bind=engine, autoflush=False, expire_on_commit=False, future=True)


@contextmanager
def session_scope(factory: sessionmaker[Session]) -> Iterator[Session]:
    """Commit or roll back a unit of work around a SQLAlchemy session."""
    session = factory()
    try:
        yield session
        session.commit()
    except Exception:
        session.rollback()
        raise
    finally:
        session.close()


def connect_sqlite(db_path: str | Path, *, timeout: int = 30) -> sqlite3.Connection:
    """Compatibility DB-API connection for tests and legacy one-off SQL."""
    path = Path(db_path).expanduser()
    path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(path), timeout=timeout)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("PRAGMA journal_mode = WAL")
    conn.execute("PRAGMA synchronous = NORMAL")
    conn.execute("PRAGMA temp_store = MEMORY")
    conn.execute("PRAGMA busy_timeout = 15000")
    _tighten_sqlite_permissions(path)
    return conn
