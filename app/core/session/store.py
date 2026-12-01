"""Chat session store facade."""

from __future__ import annotations

import json
import uuid
from datetime import datetime
from pathlib import Path
from typing import Any

from app.constants.agent import (
    VALID_MESSAGE_ROLES as VALID_MESSAGE_ROLES,
)
from app.core.orm.repositories.session import ChatSessionRepository
from app.schemas import ChatSessionDetail, ChatSessionMessage, StoredChatSession
from app.schemas.chat_inputs import ChatInput


class ChatSessionNotFound(KeyError):
    """Raised when a chat session does not exist."""


def _now() -> str:
    return datetime.now().isoformat(timespec="seconds")


def _new_id() -> str:
    return str(uuid.uuid4())


def _decode_metadata(value: str | None) -> dict[str, Any]:
    if not value:
        return {}
    try:
        data = json.loads(value)
    except json.JSONDecodeError:
        return {}
    return data if isinstance(data, dict) else {}


class ChatSessionStore:
    """Persist chat sessions and visible user/assistant messages."""

    def __init__(self, workspace_dir: str, repository: ChatSessionRepository | None = None):
        root = Path(workspace_dir).expanduser()
        self.db_path = root / "sessions" / "sessions.db"
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self.repository = repository or ChatSessionRepository(self.db_path)

    def create_session(
        self,
        user_id: str | None = None,
        title: str = "新对话",
        session_id: str | None = None,
    ) -> StoredChatSession:
        sid = session_id or _new_id()
        clean_title = title.strip() or "新对话"
        created = self.repository.create_session(sid, user_id, clean_title, _now())
        return self._session_row_to_model(created)

    def count_sessions(self, user_id: str | None = None) -> int:
        return self.repository.count_sessions(user_id=user_id)

    def list_sessions(
        self, user_id: str | None = None, limit: int = 50, offset: int = 0
    ) -> list[StoredChatSession]:
        return [
            self._session_row_to_model(row)
            for row in self.repository.list_sessions(user_id=user_id, limit=limit, offset=offset)
        ]

    def get_session(self, session_id: str) -> StoredChatSession:
        row = self.repository.get_session(session_id)
        if row is None:
            raise ChatSessionNotFound(session_id)
        return self._session_row_to_model(row)

    def get_detail(
        self, session_id: str, *, limit: int | None = None, before_seq: int | None = None
    ) -> ChatSessionDetail:
        session = ChatSessionDetail.model_validate(self.get_session(session_id))
        rows = self.repository.get_messages(
            session_id, limit=limit + 1 if limit else None, before_seq=before_seq
        )
        if limit and len(rows) > limit:
            rows = rows[1:]
            session.next_before_seq = rows[0]["seq"]
        session.messages = [self._message_row_to_model(row) for row in rows]
        session.inputs = [
            ChatInput.model_validate(item) for item in self.repository.list_inputs(session_id)
        ]
        return session

    def get_messages(self, session_id: str) -> list[ChatSessionMessage]:
        self.get_session(session_id)
        return [self._message_row_to_model(row) for row in self.repository.get_messages(session_id)]

    def context_messages(self, session_id: str, user_id: str) -> list[ChatSessionMessage]:
        from app.config import get_effective_settings
        from app.constants.agent import MAX_HISTORY_CHARS, MAX_HISTORY_MESSAGES

        settings = get_effective_settings(user_id)
        limit = max(2, min(MAX_HISTORY_MESSAGES, settings.agent_max_context_turns * 2))
        chars = (
            min(MAX_HISTORY_CHARS, settings.agent_max_context_tokens * 4)
            if settings.agent_max_context_tokens > 0
            else MAX_HISTORY_CHARS
        )
        rows = self.repository.get_messages(session_id, limit=limit, char_budget=chars)
        return [self._message_row_to_model(row) for row in rows]

    def append_message(
        self,
        session_id: str,
        role: str,
        content: str,
        metadata: dict[str, Any] | None = None,
    ) -> ChatSessionMessage:
        if role not in VALID_MESSAGE_ROLES:
            raise ValueError(f"Invalid chat message role: {role}")
        try:
            row = self.repository.append_message(
                session_id=session_id,
                message_id=_new_id(),
                role=role,
                content=content or "",
                metadata_json=json.dumps(metadata or {}, ensure_ascii=False),
                now=_now(),
            )
        except KeyError as exc:
            raise ChatSessionNotFound(session_id) from exc
        return self._message_row_to_model(row)

    def update_title(self, session_id: str, title: str) -> StoredChatSession:
        clean_title = title.strip() or "新对话"
        row = self.repository.update_title(session_id, clean_title, _now())
        if row is None:
            raise ChatSessionNotFound(session_id)
        return self._session_row_to_model(row)

    def clear_messages(self, session_id: str, reset_title: bool = True) -> int:
        deleted = self.repository.clear_messages(session_id, _now(), reset_title=reset_title)
        if deleted is None:
            raise ChatSessionNotFound(session_id)
        return deleted

    def delete_session(self, session_id: str) -> None:
        if not self.repository.delete_session(session_id):
            raise ChatSessionNotFound(session_id)

    def delete_sessions(self, user_id: str | None = None) -> int:
        return self.repository.delete_sessions(user_id=user_id)

    @staticmethod
    def _session_row_to_model(row: dict[str, Any]) -> StoredChatSession:
        return StoredChatSession(
            id=row["id"],
            user_id=row["user_id"],
            title=row["title"],
            created_at=row["created_at"],
            updated_at=row["updated_at"],
            message_count=row["message_count"],
            last_message=row["last_message"],
            input_queue_paused=row.get("input_queue_paused", False),
        )

    @staticmethod
    def _message_row_to_model(row: dict[str, Any]) -> ChatSessionMessage:
        return ChatSessionMessage(
            id=row["id"],
            session_id=row["session_id"],
            role=row["role"],
            content=row["content"],
            seq=row["seq"],
            metadata=_decode_metadata(row["metadata"]),
            created_at=row["created_at"],
        )
