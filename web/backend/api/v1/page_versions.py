from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Response, status
from sqlalchemy import func
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from backend.db.models import Page, PageVersion, utc_now
from backend.db.session import get_db
from backend.schemas.page_versions import CreatePageVersionRequest, PageRestorePreviewResponse, PageRestoreRecoveryResponse, PageRestoreReviewResponse, PageVersionResponse
from backend.schemas.sync import PushRequest
from backend.security.auth import get_current_user_id
from backend.security.rls import set_rls_context
from backend.sync_utils import generate_server_hlc
from backend.page_write_locks import lock_page

router = APIRouter(
    tags=["page-versions"],
    dependencies=[Depends(set_rls_context)],
)

MAX_VERSION_TITLE_LENGTH = 200
MAX_VERSION_SNAPSHOT_BYTES = 2 * 1024 * 1024
MAX_VERSION_WORD_COUNT = 1_000_000


def _normalize_version_title(title: str) -> str:
    normalized = title.strip()
    if not normalized:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Version title cannot be blank.",
        )
    if len(normalized) > MAX_VERSION_TITLE_LENGTH:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Version title must be {MAX_VERSION_TITLE_LENGTH} characters or fewer.",
        )
    return normalized


def _validate_version_payload(payload: CreatePageVersionRequest) -> tuple[str, str, int]:
    title = _normalize_version_title(payload.title)
    content_snapshot = payload.content_snapshot
    if not content_snapshot.strip():
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Version snapshot cannot be blank.",
        )
    if len(content_snapshot.encode("utf-8")) > MAX_VERSION_SNAPSHOT_BYTES:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Version snapshot is too large.",
        )
    if payload.word_count < 0:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Version word count cannot be negative.",
        )
    if payload.word_count > MAX_VERSION_WORD_COUNT:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Version word count is too large.",
        )
    return title, content_snapshot, payload.word_count


def _to_page_version_response(version: PageVersion) -> PageVersionResponse:
    return PageVersionResponse(
        id=str(version.id),
        page_id=str(version.page_id),
        version_number=version.version_number,
        title=version.title,
        content_snapshot=version.content_snapshot,
        word_count=version.word_count,
        created_by=version.created_by,
        hlc_timestamp=version.hlc_timestamp,
        is_deleted=version.is_deleted,
        created_at=version.created_at.isoformat(),
        updated_at=version.updated_at.isoformat(),
    )


async def _ensure_page_exists(db: AsyncSession, page_id: UUID) -> None:
    stmt = select(Page).where(Page.id == page_id, Page.is_deleted.is_(False))
    page = (await db.execute(stmt)).scalar_one_or_none()
    if page is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Page not found.")


async def _get_active_page_version(db: AsyncSession, version_id: UUID) -> PageVersion:
    stmt = select(PageVersion).where(
        PageVersion.id == version_id,
        PageVersion.is_deleted.is_(False),
    )
    version = (await db.execute(stmt)).scalar_one_or_none()
    if version is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Page version not found.",
        )
    return version


@router.get("/pages/{page_id}/versions", response_model=list[PageVersionResponse])
async def list_page_versions(
    page_id: UUID,
    db: AsyncSession = Depends(get_db),
) -> list[PageVersionResponse]:
    await _ensure_page_exists(db, page_id)

    stmt = (
        select(PageVersion)
        .where(PageVersion.page_id == page_id, PageVersion.is_deleted.is_(False))
        .order_by(PageVersion.version_number.desc())
    )
    versions = (await db.execute(stmt)).scalars().all()
    return [_to_page_version_response(version) for version in versions]


@router.post(
    "/pages/{page_id}/versions",
    response_model=PageVersionResponse,
    status_code=status.HTTP_201_CREATED,
)
async def create_page_version(
    page_id: UUID,
    payload: CreatePageVersionRequest,
    db: AsyncSession = Depends(get_db),
) -> PageVersionResponse:
    await lock_page(db, page_id)
    title, content_snapshot, word_count = _validate_version_payload(payload)

    max_version_stmt = select(func.max(PageVersion.version_number)).where(
        PageVersion.page_id == page_id,
    )
    current_max = (await db.execute(max_version_stmt)).scalar_one_or_none()
    next_version = (current_max or 0) + 1

    version = PageVersion(
        page_id=page_id,
        version_number=next_version,
        title=title,
        content_snapshot=content_snapshot,
        word_count=word_count,
        created_by=payload.created_by,
        hlc_timestamp=generate_server_hlc(),
        updated_at=utc_now(),
    )
    db.add(version)
    await db.commit()
    await db.refresh(version)
    return _to_page_version_response(version)


@router.get("/page-versions/{version_id}", response_model=PageVersionResponse)
async def get_page_version(
    version_id: UUID,
    db: AsyncSession = Depends(get_db),
) -> PageVersionResponse:
    version = await _get_active_page_version(db, version_id)
    return _to_page_version_response(version)


@router.get('/pages/{page_id}/versions/{version_id}/restore-preview', response_model=PageRestorePreviewResponse)
async def get_page_restore_preview(
    page_id: UUID,
    version_id: UUID,
    response: Response,
    db: AsyncSession = Depends(get_db),
    current_user_id: UUID = Depends(get_current_user_id),
) -> PageRestorePreviewResponse:
    from backend.page_restore_sync import read_page_restore_preview
    response.headers['Cache-Control'] = 'private, no-store'
    return await read_page_restore_preview(db, page_id, version_id, current_user_id)


@router.post('/pages/{page_id}/versions/{version_id}/restore-review', response_model=PageRestoreReviewResponse)
async def review_page_restore(
    page_id: UUID,
    version_id: UUID,
    payload: PushRequest,
    response: Response,
    db: AsyncSession = Depends(get_db),
    current_user_id: UUID = Depends(get_current_user_id),
) -> PageRestoreReviewResponse:
    from backend.page_restore_sync import read_page_restore_review
    response.headers['Cache-Control'] = 'private, no-store'
    return await read_page_restore_review(db, page_id, version_id, current_user_id, payload)


@router.post('/pages/{page_id}/versions/{version_id}/restore-recovery', response_model=PageRestoreRecoveryResponse)
async def read_page_restore_recovery(
    page_id: UUID,
    version_id: UUID,
    payload: PushRequest,
    response: Response,
    db: AsyncSession = Depends(get_db),
    current_user_id: UUID = Depends(get_current_user_id),
) -> PageRestoreRecoveryResponse:
    from backend.page_restore_sync import read_page_restore_recovery as read_recovery
    response.headers['Cache-Control'] = 'private, no-store'
    return await read_recovery(db, page_id, version_id, current_user_id, payload)


@router.delete("/page-versions/{version_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_page_version(
    version_id: UUID,
    db: AsyncSession = Depends(get_db),
) -> Response:
    page_id = (await db.execute(select(PageVersion.page_id).where(PageVersion.id == version_id))).scalar_one_or_none()
    if page_id is None:
        raise HTTPException(404, 'Page version not found.')
    await lock_page(db, page_id, allow_deleted=True)
    version = await _get_active_page_version(db, version_id)
    version.is_deleted = True
    version.hlc_timestamp = generate_server_hlc()
    version.updated_at = utc_now()
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
