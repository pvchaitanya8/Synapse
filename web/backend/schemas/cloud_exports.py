"""Bounded reviewed Cloud selection exports; not the native encrypted archive format."""
from typing import Literal, Self
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StrictBool, model_validator


class ExportModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class ExportItem(ExportModel):
    kind: Literal["page", "collection", "canvas"]
    id: UUID


class CloudExportSelection(ExportModel):
    scope: Literal["items", "vault"]
    items: list[ExportItem] = Field(default_factory=list, max_length=100)

    @model_validator(mode="after")
    def explicit_selection(self) -> Self:
        if (self.scope == "items" and not self.items) or (self.scope == "vault" and self.items):
            raise ValueError("Select individual items or the whole Vault scope.")
        identities = {(item.kind, item.id) for item in self.items}
        if len(identities) != len(self.items):
            raise ValueError("Select each item only once.")
        return self


class DownloadCloudSelection(CloudExportSelection):
    snapshot_digest: str = Field(pattern=r"^[0-9a-f]{64}$")


class ExportCounts(ExportModel):
    pages: int = Field(ge=0)
    blocks: int = Field(ge=0)
    canvases: int = Field(ge=0)
    nodes: int = Field(ge=0)
    edges: int = Field(ge=0)
    collections: int = Field(ge=0)
    records: int = Field(ge=0)
    folders: int = Field(ge=0)
    views: int = Field(ge=0)


class CloudExportPreview(ExportModel):
    format: Literal["synapse.cloud-selection.v1"] = "synapse.cloud-selection.v1"
    snapshot_digest: str = Field(pattern=r"^[0-9a-f]{64}$")
    filename: str
    size_bytes: int = Field(ge=0, le=5 * 1024 * 1024)
    content_sha256: str = Field(pattern=r"^[0-9a-f]{64}$")
    counts: ExportCounts
    omissions: list[str]
    notice: str


class ChangeItemExportGrant(ExportModel):
    operation_id: UUID
    user_id: UUID
    item: ExportItem
    membership_revision: int = Field(gt=0)
    expected_revision: int | None = Field(default=None, gt=0)
    revoked: StrictBool = False


class ItemExportGrantReceipt(ExportModel):
    operation_id: UUID
    vault_id: UUID
    user_id: UUID
    item: ExportItem
    membership_revision: int = Field(gt=0)
    revision: int = Field(gt=0)
    revoked: bool
