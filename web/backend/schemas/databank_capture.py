"""Reviewed filing of an eligible Capture into an existing Collection."""

from typing import Annotated, Literal
from uuid import UUID

from pydantic import AfterValidator, Field, StringConstraints

from backend.schemas.databank import DatabankModel, PageTitle, Revision, Values, valid_database_text


Disposition = Literal["keep", "archive"]
CaptureRevision = Annotated[str, StringConstraints(min_length=1, max_length=96)]
Body = Annotated[str, StringConstraints(max_length=80_000), AfterValidator(valid_database_text)]


class FilingPreview(DatabankModel):
    capture_id: UUID
    capture_revision: CaptureRevision
    title: str
    body: str


class FileCapture(DatabankModel):
    operation_id: UUID
    capture_id: UUID
    expected_capture_revision: CaptureRevision
    expected_schema_revision: Revision
    title: PageTitle
    body: Body | None = None
    disposition: Disposition
    values: Values = Field(default_factory=dict)


class CaptureReference(DatabankModel):
    capture_id: UUID
    capture_revision: CaptureRevision
    disposition: Disposition
    available: bool
    title: str | None
