"""独立保存数据库加密密钥，支持从旧版 system_kv 无损迁移。"""

import hashlib
import os
import stat
import tempfile
from contextlib import suppress
from pathlib import Path

from cryptography.fernet import Fernet
from sqlalchemy.orm import Session

from app.constants.security import CONFIG_ENCRYPTION_KEY, CONFIG_KEY_FILE_ENV, CONFIG_KEY_ID
from app.core.app_store_defs import utc_now
from app.core.orm.models.app import SystemKV


def initialize_key(db_path: Path, session: Session) -> Fernet:
    configured = os.environ.get(CONFIG_KEY_FILE_ENV)
    path = (
        Path(configured).expanduser()
        if configured
        else db_path.with_suffix(db_path.suffix + ".key")
    )
    legacy = session.get(SystemKV, CONFIG_ENCRYPTION_KEY)
    marker = session.get(SystemKV, CONFIG_KEY_ID)
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    except FileNotFoundError:
        if marker or configured:
            raise RuntimeError(f"Restore the configured encryption key file: {path}") from None
        key = legacy.value.encode("ascii") if legacy else Fernet.generate_key()
        # 先刷盘再原子发布。事务回滚或另一进程先启动时均可沿用已发布的文件。
        with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as temp:
            try:
                temp.write(key)
                temp.flush()
                os.fsync(temp.fileno())
                with suppress(FileExistsError):
                    os.link(temp.name, path)
            finally:
                os.unlink(temp.name)
        directory = os.open(path.parent, os.O_RDONLY)
        try:
            os.fsync(directory)
        finally:
            os.close(directory)
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, "rb") as stream:
        info = os.fstat(stream.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_mode & 0o077:
            raise RuntimeError(f"Encryption key must be a private regular file (0600): {path}")
        key = stream.read(128).strip()
    cipher = Fernet(key)
    fingerprint = hashlib.sha256(key).hexdigest()
    if marker and marker.value != fingerprint or legacy and legacy.value.encode("ascii") != key:
        raise RuntimeError("Encryption key does not match this database")
    if legacy:
        session.delete(legacy)
    if not marker:
        session.add(SystemKV(key=CONFIG_KEY_ID, value=fingerprint, updated_at=utc_now()))
    return cipher
