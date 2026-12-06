"""Public contracts for review-gated browser draft recovery."""
from typing import Any, Literal

from pydantic import BaseModel


class RecoveryReadResponse(BaseModel):
    state: Literal["available", "deleted", "missing"]
    revision: str | None
    entity: dict[str, Any] | None
    editable_fields: list[str]
