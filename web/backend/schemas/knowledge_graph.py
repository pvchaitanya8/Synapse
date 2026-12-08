from typing import Literal

from pydantic import BaseModel


VALID_ENTITY_TYPES = Literal["page", "quest", "calendar_event", "q_card"]
VALID_EDGE_TYPES = Literal[
    "related_to",
    "references",
    "blocks",
    "continuation_of",
    "semantic_similarity",
]


class CreateGraphEdgeRequest(BaseModel):
    source_entity_type: VALID_ENTITY_TYPES
    source_entity_id: str
    target_entity_type: VALID_ENTITY_TYPES
    target_entity_id: str
    edge_type: VALID_EDGE_TYPES = "related_to"
    notes: str | None = None


class UpdateGraphEdgeRequest(BaseModel):
    edge_type: VALID_EDGE_TYPES | None = None
    notes: str | None = None


class KnowledgeGraphEdgeResponse(BaseModel):
    id: str
    vault_id: str
    source_entity_type: str
    source_entity_id: str
    target_entity_type: str
    target_entity_id: str
    edge_type: str
    notes: str | None = None
    hlc_timestamp: str
    is_deleted: bool
    created_at: str
    updated_at: str
