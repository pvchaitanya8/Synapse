from pydantic import BaseModel


class CreateCanvasRequest(BaseModel):
    title: str = "Untitled Canvas"
    folder_id: str | None = None
    icon_emoji: str | None = None


class UpdateCanvasRequest(BaseModel):
    title: str | None = None
    folder_id: str | None = None
    icon_emoji: str | None = None
    viewport_state: str | None = None
    exclude_from_ai: bool | None = None


class CanvasResponse(BaseModel):
    id: str
    vault_id: str
    folder_id: str | None = None
    title: str
    icon_emoji: str | None = None
    exclude_from_ai: bool
    viewport_state: str | None = None
    hlc_timestamp: str
    is_deleted: bool
    created_at: str
    updated_at: str


class CanvasNodeResponse(BaseModel):
    id: str
    canvas_id: str
    node_type: str
    content: str
    content_hash: str
    position_x: float
    position_y: float
    width: float
    height: float
    color: str | None = None
    properties: str | None = None
    hlc_timestamp: str
    is_deleted: bool
    created_at: str
    updated_at: str


class CanvasEdgeResponse(BaseModel):
    id: str
    canvas_id: str
    source_node_id: str
    target_node_id: str
    label: str | None = None
    edge_style: str
    color: str | None = None
    properties: str | None = None
    hlc_timestamp: str
    is_deleted: bool
    created_at: str
    updated_at: str


class CanvasWithContentResponse(BaseModel):
    canvas: CanvasResponse
    nodes: list[CanvasNodeResponse]
    edges: list[CanvasEdgeResponse]
