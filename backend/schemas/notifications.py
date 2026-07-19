from pydantic import BaseModel


class NotificationPayload(BaseModel):
    title: str
    body: str
    action: str
    entity_type: str


class NotificationResponse(BaseModel):
    id: str
    vault_id: str
    source_module: str
    source_entity_id: str
    fire_at: str
    priority: str
    status: str
    payload: NotificationPayload
    is_read: bool
    is_dismissed: bool
    created_at: str
    updated_at: str


class UpdateNotificationRequest(BaseModel):
    is_read: bool | None = None
    is_dismissed: bool | None = None
