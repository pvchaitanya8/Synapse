from datetime import datetime
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field


class NotificationPayload(BaseModel):
    title: str
    body: str
    action: str
    entity_type: str


class NotificationResponse(BaseModel):
    id: str
    vault_id: str
    source_module: str
    source_entity_id: str | None
    fire_at: str
    priority: str
    status: str
    payload: NotificationPayload
    is_read: bool
    is_dismissed: bool
    created_at: str
    updated_at: str
    acknowledged_at: str | None = None


NotificationOccurrence = Annotated[str, Field(min_length=19, max_length=32)]


class AcknowledgeNotification(BaseModel):
    model_config = ConfigDict(extra="forbid")
    fire_at: NotificationOccurrence


class NotificationAcknowledgment(BaseModel):
    id: str
    fire_at: str
    acknowledged_at: str | None


class UpdateNotificationRequest(BaseModel):
    is_read: bool | None = None
    is_dismissed: bool | None = None


class PushDeliveryResponse(BaseModel):
    id: str
    occurrence_fire_at: datetime
    state: Literal['queued', 'sending', 'accepted', 'checking', 'provider_received', 'failed', 'cancelled', 'unknown']
    attempts: int
    receipt_attempts: int
    next_attempt_at: datetime
    last_error_code: str | None
    created_at: datetime
    updated_at: datetime
