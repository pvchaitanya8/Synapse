import logging
from uuid import UUID

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request, status
from pydantic import BaseModel
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select
from starlette.concurrency import run_in_threadpool

from backend.config import settings
from backend.db.models import PushToken, Quest, User, Vault, utc_now
from backend.db.session import get_db
from backend.rate_limiter import limiter
from backend.security.auth import get_current_user_id
from backend.security.account_write_order import hold_account_write_gate
from backend.security.browser_session import authorize_browser_account_erasure
from backend.security.rls import set_rls_context
from backend.utils.storage import delete_object, list_object_keys, r2_configured

router = APIRouter(tags=["users"], dependencies=[Depends(set_rls_context)])
logger = logging.getLogger(__name__)


class RegisterPushTokenRequest(BaseModel):
    token: str
    device_name: str | None = None
    platform: str = "unknown"


class PushTokenResponse(BaseModel):
    id: str
    token: str
    device_name: str | None
    platform: str
    is_active: bool


@router.post(
    "/users/push-token",
    response_model=PushTokenResponse,
    status_code=status.HTTP_200_OK,
)
@limiter.limit("20/hour")
async def register_push_token(
    request: Request,
    payload: RegisterPushTokenRequest,
    user_id: UUID = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> PushTokenResponse:
    """Register or update a push notification token for the current user's device."""
    # Check if this exact token already exists
    stmt = select(PushToken).where(PushToken.token == payload.token)
    existing = (await db.execute(stmt)).scalar_one_or_none()

    if existing:
        # Update ownership (token might have moved to a different user after reinstall)
        existing.user_id = user_id
        existing.device_name = payload.device_name
        existing.platform = payload.platform
        existing.is_active = True
        existing.updated_at = utc_now()
        await db.commit()
        await db.refresh(existing)
        return PushTokenResponse(
            id=str(existing.id),
            token=existing.token,
            device_name=existing.device_name,
            platform=existing.platform,
            is_active=existing.is_active,
        )

    # Create new
    push_token = PushToken(
        user_id=user_id,
        token=payload.token,
        device_name=payload.device_name,
        platform=payload.platform,
    )
    db.add(push_token)
    await db.commit()
    await db.refresh(push_token)
    return PushTokenResponse(
        id=str(push_token.id),
        token=push_token.token,
        device_name=push_token.device_name,
        platform=push_token.platform,
        is_active=push_token.is_active,
    )


@router.delete("/users/push-token", status_code=status.HTTP_204_NO_CONTENT)
async def unregister_push_token(
    token: str,
    user_id: UUID = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> None:
    """Deactivate a push token (e.g., on logout)."""
    stmt = select(PushToken).where(
        PushToken.token == token,
        PushToken.user_id == user_id,
    )
    push_token = (await db.execute(stmt)).scalar_one_or_none()
    if push_token:
        push_token.is_active = False
        push_token.updated_at = utc_now()
        await db.commit()

_LANGSMITH_METADATA_DELETE_START_TIME = "1970-01-01T00:00:00Z"


async def _purge_r2_attachment_objects(user_id: UUID, db: AsyncSession) -> int:
    if not r2_configured():
        return 0

    # Lock the same parents as uploads before external cleanup. Include tombstones and
    # unacknowledged object writes; never trust client-synced storage keys for deletion.
    quest_ids = (await db.execute(select(Quest.id).join(Vault, Vault.id == Quest.vault_id)
        .where(Vault.user_id == user_id).order_by(Quest.id).with_for_update(of=(Quest, Vault)))).scalars().all()
    keys: set[str] = set()
    for quest_id in quest_ids:
        prefix = f"attachments/{quest_id}/"
        objects = await run_in_threadpool(list_object_keys, prefix)
        keys.update(key for key in objects if key.startswith(prefix))

    vault_ids = (await db.execute(select(Vault.id).where(Vault.user_id == user_id)
        .order_by(Vault.id).with_for_update())).scalars().all()
    for vault_id in vault_ids:
        prefix = f"media/{vault_id}/"
        objects = await run_in_threadpool(list_object_keys, prefix)
        keys.update(key for key in objects if key.startswith(prefix))

    for key in sorted(keys):
        await run_in_threadpool(delete_object, key)
    return len(keys)


async def _purge_user_redis_keys(request: Request, user_id: UUID) -> int:
    redis = getattr(request.app.state, "redis", None)
    if redis is None:
        return 0

    keys: list[str] = []
    async for key in redis.scan_iter(match=f"user:{user_id}:*"):
        keys.append(key)

    if keys:
        await redis.delete(*keys)
    return len(keys)


async def _request_langsmith_trace_deletion(user_id: UUID) -> bool:
    api_key = settings.langsmith_api_key or settings.langchain_api_key
    if not api_key:
        return False

    async with httpx.AsyncClient(timeout=10.0) as client:
        response = await client.post(
            settings.langsmith_trace_delete_url,
            headers={
                "x-api-key": api_key,
                "Content-Type": "application/json",
            },
            json={
                "session_id": None,
                "trace_ids": None,
                "metadata": {"user_id": str(user_id)},
                "delete_examples": False,
                "start_time": _LANGSMITH_METADATA_DELETE_START_TIME,
            },
        )
        response.raise_for_status()
    return True


async def _run_external_deletion_cascade(request: Request, user_id: UUID, db: AsyncSession) -> None:
    try:
        await _purge_r2_attachment_objects(user_id, db)
        await _purge_user_redis_keys(request, user_id)
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="Failed to complete external account deletion cascade.",
        ) from exc

    try:
        await _request_langsmith_trace_deletion(user_id)
    except httpx.HTTPStatusError as exc:
        logger.warning(
            "LangSmith trace deletion request failed for user_id=%s status=%s",
            user_id,
            exc.response.status_code,
        )
    except httpx.HTTPError as exc:
        logger.warning("LangSmith trace deletion request failed for user_id=%s error=%s", user_id, exc)


@router.delete("/users/me", status_code=status.HTTP_204_NO_CONTENT)
async def delete_current_user(
    request: Request,
    user_id: UUID = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> None:
    """Hard delete the current user and cascade all server-side user data."""
    await hold_account_write_gate(db, user_id, erasing=True)
    user = await db.get(User, user_id)
    if not user:
        raise HTTPException(status_code=404, detail="User not found")

    await authorize_browser_account_erasure(db)
    await _run_external_deletion_cascade(request, user_id, db)

    # Direct user-owned tables
    await db.execute(text("DELETE FROM analytics_event WHERE user_id = :uid"), {"uid": str(user_id)})
    await db.execute(text("DELETE FROM feedback_item WHERE user_id = :uid"), {"uid": str(user_id)})
    await db.execute(text("DELETE FROM user_exit_survey WHERE user_id = :uid"), {"uid": str(user_id)})
    await db.execute(text("DELETE FROM user_onboarding WHERE user_id = :uid"), {"uid": str(user_id)})
    await db.execute(text("DELETE FROM push_token WHERE user_id = :uid"), {"uid": str(user_id)})
    await db.execute(text("DELETE FROM user_session WHERE user_id = :uid"), {"uid": str(user_id)})
    await db.execute(text("DELETE FROM synix_review_action WHERE user_id = :uid"), {"uid": str(user_id)})

    await db.execute(
        text(
            "DELETE FROM synix_message WHERE conversation_id IN "
            "(SELECT id FROM synix_conversation WHERE user_id = :uid)"
        ),
        {"uid": str(user_id)},
    )
    await db.execute(text("DELETE FROM synix_conversation WHERE user_id = :uid"), {"uid": str(user_id)})

    await db.execute(text("DELETE FROM habit_completion WHERE user_id = :uid"), {"uid": str(user_id)})
    await db.execute(text("DELETE FROM habit WHERE user_id = :uid"), {"uid": str(user_id)})
    await db.execute(text("DELETE FROM capture_item WHERE user_id = :uid"), {"uid": str(user_id)})
    await db.execute(text("DELETE FROM page_template WHERE user_id = :uid"), {"uid": str(user_id)})
    await db.execute(text("DELETE FROM quest_attachment WHERE user_id = :uid"), {"uid": str(user_id)})

    # Target all vaults tied to this user to cascade deletion of cloud entities
    vaults = (await db.execute(select(Vault).where(Vault.user_id == user_id))).scalars().all()
    for vault in vaults:
        vid = str(vault.id)
        await db.execute(text("DELETE FROM page_version WHERE page_id IN (SELECT id FROM page WHERE vault_id = :vid)"), {"vid": vid})
        await db.execute(text("DELETE FROM block WHERE page_id IN (SELECT id FROM page WHERE vault_id = :vid)"), {"vid": vid})
        await db.execute(text("DELETE FROM knowledge_graph_edge WHERE vault_id = :vid"), {"vid": vid})
        await db.execute(text("DELETE FROM entity_tag WHERE tag_id IN (SELECT id FROM tag WHERE vault_id = :vid)"), {"vid": vid})

        # Core entities
        await db.execute(text("DELETE FROM canvas_edge WHERE canvas_id IN (SELECT id FROM canvas WHERE vault_id = :vid)"), {"vid": vid})
        await db.execute(text("DELETE FROM canvas_node WHERE canvas_id IN (SELECT id FROM canvas WHERE vault_id = :vid)"), {"vid": vid})
        await db.execute(text("DELETE FROM notification_event WHERE vault_id = :vid"), {"vid": vid})
        # Time blocks can reference both pages and quests, so remove them before either parent.
        await db.execute(text("DELETE FROM time_block WHERE vault_id = :vid"), {"vid": vid})
        await db.execute(text("DELETE FROM canvas WHERE vault_id = :vid"), {"vid": vid})
        await db.execute(text("DELETE FROM page WHERE vault_id = :vid"), {"vid": vid})
        await db.execute(text("DELETE FROM folder WHERE vault_id = :vid"), {"vid": vid})
        await db.execute(text("DELETE FROM tag WHERE vault_id = :vid"), {"vid": vid})

        # Additional features
        await db.execute(text("DELETE FROM quest_subtask WHERE quest_id IN (SELECT id FROM quest WHERE vault_id = :vid)"), {"vid": vid})
        await db.execute(text("DELETE FROM quest_reminder WHERE quest_id IN (SELECT id FROM quest WHERE vault_id = :vid)"), {"vid": vid})
        await db.execute(text("DELETE FROM quest WHERE vault_id = :vid"), {"vid": vid})
        await db.execute(text("DELETE FROM quest_collection WHERE vault_id = :vid"), {"vid": vid})
        await db.execute(text("DELETE FROM calendar_event_reminder WHERE event_id IN (SELECT id FROM calendar_event WHERE vault_id = :vid)"), {"vid": vid})
        await db.execute(text("DELETE FROM calendar_event WHERE vault_id = :vid"), {"vid": vid})

        # Finally delete vault
        await db.execute(text("DELETE FROM vault WHERE id = :vid"), {"vid": vid})

    await db.delete(user)
    await db.commit()
