"""技能管理器

管理技能的加载、启用/禁用、过滤和提示词生成。
技能配置运行时持久化到应用 SQLite；旧 skills_config.json 只作为迁移来源。
"""

import json
import logging
import os
import shutil
from pathlib import Path
from typing import Any

from app.constants.skills import (
    SKILLS_CONFIG_FILE as SKILLS_CONFIG_FILE,
)
from app.core.skills.config import get_missing_requirements, should_include_skill
from app.core.skills.formatter import (
    format_skill_entries_for_prompt,
    format_unavailable_skills_for_prompt,
)
from app.core.skills.loader import SkillLoader
from app.core.skills.types import SkillEntry, SkillSnapshot

logger = logging.getLogger("stocks-assistant.skills")


class SkillManager:
    def __init__(
        self,
        builtin_dir: str | None = None,
        custom_dir: str | None = None,
        config: dict | None = None,
    ):
        project_root = os.path.dirname(
            os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
        )
        self.builtin_dir = builtin_dir or os.path.join(project_root, "skills")
        self.custom_dir = custom_dir or os.path.join(project_root, "workspace", "skills")
        self.config = config or {}
        self._skills_config_path = os.path.join(self.custom_dir, SKILLS_CONFIG_FILE)
        self.skills_config: dict[str, dict] = {}
        self.loader = SkillLoader()
        self.skills: dict[str, SkillEntry] = {}
        self.refresh_skills()

    def refresh_skills(self):
        self.skills = self.loader.load_all_skills(
            builtin_dir=self.builtin_dir,
            custom_dir=self.custom_dir,
        )
        self._sync_skills_config()
        logger.debug("Loaded %s skills", len(self.skills))

    def _sync_skills_config(self):
        saved = self._load_skills_config()
        merged: dict[str, dict] = {}
        for name, entry in self.skills.items():
            prev = saved.get(name, {})
            enabled = (
                prev.get("enabled", entry.metadata.default_enabled if entry.metadata else True)
                if name in saved
                else (entry.metadata.default_enabled if entry.metadata else True)
            )
            merged[name] = {
                **prev,
                "name": name,
                "description": entry.skill.description,
                "source": prev.get("source") or entry.skill.source,
                "enabled": enabled,
            }
        self.skills_config = merged
        self._save_skills_config()

    def _load_skills_config(self) -> dict[str, dict]:
        try:
            from app.core.app_store import get_app_store

            saved = get_app_store().load_skill_configs()
            if saved:
                return saved
        except Exception:
            pass
        if not os.path.exists(self._skills_config_path):
            return {}
        try:
            with open(self._skills_config_path, encoding="utf-8") as f:
                data = json.load(f)
            return data if isinstance(data, dict) else {}
        except Exception:
            return {}

    def _save_skills_config(self):
        try:
            from app.core.app_store import get_app_store

            get_app_store().save_skill_configs(self.skills_config)
            return
        except Exception as e:
            logger.debug("Failed to save skills config to SQLite, falling back to file: %s", e)
        os.makedirs(os.path.dirname(self._skills_config_path) or ".", exist_ok=True)
        try:
            with open(self._skills_config_path, "w", encoding="utf-8") as f:
                json.dump(self.skills_config, f, indent=4, ensure_ascii=False)
        except Exception as e:
            logger.error("Failed to save skills config fallback file: %s", e)

    def is_skill_enabled(self, name: str) -> bool:
        entry = self.skills_config.get(name)
        return entry.get("enabled", True) if entry else True

    def set_skill_enabled(self, name: str, enabled: bool):
        if name not in self.skills_config:
            raise ValueError(f"Skill '{name}' not found")
        self.skills_config[name]["enabled"] = enabled
        self._save_skills_config()

    def update_skill_config(self, name: str, updates: dict[str, Any]):
        if name not in self.skills_config:
            raise ValueError(f"Skill '{name}' not found")
        self.skills_config[name].update(updates)
        self._save_skills_config()

    def delete_skill(self, name: str) -> str:
        entry = self.skills.get(name)
        if not entry:
            raise ValueError(f"Skill '{name}' not found")
        if entry.skill.source == "builtin":
            raise PermissionError("Built-in skills cannot be deleted")
        if not entry.skill.file_path:
            raise PermissionError("Skill has no deletable file path")

        custom_root = Path(self.custom_dir).expanduser().resolve()
        file_path = Path(entry.skill.file_path).expanduser().resolve()
        base_dir = Path(entry.skill.base_dir).expanduser().resolve()

        try:
            file_path.relative_to(custom_root)
            base_dir.relative_to(custom_root)
        except ValueError as exc:
            raise PermissionError("Only workspace skills can be deleted") from exc

        target = file_path if base_dir == custom_root else base_dir
        if target == custom_root:
            raise PermissionError("Refusing to delete the skills root")

        if target.is_dir():
            shutil.rmtree(target)
        elif target.is_file():
            target.unlink()
        else:
            raise ValueError(f"Skill path for '{name}' no longer exists")

        saved = self._load_skills_config()
        saved.pop(name, None)
        self.skills_config = saved
        self._save_skills_config()
        self.refresh_skills()
        return str(target)

    def get_skills_config(self) -> dict[str, dict]:
        return dict(self.skills_config)

    def get_skill(self, name: str) -> SkillEntry | None:
        return self.skills.get(name)

    def list_skills(self) -> list[SkillEntry]:
        return list(self.skills.values())

    def filter_skills(
        self, skill_filter: list[str] | None = None, include_disabled: bool = False
    ) -> list[SkillEntry]:
        entries = list(self.skills.values())
        entries = [e for e in entries if should_include_skill(e, self.config)]
        if skill_filter is not None:
            entries = [e for e in entries if e.skill.name in skill_filter]
        if not include_disabled:
            entries = [e for e in entries if self.is_skill_enabled(e.skill.name)]
        return entries

    def build_skills_prompt(self, skill_filter: list[str] | None = None) -> str:
        eligible: list[SkillEntry] = []
        unavailable: list[SkillEntry] = []
        # 单次遍历区分满足依赖与缺失依赖的已启用技能，避免重复扫描 $PATH 且原二次过滤恒为空。
        for entry in self.skills.values():
            if skill_filter is not None and entry.skill.name not in skill_filter:
                continue
            if not self.is_skill_enabled(entry.skill.name):
                continue
            if should_include_skill(entry, self.config):
                eligible.append(entry)
            else:
                unavailable.append(entry)
        result = format_skill_entries_for_prompt(eligible)
        if unavailable:
            missing_map = {e.skill.name: get_missing_requirements(e) for e in unavailable}
            result += format_unavailable_skills_for_prompt(unavailable, missing_map)
        return result

    def build_skill_snapshot(
        self, skill_filter: list[str] | None = None, version: int | None = None
    ) -> SkillSnapshot:
        entries = self.filter_skills(skill_filter=skill_filter, include_disabled=False)
        prompt = format_skill_entries_for_prompt(entries)
        skills_info = [
            {"name": e.skill.name, "primary_env": e.metadata.primary_env if e.metadata else None}
            for e in entries
        ]
        return SkillSnapshot(
            prompt=prompt,
            skills=skills_info,
            resolved_skills=[e.skill for e in entries],
            version=version,
        )
