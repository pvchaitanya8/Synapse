from datetime import datetime
from typing import Literal

from pydantic import BaseModel, field_validator


CaptureColor = Literal["default", "red", "orange", "yellow", "green", "blue", "purple", "pink"]
TriageTarget = Literal["page", "quest"]


class CreateCaptureRequest(BaseModel):
    title: str = ""
    body: str = ""
    source: Literal["manual", "hotkey", "notification"] = "manual"
    vault_id: str | None = None
    color: CaptureColor = "default"
    is_pinned: bool = False
    reminder_at: datetime | None = None
    audio_url: str | None = None
    audio_transcription: str | None = None


class UpdateCaptureRequest(BaseModel):
    title: str | None = None
    body: str | None = None
    vault_id: str | None = None
    is_triaged: bool | None = None
    triaged_to_type: TriageTarget | None = None
    triaged_to_id: str | None = None
    color: CaptureColor | None = None
    is_pinned: bool | None = None
    reminder_at: datetime | None = None
    audio_url: str | None = None
    audio_transcription: str | None = None

    @field_validator("title")
    @classmethod
    def validate_title(cls, value: str | None) -> str | None:
        if value is None:
            return value
        return value.strip()


class TriageCaptureRequest(BaseModel):
    target_type: TriageTarget
    vault_id: str
    folder_id: str | None = None
    collection_id: str | None = None


class CaptureItemResponse(BaseModel):
    id: str
    user_id: str
    vault_id: str | None
    title: str
    body: str
    source: str
    is_triaged: bool
    triaged_to_type: str | None
    triaged_to_id: str | None
    color: str
    is_pinned: bool
    reminder_at: str | None
    audio_url: str | None
    audio_transcription: str | None
    hlc_timestamp: str
    is_deleted: bool
    created_at: str
    updated_at: str


class TriageResponse(BaseModel):
    capture_id: str
    target_type: str
    target_id: str
