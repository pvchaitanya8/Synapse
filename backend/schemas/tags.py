from typing import Literal

from pydantic import BaseModel


VALID_ENTITY_TYPES = Literal["page", "canvas", "quest", "calendar_event"]


class CreateTagRequest(BaseModel):
    name: str
    color: str | None = None
    icon_emoji: str | None = None


class UpdateTagRequest(BaseModel):
    name: str | None = None
    color: str | None = None
    icon_emoji: str | None = None


class CreateEntityTagRequest(BaseModel):
    entity_type: VALID_ENTITY_TYPES
    entity_id: str


class TagResponse(BaseModel):
    id: str
    vault_id: str
    name: str
    color: str | None = None
    icon_emoji: str | None = None
    hlc_timestamp: str
    is_deleted: bool
    created_at: str
    updated_at: str


class EntityTagResponse(BaseModel):
    id: str
    tag_id: str
    entity_type: str
    entity_id: str
    hlc_timestamp: str
    is_deleted: bool
    created_at: str
    updated_at: str
