"""Persistent Web demo admission and retirement authority."""
from datetime import datetime
from uuid import UUID

from sqlalchemy import DateTime
from sqlmodel import Field, SQLModel


class WebGuestAdmission(SQLModel, table=True):
    __tablename__ = "web_guest_admission"

    id: UUID = Field(primary_key=True)
    invitation_digest: str
    invitation_expires_at: datetime = Field(sa_type=DateTime(timezone=True))
    session_digest: str | None = None
    guest_id: UUID | None = None
    vault_id: UUID | None = None
    started_at: datetime | None = Field(default=None, sa_type=DateTime(timezone=True))
    last_activity_at: datetime | None = Field(default=None, sa_type=DateTime(timezone=True))
    display_name: str | None = None
    avatar: str | None = None
    pin_choice_complete: bool = False
    pin_verifier: str | None = None
    locked: bool = False
    lock_epoch: int = 0
    failed_attempts: int = 0
    cooldown_until: datetime | None = Field(default=None, sa_type=DateTime(timezone=True))
    retired_at: datetime | None = Field(default=None, sa_type=DateTime(timezone=True))
    cleanup_due_at: datetime | None = Field(default=None, sa_type=DateTime(timezone=True))
