"""Preview and append an independent copy of trusted built-in Page blocks."""
import hashlib
import json
from pathlib import Path
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field, StringConstraints
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from backend.browser_operations import existing_operation
from backend.db.databank import DatabankCollection, DatabankRecord
from backend.db.models import Block, BrowserOperationReceipt, Page, utc_now
from backend.db.session import get_db
from backend.page_write_locks import lock_page
from backend.security.auth import get_current_user_id
from backend.security.browser_session import has_browser_authority
from backend.security.private_scoped_route import PrivateScopedVaultRoute
from backend.security.rls import set_rls_context
from backend.security.web_vault_authority import require_web_vault
from backend.sync_utils import generate_server_hlc

Actor = Annotated[UUID, Depends(get_current_user_id)]
Db = Annotated[AsyncSession, Depends(get_db)]
Rank = Annotated[str, StringConstraints(min_length=1, max_length=128, pattern=r"^[!-~]+$")]
Digest = Annotated[str, StringConstraints(min_length=64, max_length=64, pattern=r"^[0-9a-f]+$")]
router = APIRouter(prefix="/vaults/{vault_id}/pages/{page_id}/template-insert", tags=["page-templates"],
                   route_class=PrivateScopedVaultRoute, dependencies=[Depends(set_rls_context)])
catalog = json.loads((Path(__file__).resolve().parents[2] / "page_templates.json").read_text(encoding="utf-8"))
templates = {entry["id"]: entry for entry in catalog if entry["content"]["content"]}


def fingerprint(value) -> str:
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode()).hexdigest()


CATALOG_REVISION = fingerprint(templates)


class PreviewBlock(BaseModel):
    kind: Literal["heading", "paragraph", "bulletList"]
    lines: list[str]


class TemplateChoice(BaseModel):
    id: str
    name: str
    description: str
    blocks: list[PreviewBlock]


class TemplatePreview(BaseModel):
    title: str
    source_stamp: Digest
    catalog_revision: Digest
    order_ranks: list[str]
    choices: list[TemplateChoice]


class InsertTemplate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    template_id: Annotated[str, StringConstraints(min_length=1, max_length=40)]
    source_stamp: Digest
    catalog_revision: Digest
    ranks: Annotated[list[Rank], Field(min_length=1, max_length=24)]


class InsertReceipt(BaseModel):
    id: UUID
    vault_id: UUID
    page_id: UUID
    template_id: str


def preview_block(node) -> PreviewBlock:
    def plain(paragraph):
        return "".join(child["text"] for child in paragraph["content"])

    kind = node["type"]
    lines = [plain(item["content"][0]) for item in node["content"]] if kind == "bulletList" else [plain(node)]
    return PreviewBlock(kind=kind, lines=lines)


async def authorize(db: Db, vault_id: UUID, actor: UUID, *, write=False):
    if not has_browser_authority(db):
        raise HTTPException(404, "Page templates are unavailable.")
    await db.execute(text("SET LOCAL lock_timeout = '2s'"))
    await db.execute(text("SET LOCAL statement_timeout = '5s'"))
    access = await require_web_vault(db, vault_id, actor, "edit" if write else "read", stable_read=True)
    if access.role != "owner":
        raise HTTPException(404, "Page templates are unavailable.")


async def checked_page(db: Db, vault_id: UUID, page_id: UUID) -> Page:
    page = await lock_page(db, page_id, vault_id=vault_id)
    archived_parent = await db.scalar(select(DatabankRecord.page_id).join(
        DatabankCollection, DatabankCollection.id == DatabankRecord.collection_id,
    ).where(DatabankRecord.page_id == page.id, DatabankRecord.vault_id == vault_id,
            DatabankCollection.is_deleted.is_(True)))
    if archived_parent is not None:
        raise HTTPException(404, "The destination Page is unavailable.")
    return page


async def page_state(db: Db, page: Page) -> tuple[str, list[str]]:
    stamp = hashlib.sha256()
    stamp.update(fingerprint([str(page.id), str(page.vault_id), page.hlc_timestamp]).encode())
    ranks: list[str] = []
    rows = await db.stream(select(Block.id, Block.hlc_timestamp, Block.content_hash, Block.ordering_index)
                           .where(Block.page_id == page.id, Block.is_deleted.is_(False))
                           .order_by(Block.ordering_index.collate("C"), Block.id))
    async for identity, revision, digest, rank in rows:
        stamp.update(fingerprint([str(identity), revision, digest, rank]).encode())
        if not ranks or ranks[-1] != rank:
            ranks.append(rank)
    return stamp.hexdigest(), ranks


@router.get("", response_model=TemplatePreview)
async def preview(vault_id: UUID, page_id: UUID, actor: Actor, db: Db) -> TemplatePreview:
    try:
        await authorize(db, vault_id, actor)
        page = await checked_page(db, vault_id, page_id)
        stamp, ranks = await page_state(db, page)
        choices = [TemplateChoice(id=template_id, name=entry["name"], description=entry["description"],
                                  blocks=[preview_block(node) for node in entry["content"]["content"]])
                   for template_id, entry in templates.items()]
        return TemplatePreview(title=page.title, source_stamp=stamp, catalog_revision=CATALOG_REVISION,
                               order_ranks=ranks, choices=choices)
    except SQLAlchemyError:
        await db.rollback()
        raise HTTPException(503, "The destination Page could not be checked. Refresh the preview.") from None


def scoped_receipt(prior: BrowserOperationReceipt, vault_id: UUID, page_id: UUID) -> InsertReceipt:
    if prior.response_json is None:
        raise HTTPException(404, "No receipt exists for this template insertion.")
    result = InsertReceipt.model_validate_json(prior.response_json)
    if result.vault_id != vault_id or result.page_id != page_id:
        raise HTTPException(404, "No receipt exists for this template insertion.")
    return result


@router.get("/{operation_id}", response_model=InsertReceipt)
async def check_insertion(vault_id: UUID, page_id: UUID, operation_id: UUID, actor: Actor, db: Db) -> InsertReceipt:
    try:
        await authorize(db, vault_id, actor)
        prior = await db.get(BrowserOperationReceipt, (actor, f"page-template:{operation_id}"))
        if prior is None:
            raise HTTPException(404, "No receipt exists for this template insertion.")
        return scoped_receipt(prior, vault_id, page_id)
    except SQLAlchemyError:
        await db.rollback()
        raise HTTPException(503, "The original template insertion could not be checked.") from None


@router.put("/{operation_id}", response_model=InsertReceipt)
async def insert(vault_id: UUID, page_id: UUID, operation_id: UUID, payload: InsertTemplate,
                 actor: Actor, db: Db) -> InsertReceipt:
    try:
        await authorize(db, vault_id, actor, write=True)
        key = f"page-template:{operation_id}"
        digest = fingerprint([str(vault_id), str(page_id), payload.model_dump(mode="json")])
        prior = await existing_operation(db, actor, key)
        if prior is not None:
            receipt = scoped_receipt(prior, vault_id, page_id)
            if prior.request_hash != digest:
                raise HTTPException(409, "This template insertion identity already has a different request.")
            return receipt
        page = await checked_page(db, vault_id, page_id)
        current, existing_ranks = await page_state(db, page)
        if current != payload.source_stamp or payload.catalog_revision != CATALOG_REVISION:
            raise HTTPException(409, "The Page or template changed. Review a fresh insertion preview.")
        template = templates.get(payload.template_id)
        nodes = template["content"]["content"] if template else []
        last = existing_ranks[-1] if existing_ranks else ""
        if len(nodes) != len(payload.ranks) or any(before >= after for before, after in zip(
            [last, *payload.ranks[:-1]], payload.ranks,
        )):
            raise HTTPException(422, "Choose an available template and a valid append order.")
        for node, rank in zip(nodes, payload.ranks):
            kind = node["type"]
            block_type = f"heading_{node['attrs']['level']}" if kind == "heading" else (
                "bulleted_list" if kind == "bulletList" else "text"
            )
            content = json.dumps({"type": "doc", "content": [node]}, ensure_ascii=False, separators=(",", ":"))
            db.add(Block(page_id=page.id, block_type=block_type, content=content, ordering_index=rank,
                         content_hash=hashlib.sha256(content.encode()).hexdigest(),
                         hlc_timestamp=generate_server_hlc(), updated_at=utc_now()))
        receipt = InsertReceipt(id=operation_id, vault_id=vault_id, page_id=page_id, template_id=payload.template_id)
        db.add(BrowserOperationReceipt(user_id=actor, operation_id=key, request_hash=digest,
                                       response_json=receipt.model_dump_json()))
        await db.commit()
        return receipt
    except SQLAlchemyError:
        await db.rollback()
        raise HTTPException(503, "The insertion outcome could not be confirmed. Check the original request in Recovery.") from None
