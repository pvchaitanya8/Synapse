"""Create a disposable QA user/session for local release testing.

This is a local operator helper, not an application auth endpoint. It uses the
existing backend token/session model so the desktop app exercises normal API
authorization after the session is seeded.
"""

from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
import os
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from uuid import uuid4

from dotenv import load_dotenv
from sqlalchemy import text
from sqlmodel import select

WORKSPACE_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WORKSPACE_ROOT))

load_dotenv(WORKSPACE_ROOT / ".env")

from backend.config import settings  # noqa: E402
from backend.db.models import User, UserOnboarding, UserSession, Vault  # noqa: E402
from backend.db.session import AsyncSessionLocal  # noqa: E402
from backend.security.auth import create_access_token, create_refresh_token  # noqa: E402
from backend.security.rls import bind_rls_context  # noqa: E402
from backend.sync_utils import generate_server_hlc  # noqa: E402


def default_desktop_auth_dir() -> Path:
    appdata = os.environ.get("APPDATA")
    if appdata:
        return Path(appdata) / "com.synapse.app"
    return Path.home() / ".synapse"


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Seed a disposable Synapse QA session.")
    parser.add_argument("--email", default="synapse-release-qa@example.invalid")
    parser.add_argument("--name", default="Synapse Release QA")
    parser.add_argument("--vault-name", default="QA Release Vault")
    parser.add_argument(
        "--desktop-auth-dir",
        type=Path,
        default=default_desktop_auth_dir(),
        help="Directory containing desktop auth_tokens.json.",
    )
    parser.add_argument(
        "--write-desktop-auth",
        action="store_true",
        help="Write auth_tokens.json for the desktop app.",
    )
    return parser.parse_args()


async def main() -> None:
    args = parse_args()
    session_id = uuid4()

    async with AsyncSessionLocal() as db:
        user = (
            await db.execute(select(User).where(User.email == args.email))
        ).scalar_one_or_none()
        if user is None:
            user = User(
                email=args.email,
                google_oauth_id=f"qa-seeded-{uuid4()}",
                name=args.name,
            )
            db.add(user)
            await db.flush()

        bind_rls_context(db, user.id)
        await db.execute(
            text("SELECT set_config('app.current_user_id', :uid, false)"),
            {"uid": str(user.id)},
        )

        onboarding = (
            await db.execute(
                select(UserOnboarding).where(UserOnboarding.user_id == user.id)
            )
        ).scalar_one_or_none()
        if onboarding is None:
            db.add(UserOnboarding(user_id=user.id))

        vault = (
            await db.execute(
                select(Vault).where(
                    Vault.user_id == user.id,
                    Vault.name == args.vault_name,
                    Vault.is_deleted.is_(False),
                )
            )
        ).scalar_one_or_none()
        if vault is None:
            vault = Vault(
                user_id=user.id,
                name=args.vault_name,
                vault_type="cloud",
                icon_emoji="QA",
                hlc_timestamp=generate_server_hlc(),
            )
            db.add(vault)

        refresh_token = create_refresh_token(user.id, session_id)
        db.add(
            UserSession(
                id=session_id,
                user_id=user.id,
                refresh_token_hash=hashlib.sha256(refresh_token.encode()).hexdigest(),
                device_name="Codex QA desktop",
                expires_at=(
                    datetime.now(timezone.utc)
                    + timedelta(days=settings.jwt_refresh_token_expire_days)
                ).replace(tzinfo=None),
            )
        )
        await db.commit()

    access_token = create_access_token(user.id)
    auth_payload = {
        "access_token": access_token,
        "refresh_token": refresh_token,
        "user_id": str(user.id),
        "user_email": user.email,
        "user_name": user.name,
    }

    if args.write_desktop_auth:
        args.desktop_auth_dir.mkdir(parents=True, exist_ok=True)
        auth_path = args.desktop_auth_dir / "auth_tokens.json"
        if auth_path.exists():
            backup_name = (
                f"auth_tokens.backup."
                f"{datetime.now(timezone.utc).strftime('%Y%m%d%H%M%S')}.json"
            )
            backup_path = args.desktop_auth_dir / backup_name
            auth_path.replace(backup_path)
            print(f"Backed up existing desktop session: {backup_path}")
        auth_path.write_text(json.dumps(auth_payload, indent=2), encoding="utf-8")
        print(f"Wrote desktop QA session: {auth_path}")

    print(
        json.dumps(
            {
                "email": user.email,
                "user_id": str(user.id),
                "vault_name": args.vault_name,
                "desktop_auth_dir": str(args.desktop_auth_dir),
                "wrote_desktop_auth": bool(args.write_desktop_auth),
            },
            indent=2,
        )
    )


if __name__ == "__main__":
    asyncio.run(main())
