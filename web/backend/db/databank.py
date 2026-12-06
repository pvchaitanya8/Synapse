"""Relational storage for Collections; Page is the authority for rich content."""

from uuid import UUID

from sqlalchemy import Column, ForeignKeyConstraint, UniqueConstraint
from sqlalchemy.dialects.postgresql import JSONB
from sqlmodel import Field, SQLModel


class DatabankCollection(SQLModel, table=True):
    __tablename__ = "databank_collection"
    __table_args__ = (UniqueConstraint("id", "vault_id", name="uq_databank_collection_id_vault"),)

    id: UUID = Field(primary_key=True)
    vault_id: UUID = Field(foreign_key="vault.id", ondelete="CASCADE")
    name: str = Field(max_length=160)
    properties: list[dict] = Field(default_factory=list, sa_column=Column(JSONB, nullable=False))
    revision: int = Field(default=1)
    schema_revision: int = Field(default=1)
    is_deleted: bool = Field(default=False)


class DatabankRecord(SQLModel, table=True):
    __tablename__ = "databank_record"
    __table_args__ = (
        ForeignKeyConstraint(
            ["page_id", "vault_id"], ["page.id", "page.vault_id"],
            name="fk_databank_record_page_vault", ondelete="CASCADE",
        ),
        ForeignKeyConstraint(
            ["collection_id", "vault_id"], ["databank_collection.id", "databank_collection.vault_id"],
            name="fk_databank_record_collection_vault", ondelete="CASCADE",
        ),
    )

    page_id: UUID = Field(primary_key=True)
    collection_id: UUID
    vault_id: UUID
    property_values: dict = Field(default_factory=dict, sa_column=Column(JSONB, nullable=False))
    historical_values: list[dict] = Field(default_factory=list, sa_column=Column(JSONB, nullable=False))
    revision: int = Field(default=1)
    ai_lineage_known: bool = Field(default=False, nullable=False)


class DatabankView(SQLModel, table=True):
    __tablename__ = "databank_view"
    __table_args__ = (
        ForeignKeyConstraint(
            ["collection_id", "vault_id"], ["databank_collection.id", "databank_collection.vault_id"],
            name="fk_databank_view_collection_vault", ondelete="CASCADE",
        ),
    )

    id: UUID = Field(primary_key=True)
    collection_id: UUID
    vault_id: UUID
    creator_id: UUID = Field(foreign_key="user.id", ondelete="CASCADE")
    name: str = Field(max_length=160)
    config: dict = Field(sa_column=Column(JSONB, nullable=False))
    revision: int = Field(default=1)
    schema_revision: int
    is_deleted: bool = Field(default=False)


class DatabankCaptureSource(SQLModel, table=True):
    __tablename__ = "databank_capture_source"

    record_id: UUID = Field(foreign_key="databank_record.page_id", primary_key=True, ondelete="CASCADE")
    capture_id: UUID = Field(foreign_key="capture_item.id", ondelete="CASCADE")
    capture_revision: str = Field(max_length=96)
    disposition: str = Field(max_length=12)
