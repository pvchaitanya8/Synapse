from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Response, status
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from backend.db.models import Vault, utc_now
from backend.db.session import get_db
from backend.schemas.vaults import CreateVaultRequest, UpdateVaultRequest, VaultResponse
from backend.security.auth import get_current_user_id
from backend.security.rls import set_rls_context
from backend.security.web_vault_authority import hold_owned_vault_lifecycles
from backend.sync_utils import generate_server_hlc

router = APIRouter(
    prefix="/vaults",
    tags=["vaults"],
    dependencies=[Depends(set_rls_context)],
)


def _to_vault_response(vault: Vault) -> VaultResponse:
    return VaultResponse(
        id=str(vault.id),
        name=vault.name,
        vault_type=vault.vault_type,
        icon_emoji=vault.icon_emoji,
        created_at=vault.created_at.isoformat(),
        updated_at=vault.updated_at.isoformat(),
    )


@router.get("/", response_model=list[VaultResponse])
async def list_vaults(db: AsyncSession = Depends(get_db)) -> list[VaultResponse]:
    stmt = (
        select(Vault)
        .where(Vault.is_deleted.is_(False))
        .order_by(Vault.created_at.asc())
    )
    vaults = (await db.execute(stmt)).scalars().all()
    return [_to_vault_response(vault) for vault in vaults]


@router.post("/", response_model=VaultResponse, status_code=status.HTTP_201_CREATED)
async def create_vault(
    payload: CreateVaultRequest,
    db: AsyncSession = Depends(get_db),
    user_id: UUID = Depends(get_current_user_id),
) -> VaultResponse:
    if payload.vault_type == "local":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Local vaults are managed on the desktop client.",
        )
    if payload.vault_type != "cloud":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="vault_type must be either 'cloud' or 'local'.",
        )

    vault = Vault(
        user_id=user_id,
        name=payload.name,
        vault_type=payload.vault_type,
        icon_emoji=payload.icon_emoji,
        hlc_timestamp=generate_server_hlc(),
    )
    db.add(vault)
    await db.commit()
    await db.refresh(vault)
    return _to_vault_response(vault)


@router.patch("/{vault_id}", response_model=VaultResponse)
async def update_vault(
    vault_id: UUID,
    payload: UpdateVaultRequest,
    db: AsyncSession = Depends(get_db),
) -> VaultResponse:
    stmt = select(Vault).where(Vault.id == vault_id, Vault.is_deleted.is_(False))
    vault = (await db.execute(stmt)).scalar_one_or_none()
    if vault is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Vault not found.")

    if payload.name is None and payload.icon_emoji is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="At least one field must be provided for update.",
        )

    if payload.name is not None:
        vault.name = payload.name
    if payload.icon_emoji is not None:
        vault.icon_emoji = payload.icon_emoji
    vault.hlc_timestamp = generate_server_hlc()
    vault.updated_at = utc_now()

    await db.commit()
    await db.refresh(vault)
    return _to_vault_response(vault)


@router.delete("/{vault_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_vault(
    vault_id: UUID, db: AsyncSession = Depends(get_db), user_id: UUID = Depends(get_current_user_id),
) -> Response:
    await hold_owned_vault_lifecycles(db, user_id, {vault_id})
    stmt = select(Vault).where(Vault.id == vault_id, Vault.is_deleted.is_(False))
    vault = (await db.execute(stmt)).scalar_one_or_none()
    if vault is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Vault not found.")

    vault.is_deleted = True
    vault.hlc_timestamp = generate_server_hlc()
    vault.updated_at = utc_now()

    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
