"""Prepare a self-contained, passive document before starting the browser."""

from __future__ import annotations

import hashlib
import json
from html import escape
from html.parser import HTMLParser
from typing import Any

from app.constants.rendering import (
    CONTENT_SECURITY_POLICY as CONTENT_SECURITY_POLICY,
)
from app.constants.rendering import (
    MAX_LOGICAL_HEIGHT as MAX_LOGICAL_HEIGHT,
)
from app.constants.rendering import (
    MAX_OUTPUT_PIXELS as MAX_OUTPUT_PIXELS,
)
from app.constants.rendering import (
    MAX_SOURCE_BYTES as MAX_SOURCE_BYTES,
)
from app.constants.rendering import (
    RENDER_ORIGIN as RENDER_ORIGIN,
)
from app.core.rendering.layout import DEFAULT_CSS
from app.schemas.rendering import RenderSnapshot


class _PassiveFragment(HTMLParser):
    def __init__(self, file_source: str | None = None) -> None:
        super().__init__(convert_charrefs=True)
        self.elements = 0
        self.file_source = file_source
        self.html_start: int | None = None
        self.head_start: int | None = None
        self.body_end: int | None = None

    def _offset(self) -> int:
        assert self.file_source is not None
        line, column = self.getpos()
        start = 0
        for _ in range(line - 1):
            start = self.file_source.index("\n", start) + 1
        return start + column

    def _accept_document_tag(self, tag: str, attrs: list[tuple[str, str | None]]) -> bool:
        # 工作区文件可保留完整的文档外壳。记录插入点，原样保留 CSS、SVG 和正文属性。
        if self.file_source is None:
            return False
        start_tag = self.get_starttag_text()
        assert start_tag is not None
        if tag == "html" and self.elements == 0:
            self.html_start = self._offset() + len(start_tag)
            return True
        if self.html_start is None:
            return False
        if tag == "head" and self.elements == 1 and self.body_end is None:
            self.head_start = self._offset() + len(start_tag)
            return True
        if tag == "body":
            return self.body_end is None
        return tag == "meta" and _passive_metadata(attrs)

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        # 模型只负责静态排版与 SVG；不把任意脚本、嵌套页面或外部资源变成后端执行能力。
        if tag in {
            "script",
            "iframe",
            "frame",
            "frameset",
            "object",
            "embed",
            "link",
            "meta",
            "base",
            "form",
            "input",
            "button",
            "textarea",
            "select",
            "video",
            "audio",
            "source",
            "canvas",
            "animate",
            "animatetransform",
            "animatemotion",
            "set",
            "foreignobject",
            "html",
            "head",
            "body",
        } and not self._accept_document_tag(tag, attrs):
            raise ValueError(f"Unsupported <{tag}>; provide a static HTML fragment with inline SVG")
        self.elements += 1
        if self.elements > 5000:
            raise ValueError("HTML exceeds the 5000 element limit; simplify or split the report")
        for name, value in attrs:
            if name.startswith("on") or name in {"srcdoc", "srcset", "ping"}:
                raise ValueError(f"Unsupported active HTML attribute: {name}")
            if name in {"src", "href", "xlink:href"} and value:
                target = value.strip().lower()
                if not target.startswith(
                    (
                        "#",
                        "data:image/png;base64,",
                        "data:image/jpeg;base64,",
                        "data:image/webp;base64,",
                    )
                ):
                    raise ValueError(
                        "Resources must be inline PNG/JPEG/WebP data or SVG #references"
                    )

    def handle_startendtag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        self.handle_starttag(tag, attrs)

    def handle_endtag(self, tag: str) -> None:
        if self.html_start is not None and self.body_end is None and tag in {"body", "html"}:
            self.body_end = self._offset()


def _passive_metadata(attrs: list[tuple[str, str | None]]) -> bool:
    values = {name: value or "" for name, value in attrs}
    if len(values) != len(attrs):
        return False
    if values.keys() == {"charset"}:
        return values["charset"].lower() in {"utf-8", "utf8"}
    if values.keys() == {"name", "content"}:
        return values["name"].lower() == "viewport"
    return (
        values.keys() == {"http-equiv", "content"}
        and values["http-equiv"].lower() == "content-security-policy"
        and values["content"] == CONTENT_SECURITY_POLICY
    )


def canonical_json(value: Any) -> str:
    return json.dumps(
        value, ensure_ascii=False, sort_keys=True, allow_nan=False, separators=(",", ":")
    )


def prepare_document(
    fragment: str, snapshot: RenderSnapshot | None, *, from_file: bool = False
) -> tuple[str, str | None]:
    if not fragment.strip() or len(fragment.encode("utf-8")) > MAX_SOURCE_BYTES:
        raise ValueError("HTML must be non-empty and no larger than 2 MB (UTF-8)")
    parser = _PassiveFragment(fragment if from_file else None)
    parser.feed(fragment)
    parser.close()
    snapshot_hash = None
    footer = ""
    if snapshot is not None:
        serialized = canonical_json(snapshot.model_dump())
        if len(serialized.encode("utf-8")) > MAX_SOURCE_BYTES:
            raise ValueError("snapshot exceeds the 2 MB limit")
        snapshot_hash = hashlib.sha256(serialized.encode("utf-8")).hexdigest()
        footer = (
            '<footer class="source" data-report-source="true">'
            f"<p>数据时间：{escape(snapshot.as_of)}</p>"
            + "".join(f"<p>来源：{escape(source)}</p>" for source in snapshot.sources)
            + "</footer>"
        )
    head = (
        '<meta charset="utf-8">'
        f'<meta http-equiv="Content-Security-Policy" content="{escape(CONTENT_SECURITY_POLICY, quote=True)}">'
        '<meta name="viewport" content="width=device-width,initial-scale=1">'
        f"<style>{DEFAULT_CSS}</style>"
    )
    if parser.html_start is None:
        document = f'<!doctype html><html lang="zh-CN"><head>{head}</head><body>{fragment}{footer}</body></html>'
    else:
        start = parser.head_start or parser.html_start
        end = parser.body_end if parser.body_end is not None else len(fragment)
        header = head if parser.head_start is not None else f"<head>{head}</head>"
        document = fragment[:start] + header + fragment[start:end] + footer + fragment[end:]
    return document, snapshot_hash
