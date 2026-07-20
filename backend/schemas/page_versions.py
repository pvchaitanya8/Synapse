from typing import Literal

from pydantic import BaseModel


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
