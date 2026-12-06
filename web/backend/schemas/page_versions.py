from typing import Literal

from pydantic import BaseModel
from backend.schemas.pages import BlockResponse, PageResponse


class CreatePageVersionRequest(BaseModel):
    title: str
    content_snapshot: str
    word_count: int = 0
    created_by: Literal["user", "auto"] = "user"


class PageVersionResponse(BaseModel):
    id: str
    page_id: str
    version_number: int
    title: str
    content_snapshot: str
    word_count: int
    created_by: str
    hlc_timestamp: str
    is_deleted: bool
    created_at: str
    updated_at: str


class PageRestorePreviewResponse(BaseModel):
    page: PageResponse
    source: PageVersionResponse
    blocks: list[BlockResponse]
    next_version_number: int
    snapshot_supported: bool
    unavailable_reason: str | None = None


class PageRestoreReviewResponse(BaseModel):
    state: Literal['acknowledged', 'review', 'unavailable']
    preview: PageRestorePreviewResponse | None = None
    conflict: bool = False
    reason: str | None = None


class PageRestoreRecoveryResponse(BaseModel):
    """Current authorized rows, not a historical receipt's saved payload."""
    schema_version: Literal[1] = 1
    operation_id: str
    acknowledged: bool
    page: PageResponse
    blocks: list[BlockResponse]
    block_revisions: dict[str, str]
    missing_block_ids: list[str]
    versions: list[PageVersionResponse]
    missing_version_ids: list[str]
    next_version_number: int
