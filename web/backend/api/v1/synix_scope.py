"""Manage independent owner grants and consent for simulated Synix retrieval."""
import hashlib
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from backend.ai.openai_responses import MAX_OUTPUT_TOKENS
from backend.calendar_write_locks import lock_calendar_writes
from backend.db.models import SynixProviderConsent, SynixSessionMode, SynixSourceGrant, Vault, utc_now
from backend.db.session import get_db
from backend.security.auth import get_current_user_id
from backend.security.account_write_order import hold_account_write_gate
from backend.security.browser_session import BROWSER_AUTHORITY, has_browser_authority, hold_browser_authority
from backend.security.private_scoped_route import PrivateScopedVaultRoute
from backend.security.rls import set_rls_context
from backend.security.web_vault_authority import require_web_vault

router = APIRouter(prefix="/vaults/{vault_id}/synix", tags=["synix-scope"],
                   route_class=PrivateScopedVaultRoute, dependencies=[Depends(set_rls_context)])
mode_router = APIRouter(prefix="/synix/web", tags=["synix-mode"],
                        route_class=PrivateScopedVaultRoute, dependencies=[Depends(set_rls_context)])

SourceCategory = Literal["page", "collection_record", "calendar", "smart_memo"]
DISCLOSURE = "openai-responses-local-simulation-v1"
Actor = Annotated[UUID, Depends(get_current_user_id)]
Db = Annotated[AsyncSession, Depends(get_db)]


class ScopeDecision(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")
    expected_revision: Annotated[int, Field(ge=1, le=2_147_483_647)] | None
    enabled: bool


class ProviderDecision(ScopeDecision):
    disclosure: Literal["openai-responses-local-simulation-v1"]
    request_limit: Annotated[int, Field(ge=1, le=100)]
    max_output_tokens: Annotated[int, Field(ge=1, le=MAX_OUTPUT_TOKENS)]


class GrantState(BaseModel):
    category: SourceCategory
    enabled: bool
    revision: int


class ConsentState(BaseModel):
    provider: Literal["openai"] = "openai"
    route: Literal["simulation"] = "simulation"
    disclosure: str = DISCLOSURE
    enabled: bool
    revision: int
    request_limit: int
    requests_used: int
    max_output_tokens: int


class ScopeState(BaseModel):
    grants: list[GrantState]
    consent: ConsentState | None


class ModeState(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")
    minimal: bool
    generation: Annotated[int, Field(ge=0, le=2_147_483_647)]


def browser_identity(db: AsyncSession) -> UUID:
    authority = db.sync_session.info.get(BROWSER_AUTHORITY)
    if not authority:
        raise HTTPException(404, "Synix is unavailable for this session.")
    return UUID(str(authority["session_id"]))


async def hold_mode_order(db: AsyncSession, session_id: UUID, *, write: bool) -> None:
    key = int.from_bytes(hashlib.sha256(f"synix-mode:{session_id}".encode()).digest()[:8], "big", signed=True)
    function = "pg_advisory_xact_lock" if write else "pg_advisory_xact_lock_shared"
    await db.execute(text(f"SELECT {function}(:key)"), {"key": key})


async def current_mode(db: AsyncSession, *, stable: bool = False) -> ModeState:
    session_id = browser_identity(db)
    if stable:
        await hold_mode_order(db, session_id, write=False)
    mode = await db.get(SynixSessionMode, session_id, populate_existing=True)
    return ModeState(minimal=mode.minimal, generation=mode.generation) if mode else ModeState(minimal=False, generation=0)


@mode_router.get("/mode", response_model=ModeState)
async def get_mode(db: Db) -> ModeState:
    browser_identity(db)
    await hold_browser_authority(db)
    return await current_mode(db)


@mode_router.put("/mode", response_model=ModeState)
async def put_mode(decision: ModeState, actor: Actor, db: Db) -> ModeState:
    session_id = browser_identity(db)
    try:
        await db.execute(text("SET LOCAL lock_timeout = '2s'"))
        await db.execute(text("SET LOCAL statement_timeout = '5s'"))
        await hold_account_write_gate(db, actor)
        await hold_browser_authority(db)
        await hold_mode_order(db, session_id, write=True)
        row = await db.get(SynixSessionMode, session_id)
        generation = row.generation if row else 0
        if decision.generation != generation or generation == 2_147_483_647:
            raise HTTPException(409, "Synix mode changed. Read it again before deciding.")
        state = ModeState(minimal=decision.minimal, generation=generation + 1)
        if row is None:
            db.add(SynixSessionMode(session_id=session_id, user_id=actor, **state.model_dump()))
        else:
            row.minimal, row.generation = state.minimal, state.generation
        await db.commit()
        return state
    except SQLAlchemyError:
        await db.rollback()
        raise HTTPException(503, "Synix mode could not be saved. Read the current mode.") from None


def grant_response(grant: SynixSourceGrant) -> GrantState:
    return GrantState(category=grant.category, enabled=grant.enabled, revision=grant.revision)


def consent_response(consent: SynixProviderConsent) -> ConsentState:
    return ConsentState(enabled=consent.enabled, revision=consent.revision, request_limit=consent.request_limit,
                        requests_used=consent.requests_used, max_output_tokens=consent.max_output_tokens)


async def owned_web_scope(db: AsyncSession, vault: UUID, actor: UUID, *, write: bool,
                          calendar_context: bool = False) -> None:
    if not has_browser_authority(db):
        raise HTTPException(404, "Synix scope is unavailable.")
    await db.execute(text("SET LOCAL lock_timeout = '2s'"))
    await db.execute(text("SET LOCAL statement_timeout = '5s'"))
    owned = await db.scalar(select(Vault.id).where(Vault.id == vault, Vault.user_id == actor,
                                                  Vault.vault_type == "cloud", Vault.is_deleted.is_(False)))
    if owned is None:
        raise HTTPException(404, "Synix scope is unavailable.")
    if calendar_context:
        # Legacy schedule writes take the Calendar fence before the Vault row.
        await hold_account_write_gate(db, actor)
        await lock_calendar_writes(db, vault, reviewing=True)
    access = await require_web_vault(db, vault, actor, "manage" if write else "read", stable_read=True)
    if access.role != "owner":
        raise HTTPException(404, "Synix scope is unavailable.")


def check_revision(row: SynixSourceGrant | SynixProviderConsent | None, decision: ScopeDecision) -> int:
    current = row.revision if row else None
    if decision.expected_revision != current or current == 2_147_483_647:
        raise HTTPException(409, "Synix scope changed. Review the current settings before saving.")
    return (current or 0) + 1


@router.get("/scope", response_model=ScopeState)
async def get_scope(vault_id: UUID, actor: Actor, db: Db) -> ScopeState:
    try:
        await owned_web_scope(db, vault_id, actor, write=False)
        grants = (await db.execute(select(SynixSourceGrant).where(
            SynixSourceGrant.vault_id == vault_id, SynixSourceGrant.user_id == actor,
        ).order_by(SynixSourceGrant.category))).scalars()
        consent = await db.get(SynixProviderConsent, (vault_id, actor, "openai", "simulation"))
        return ScopeState(grants=[grant_response(grant) for grant in grants],
                          consent=consent_response(consent) if consent else None)
    except SQLAlchemyError:
        await db.rollback()
        raise HTTPException(503, "Synix scope could not be loaded. Try again.") from None


@router.put("/source-grants/{category}", response_model=GrantState)
async def put_grant(vault_id: UUID, category: SourceCategory, decision: ScopeDecision, actor: Actor, db: Db) -> GrantState:
    try:
        await owned_web_scope(db, vault_id, actor, write=True)
        row = await db.get(SynixSourceGrant, (vault_id, actor, category))
        revision = check_revision(row, decision)
        if row is None:
            row = SynixSourceGrant(vault_id=vault_id, user_id=actor, category=category,
                                   enabled=decision.enabled, revision=revision)
            db.add(row)
        else:
            row.enabled, row.revision, row.updated_at = decision.enabled, revision, utc_now()
        response = grant_response(row)
        await db.commit()
        return response
    except SQLAlchemyError:
        await db.rollback()
        raise HTTPException(503, "Synix source access could not be saved. Read the current settings.") from None


@router.put("/provider-consent", response_model=ConsentState)
async def put_consent(vault_id: UUID, decision: ProviderDecision, actor: Actor, db: Db) -> ConsentState:
    try:
        await owned_web_scope(db, vault_id, actor, write=True)
        row = await db.get(SynixProviderConsent, (vault_id, actor, "openai", "simulation"))
        revision = check_revision(row, decision)
        if row is None:
            row = SynixProviderConsent(vault_id=vault_id, user_id=actor, provider="openai", route="simulation",
                enabled=decision.enabled, revision=revision, request_limit=decision.request_limit,
                requests_used=0, max_output_tokens=decision.max_output_tokens)
            db.add(row)
        else:
            row.enabled, row.revision, row.updated_at = decision.enabled, revision, utc_now()
            if decision.enabled:
                row.request_limit = decision.request_limit
                row.requests_used = 0
                row.max_output_tokens = decision.max_output_tokens
        response = consent_response(row)
        await db.commit()
        return response
    except SQLAlchemyError:
        await db.rollback()
        raise HTTPException(503, "Synix consent could not be saved. Read the current settings.") from None
