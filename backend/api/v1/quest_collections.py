from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Response, status
from py_lexorank import LexoRankKey
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from backend.db.models import Quest, QuestCollection, Vault, utc_now
from backend.db.session import get_db
from backend.schemas.quests import (
    CreateQuestCollectionRequest,
    QuestCollectionResponse,
    UpdateQuestCollectionRequest,
)
from backend.security.rls import set_rls_context
from backend.sync_utils import generate_server_hlc

router = APIRouter(
    tags=["quest_collections"],
    dependencies=[Depends(set_rls_context)],
)


def _to_quest_collection_response(collection: QuestCollection) -> QuestCollectionResponse:
    return QuestCollectionResponse(
        id=str(collection.id),
        vault_id=str(collection.vault_id),
        name=collection.name,
        icon_emoji=collection.icon_emoji,
        color=collection.color,
        ordering_index=collection.ordering_index,
        hlc_timestamp=collection.hlc_timestamp,
        is_deleted=collection.is_deleted,
        created_at=collection.created_at.isoformat(),
        updated_at=collection.updated_at.isoformat(),
    )


async def _ensure_vault_exists(db: AsyncSession, vault_id: UUID) -> Vault:
    stmt = select(Vault).where(Vault.id == vault_id, Vault.is_deleted.is_(False))
    vault = (await db.execute(stmt)).scalar_one_or_none()
    if vault is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Vault not found.")
    return vault


async def _next_collection_ordering_index(db: AsyncSession, vault_id: UUID) -> str:
    stmt = (
        select(QuestCollection)
        .where(QuestCollection.vault_id == vault_id, QuestCollection.is_deleted.is_(False))
        .order_by(QuestCollection.ordering_index.desc())
        .limit(1)
    )
    last_collection = (await db.execute(stmt)).scalar_one_or_none()
    if last_collection is None:
        return LexoRankKey.init_for_empty_list()
    return LexoRankKey.insert_after(last_collection.ordering_index)


@router.get("/vaults/{vault_id}/quest-collections", response_model=list[QuestCollectionResponse])
async def list_quest_collections(
    vault_id: UUID,
    db: AsyncSession = Depends(get_db),
) -> list[QuestCollectionResponse]:
    await _ensure_vault_exists(db, vault_id)

    stmt = (
        select(QuestCollection)
        .where(QuestCollection.vault_id == vault_id, QuestCollection.is_deleted.is_(False))
        .order_by(QuestCollection.ordering_index.asc(), QuestCollection.created_at.asc())
    )
    collections = (await db.execute(stmt)).scalars().all()
    return [_to_quest_collection_response(collection) for collection in collections]


@router.post(
    "/vaults/{vault_id}/quest-collections",
    response_model=QuestCollectionResponse,
    status_code=status.HTTP_201_CREATED,
)
async def create_quest_collection(
    vault_id: UUID,
    payload: CreateQuestCollectionRequest,
    db: AsyncSession = Depends(get_db),
) -> QuestCollectionResponse:
    await _ensure_vault_exists(db, vault_id)
    name = payload.name.strip()
    if not name:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Collection name is required.")

    now = utc_now()
    collection = QuestCollection(
        vault_id=vault_id,
        name=name,
        icon_emoji=payload.icon_emoji,
        color=payload.color,
        ordering_index=await _next_collection_ordering_index(db, vault_id),
        hlc_timestamp=generate_server_hlc(),
        updated_at=now,
    )

    db.add(collection)
    await db.commit()
    await db.refresh(collection)
    return _to_quest_collection_response(collection)


@router.patch("/quest-collections/{collection_id}", response_model=QuestCollectionResponse)
async def update_quest_collection(
    collection_id: UUID,
    payload: UpdateQuestCollectionRequest,
    db: AsyncSession = Depends(get_db),
) -> QuestCollectionResponse:
    stmt = select(QuestCollection).where(
        QuestCollection.id == collection_id,
        QuestCollection.is_deleted.is_(False),
    )
    collection = (await db.execute(stmt)).scalar_one_or_none()
    if collection is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Quest collection not found.")

    if not payload.model_fields_set:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="At least one field must be provided for update.",
        )

    if "name" in payload.model_fields_set:
        if payload.name is None or not payload.name.strip():
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="name cannot be blank.",
            )
        collection.name = payload.name.strip()

    if "icon_emoji" in payload.model_fields_set:
        collection.icon_emoji = payload.icon_emoji

    if "color" in payload.model_fields_set:
        collection.color = payload.color

    if "ordering_index" in payload.model_fields_set:
        if payload.ordering_index is None:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="ordering_index cannot be null.",
            )
        collection.ordering_index = payload.ordering_index

    collection.hlc_timestamp = generate_server_hlc()
    collection.updated_at = utc_now()

    await db.commit()
    await db.refresh(collection)
    return _to_quest_collection_response(collection)


@router.delete("/quest-collections/{collection_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_quest_collection(collection_id: UUID, db: AsyncSession = Depends(get_db)) -> Response:
    stmt = select(QuestCollection).where(
        QuestCollection.id == collection_id,
        QuestCollection.is_deleted.is_(False),
    )
    collection = (await db.execute(stmt)).scalar_one_or_none()
    if collection is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Quest collection not found.")

    collection.is_deleted = True
    collection.hlc_timestamp = generate_server_hlc()
    collection.updated_at = utc_now()

    quests = (
        await db.execute(
            select(Quest).where(
                Quest.collection_id == collection_id,
                Quest.is_deleted.is_(False),
            )
        )
    ).scalars().all()
    for quest in quests:
        quest.collection_id = None
        quest.hlc_timestamp = generate_server_hlc()
        quest.updated_at = utc_now()

    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
