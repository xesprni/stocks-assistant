"""知识库 API Schema"""

from pydantic import Field

from app.schemas.base import AppModel as BaseModel


class KnowledgeFileSaveRequest(BaseModel):
    """保存本地上传文本文件到知识库"""

    filename: str
    content: str
    directory: str | None = None


class KnowledgeUrlSaveRequest(BaseModel):
    """读取指定 URL 内容并保存到知识库"""

    url: str
    filename: str | None = None
    directory: str | None = None


class KnowledgeSaveResponse(BaseModel):
    """知识文件保存响应"""

    status: str
    path: str
    size: int
    source: str | None = None


class KnowledgeFileEntry(BaseModel):
    name: str
    title: str
    size: int


class KnowledgeDirectory(BaseModel):
    dir: str
    files: list[KnowledgeFileEntry]
    children: list["KnowledgeDirectory"]


class KnowledgeStats(BaseModel):
    pages: int = 0
    size: int = 0


class KnowledgeTree(BaseModel):
    root_files: list[KnowledgeFileEntry] = Field(default_factory=list)
    tree: list[KnowledgeDirectory]
    stats: KnowledgeStats
    enabled: bool


class KnowledgeTreeEnvelope(BaseModel):
    tree: KnowledgeTree


class KnowledgeContent(BaseModel):
    content: str
    path: str


class KnowledgeLink(BaseModel):
    source: str
    target: str


class KnowledgeNode(BaseModel):
    id: str
    label: str
    category: str


class KnowledgeGraph(BaseModel):
    nodes: list[KnowledgeNode]
    links: list[KnowledgeLink]
