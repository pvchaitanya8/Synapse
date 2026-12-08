from pydantic import BaseModel


class CreatePageRequest(BaseModel):
    title: str = "Untitled"
    folder_id: str | None = None
    icon_emoji: str | None = None
    emoji: str | None = None
    banner_url: str | None = None


class UpdatePageRequest(BaseModel):
    title: str | None = None
    folder_id: str | None = None
    icon_emoji: str | None = None
    emoji: str | None = None
    banner_url: str | None = None
    is_pinned: bool | None = None
    exclude_from_ai: bool | None = None


class CreateBlockRequest(BaseModel):
    block_type: str = "text"
    content: str = ""
    ordering_index: str
    properties: str | None = None


class UpdateBlockRequest(BaseModel):
    content: str | None = None
    block_type: str | None = None
    ordering_index: str | None = None
    properties: str | None = None


class PageResponse(BaseModel):
    id: str
    vault_id: str
    folder_id: str | None = None
    title: str
    icon_emoji: str | None = None
    cover_image_url: str | None = None
    emoji: str | None = None
    banner_url: str | None = None
    exclude_from_ai: bool
    is_pinned: bool
    word_count: int
    hlc_timestamp: str
    is_deleted: bool
    created_at: str
    updated_at: str


class BlockResponse(BaseModel):
    id: str
    page_id: str
    block_type: str
    content: str
    content_hash: str
    ordering_index: str
    properties: str | None = None
    hlc_timestamp: str
    is_deleted: bool
    created_at: str
    updated_at: str


class PageWithBlocksResponse(BaseModel):
    page: PageResponse
    blocks: list[BlockResponse]


class PageBacklinkResponse(BaseModel):
    source_page: PageResponse
    block_id: str
    block_type: str
    snippet: str
    occurrence_count: int
