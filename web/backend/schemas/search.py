from typing import Literal

from pydantic import BaseModel, Field


SearchEntityType = Literal["page", "block", "quest", "q_card", "calendar_event", "time_block"]
SearchSourceModule = Literal["pages", "quests", "q_cards", "calendar"]
SearchMatchField = Literal[
    "title",
    "block_content",
    "description",
    "body",
    "audio_transcription",
    "category",
    "subtask_title",
    "tag",
    "folder",
    "collection",
    "location",
    "recurrence_rule",
]
SearchParentEntityType = Literal["page", "quest", "folder", "quest_collection"]


class SearchResultParent(BaseModel):
    entity_type: SearchParentEntityType
    entity_id: str
    title: str
    revision: str | None = None


class SearchResultMetadata(BaseModel):
    folder_id: str | None = None
    collection_id: str | None = None
    status: str | None = None
    priority: str | None = None
    due_date: str | None = None
    start_time: str | None = None
    end_time: str | None = None
    is_pinned: bool | None = None
    is_starred: bool | None = None
    is_triaged: bool | None = None
    exclude_from_ai: bool | None = None
    tags: list[str] = Field(default_factory=list)


class SearchResult(BaseModel):
    entity_type: SearchEntityType
    entity_id: str
    vault_id: str
    source_module: SearchSourceModule
    title: str
    snippet: str
    score: int
    match_fields: list[SearchMatchField]
    last_modified: str
    revision: str | None = None
    parent: SearchResultParent | None = None
    metadata: SearchResultMetadata = Field(default_factory=SearchResultMetadata)


class SearchResponse(BaseModel):
    query: str
    total: int
    results: list[SearchResult]
