"""Watchlist repository."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from sqlalchemy import delete, func, select
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.exc import IntegrityError

from app.core.orm.database import create_session_factory, create_sqlite_engine, session_scope
from app.core.orm.migrations import init_watchlist_schema
from app.core.orm.models.watchlist import WatchlistGroup, WatchlistGroupMember, WatchlistItem


class WatchlistRepository:
    """Persist watchlist items in the workspace SQLite database."""

    def __init__(self, db_path: str | Path):
        self.db_path = Path(db_path).expanduser()
        self.engine = create_sqlite_engine(self.db_path)
        self.session_factory = create_session_factory(self.engine)
        init_watchlist_schema(self.engine)

    def list_groups(self, user_id: str) -> list[dict[str, Any]]:
        with session_scope(self.session_factory) as session:
            groups = session.scalars(
                select(WatchlistGroup)
                .where(WatchlistGroup.user_id == user_id)
                .order_by(WatchlistGroup.id)
            ).all()
            members = session.execute(
                select(WatchlistGroupMember.group_id, WatchlistGroupMember.item_id)
                .join(WatchlistGroup)
                .where(WatchlistGroup.user_id == user_id)
                .order_by(WatchlistGroupMember.item_id)
            ).all()
            by_group: dict[int, list[int]] = {}
            for group_id, item_id in members:
                by_group.setdefault(group_id, []).append(item_id)
            return [
                {"id": group.id, "name": group.name, "item_ids": by_group.get(group.id, [])}
                for group in groups
            ]

    def save_group(self, name: str, user_id: str, group_id: int | None = None) -> int:
        try:
            with session_scope(self.session_factory) as session:
                if group_id is None:
                    group = WatchlistGroup(user_id=user_id, name=name)
                    session.add(group)
                else:
                    group = session.get(WatchlistGroup, group_id)
                    if group is None or group.user_id != user_id:
                        raise KeyError(group_id)
                    group.name = name
                session.flush()
                return group.id
        except IntegrityError as exc:
            raise ValueError("A group with this name already exists") from exc

    def delete_group(self, group_id: int, user_id: str) -> None:
        with session_scope(self.session_factory) as session:
            group = session.get(WatchlistGroup, group_id)
            if group is None or group.user_id != user_id:
                raise KeyError(group_id)
            # 外键只级联删除成员关系，保留公司及其他分组中的成员关系。
            session.delete(group)

    def set_group_members(self, group_id: int, item_ids: list[int], user_id: str) -> None:
        with session_scope(self.session_factory) as session:
            group = session.get(WatchlistGroup, group_id)
            if group is None or group.user_id != user_id:
                raise KeyError(group_id)
            wanted = set(item_ids)
            owned = set(
                session.scalars(
                    select(WatchlistItem.id).where(
                        WatchlistItem.user_id == user_id, WatchlistItem.id.in_(wanted)
                    )
                )
            )
            # 同一事务校验全部成员归属，跨用户或已删除的 ID 不允许部分写入。
            if owned != wanted:
                raise ValueError("Some watchlist items are unavailable")
            session.execute(
                delete(WatchlistGroupMember).where(WatchlistGroupMember.group_id == group_id)
            )
            session.add_all(
                [
                    WatchlistGroupMember(group_id=group_id, item_id=item_id)
                    for item_id in sorted(wanted)
                ]
            )

    def list_items(
        self, category: str | None = None, user_id: str | None = None
    ) -> list[dict[str, Any]]:
        with session_scope(self.session_factory) as session:
            stmt = select(WatchlistItem)
            if user_id:
                stmt = stmt.where(WatchlistItem.user_id == user_id)
            if category:
                stmt = stmt.where(WatchlistItem.category == category)
            rows = session.scalars(
                stmt.order_by(WatchlistItem.sort_order.asc(), WatchlistItem.id.asc())
            ).all()
            return [self._item_to_dict(row) for row in rows]

    def reorder_items(self, ordered_ids: list[int], user_id: str | None = None) -> None:
        if not ordered_ids:
            return
        with session_scope(self.session_factory) as session:
            stmt = select(WatchlistItem).where(WatchlistItem.id.in_(ordered_ids))
            if user_id:
                stmt = stmt.where(WatchlistItem.user_id == user_id)
            by_id = {item.id: item for item in session.scalars(stmt).all()}
            for position, item_id in enumerate(ordered_ids):
                item = by_id.get(item_id)
                if item is not None:
                    item.sort_order = position

    def add_item(self, payload: dict[str, Any]) -> dict[str, Any]:
        with session_scope(self.session_factory) as session:
            max_order = session.scalar(
                select(func.coalesce(func.max(WatchlistItem.sort_order), -1)).where(
                    WatchlistItem.user_id == payload["user_id"]
                )
            )
            payload["sort_order"] = int(max_order or -1) + 1
            stmt = sqlite_insert(WatchlistItem).values(**payload)
            update_values = {
                key: getattr(stmt.excluded, key)
                for key in (
                    "category",
                    "name",
                    "name_cn",
                    "name_en",
                    "name_hk",
                    "exchange",
                    "currency",
                    "last_done",
                    "change_value",
                    "change_rate",
                    "note",
                    "updated_at",
                )
            }
            session.execute(
                stmt.on_conflict_do_update(
                    index_elements=[WatchlistItem.user_id, WatchlistItem.symbol],
                    set_=update_values,
                )
            )
            session.flush()
            row = session.scalar(
                select(WatchlistItem).where(
                    WatchlistItem.user_id == payload["user_id"],
                    WatchlistItem.symbol == payload["symbol"],
                )
            )
            if row is None:
                raise RuntimeError("Failed to persist watchlist item")
            return self._item_to_dict(row)

    def delete_item(self, item_id: int, user_id: str | None = None) -> bool:
        with session_scope(self.session_factory) as session:
            item = session.get(WatchlistItem, item_id)
            if not item or (user_id and item.user_id != user_id):
                return False
            session.delete(item)
            return True

    @staticmethod
    def _item_to_dict(item: WatchlistItem) -> dict[str, Any]:
        return {
            "id": item.id,
            "user_id": item.user_id,
            "category": item.category,
            "symbol": item.symbol,
            "name": item.name,
            "name_cn": item.name_cn,
            "name_en": item.name_en,
            "name_hk": item.name_hk,
            "exchange": item.exchange,
            "currency": item.currency,
            "last_done": item.last_done,
            "change_value": item.change_value,
            "change_rate": item.change_rate,
            "note": item.note,
            "sort_order": item.sort_order,
            "created_at": item.created_at,
            "updated_at": item.updated_at,
        }
