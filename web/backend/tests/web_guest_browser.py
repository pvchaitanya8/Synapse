"""Run a real, same-origin demo browser against a fresh synthetic database."""
import asyncio
from base64 import urlsafe_b64encode
import hashlib
import json
import os
import re
import secrets
import socket
import subprocess
import threading
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace
from urllib.parse import parse_qs
from uuid import uuid4

from backend.tests.environment import configure_test_environment

ROOT = Path(__file__).resolve().parents[2]


def install_evaluator_identity(origin: str) -> tuple[str, str]:
    """Replace only the provider exchange inside this disposable test process."""
    import httpx
    from backend.api.v1 import web_auth

    code = secrets.token_urlsafe(32)
    excluded_code = secrets.token_urlsafe(32)
    access = secrets.token_urlsafe(32)
    excluded_access = secrets.token_urlsafe(32)

    def provider(request: httpx.Request) -> httpx.Response:
        if request.method == "POST" and str(request.url) == "https://oauth2.googleapis.com/token":
            form = parse_qs(request.content.decode())
            verifier = form.get("code_verifier", [""])[0]
            challenge = urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
            received, _, proposed = form.get("code", [""])[0].partition(".")
            if (received in (code, excluded_code) and proposed == challenge and len(verifier) >= 43
                    and form.get("redirect_uri") == [origin + "/api/v1/auth/web/callback"]):
                return httpx.Response(200, json={"access_token": access if received == code else excluded_access})
            return httpx.Response(400, json={"error": "synthetic_invalid_exchange"})
        if (request.method == "GET" and str(request.url) == "https://www.googleapis.com/oauth2/v3/userinfo"
                and request.headers.get("authorization") == f"Bearer {access}"):
            return httpx.Response(200, json={"sub": "qualified-local-evaluator", "email": "evaluator@example.test",
                                             "email_verified": True, "name": "Synthetic Evaluator"})
        if (request.method == "GET" and str(request.url) == "https://www.googleapis.com/oauth2/v3/userinfo"
                and request.headers.get("authorization") == f"Bearer {excluded_access}"):
            return httpx.Response(200, json={"sub": "excluded-local-evaluator", "email": "excluded@example.test",
                                             "email_verified": True, "name": "Excluded Evaluator"})
        return httpx.Response(403, json={"error": "synthetic_destination_refused"})

    def client(**options):
        return httpx.AsyncClient(transport=httpx.MockTransport(provider), trust_env=False, **options)

    web_auth.httpx = SimpleNamespace(AsyncClient=client, HTTPError=httpx.HTTPError)
    return code, excluded_code


async def create_invitations() -> tuple[str, str]:
    from sqlalchemy.ext.asyncio import create_async_engine

    from backend.services.web_guest_administration import issue_invitation

    owner_url = os.environ["TEST_MIGRATION_DATABASE_URL"]
    if owner_url == os.environ["TEST_DATABASE_URL"]:
        raise RuntimeError("A distinct migration role is required.")
    engine = create_async_engine(owner_url)
    try:
        async with engine.begin() as db:
            _, first = await issue_invitation(db, lifetime=timedelta(minutes=10))
            _, second = await issue_invitation(db, lifetime=timedelta(minutes=10))
    finally:
        await engine.dispose()
    return first, second


async def create_regular_session(*, unlocked: bool = False) -> str:
    from backend.db.models import User, UserSession
    from backend.db.session import AsyncSessionLocal, engine
    from backend.security.auth import create_refresh_token
    from backend.security.identity_context import set_identity_context

    user_id, session_id = uuid4(), uuid4()
    token = create_refresh_token(user_id, session_id)
    try:
        async with AsyncSessionLocal() as db:
            await set_identity_context(db, user_id)
            db.add(User(id=user_id, name="Regular synthetic account", email=f"{user_id}@example.test",
                        google_oauth_id=f"qa-{user_id}"))
            await db.flush()
            db.add(UserSession(id=session_id, user_id=user_id, device_name="Synapse Web",
                               refresh_token_hash=hashlib.sha256(token.encode()).hexdigest(),
                               browser_unlocked=unlocked,
                               expires_at=datetime.now(timezone.utc) + timedelta(hours=1)))
            await db.commit()
    finally:
        await engine.dispose()
    return token


async def create_shared_cache_fixture(owner_token: str, viewer_token: str) -> tuple[str, str]:
    from uuid import UUID

    from backend.db.models import Page, Vault, VaultMembership
    from backend.db.session import AsyncSessionLocal, engine
    from backend.security.auth import decode_token
    from backend.security.identity_context import set_identity_context
    from backend.sync_utils import generate_server_hlc

    owner, viewer = (UUID(decode_token(token)["sub"]) for token in (owner_token, viewer_token))
    vault, page = uuid4(), uuid4()
    try:
        async with AsyncSessionLocal() as db:
            await set_identity_context(db, owner)
            db.add(Vault(id=vault, user_id=owner, name="Synthetic cache fixture", vault_type="cloud",
                         hlc_timestamp=generate_server_hlc()))
            await db.flush()
            db.add(VaultMembership(vault_id=vault, owner_id=owner, user_id=viewer, role="viewer"))
            db.add(Page(id=page, vault_id=vault, title="Cache custody observation", hlc_timestamp=generate_server_hlc()))
            await db.commit()
    finally:
        await engine.dispose()
    return str(vault), str(page)


async def create_notification_fixture(owner_token: str) -> None:
    from uuid import UUID

    from backend.db.models import NotificationEvent, Page, Vault, utc_now
    from backend.db.session import AsyncSessionLocal, engine
    from backend.security.auth import decode_token
    from backend.security.identity_context import set_identity_context
    from backend.sync_utils import generate_server_hlc

    actor = UUID(decode_token(owner_token)["sub"])
    vault, page = uuid4(), uuid4()
    try:
        async with AsyncSessionLocal() as db:
            await set_identity_context(db, actor)
            db.add(Vault(id=vault, user_id=actor, name="Notification review", vault_type="cloud",
                         hlc_timestamp=generate_server_hlc()))
            await db.flush()
            db.add(Page(id=page, vault_id=vault, title="Calibration checklist", hlc_timestamp=generate_server_hlc()))
            for priority, title in (("critical", "Critical calibration"), ("normal", "Ordinary calibration")):
                db.add(NotificationEvent(vault_id=vault, source_module="system", source_entity_id=page, fire_at=utc_now(),
                    priority=priority, status="fired", hlc_timestamp=generate_server_hlc(),
                    payload=json.dumps({"title": title, "body": "Review the calibration checklist.",
                                        "action": "open_entity", "entity_type": "page"})))
            await db.commit()
    finally:
        await engine.dispose()


def main() -> int:
    from sqlalchemy import text
    from sqlalchemy.ext.asyncio import create_async_engine
    import uvicorn
    from starlette.responses import FileResponse
    from starlette.staticfiles import StaticFiles

    output = Path(os.environ["SYNAPSE_GUEST_BROWSER_OUTPUT"]).resolve()
    if not output.is_relative_to((ROOT / ".pipeline-local" / "fresh-install").resolve()):
        raise RuntimeError("Guest browser output must be under the owned fresh-install receipt.")
    build = Path(os.environ["SYNAPSE_GUEST_BROWSER_BUILD"]).resolve()
    if not build.is_relative_to((ROOT / ".pipeline-local" / "desktop-builds").resolve()):
        raise RuntimeError("Guest browser needs its owned application build.")
    configure_test_environment(os.environ)
    evaluator = os.environ.get("SYNAPSE_LOCAL_EVALUATOR") == "1"
    evaluator_mcp = os.environ.get("SYNAPSE_CONNECTED_MCP") == "1"
    focus_case = os.environ.get("SYNAPSE_CONNECTED_FOCUSED_BROWSER")
    focused = focus_case in ("1", "suite", "smart-memo", "quest-recovery", "chrono-search", "notification",
                             "cloud-export", "graph-path", "graph-views", "page-template", "filing-provenance", "capture-taxonomy", "vault-taxonomy",
                             "synix-stream-progress")
    if focused and (evaluator or os.environ.get("SYNAPSE_CONNECTED_BROWSER_JOURNEYS") != "1"):
        raise RuntimeError("The connected diagnostic needs its own fixture scope.")
    if evaluator_mcp and not evaluator:
        raise RuntimeError("The private MCP diagnostic requires the owned evaluator fixture.")
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        listener.listen()
        port = listener.getsockname()[1]
        origin = f"http://127.0.0.1:{port}"
        os.environ.update(WEB_ORIGIN=origin, WEB_GUEST_DEMO_ENABLED="false" if evaluator or focused else "true",
                          WEB_GUEST_KEY="" if evaluator else secrets.token_hex(32),
                          WEB_SHARED_VAULT_ENABLED="false" if evaluator or focused else "true",
                          WEB_EVALUATOR_PREVIEW_ENABLED="true" if evaluator else "false",
                          WEB_EVALUATOR_GOOGLE_SUBJECTS='["qualified-local-evaluator"]' if evaluator else '[]')

        async def verify_role() -> None:
            engine = create_async_engine(os.environ["TEST_DATABASE_URL"])
            try:
                async with engine.connect() as connection:
                    row = (await connection.execute(text(
                        "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user"
                    ))).one()
                    if any(row):
                        raise RuntimeError("The browser runtime must be restricted.")
            finally:
                await engine.dispose()

        asyncio.run(verify_role())
        if evaluator:
            code, excluded_code = install_evaluator_identity(origin)
            fixtures = {"SYNAPSE_E2E_EVALUATOR_CODE": code, "SYNAPSE_E2E_EXCLUDED_EVALUATOR_CODE": excluded_code}
            credentials = (code, excluded_code)
            cases = ["e2e/databank.real.spec.ts"]
            if evaluator_mcp:
                calendar_session = asyncio.run(create_regular_session())
                fixtures.update(SYNAPSE_E2E_EVALUATOR_MCP="1", SYNAPSE_E2E_SYNIX_CALENDAR_SESSION=calendar_session)
                credentials = (*credentials, calendar_session)
                cases += ["e2e/connectedWorkspace.real.spec.ts", "--grep",
                          "Databank persists records|previews only eligible Synix Calendar events"]
        elif focus_case == "vault-taxonomy":
            fixtures = {key: asyncio.run(create_regular_session()) for key in (
                "SYNAPSE_E2E_VAULT_TAG_SESSION", "SYNAPSE_E2E_CAPTURE_ARCHIVE_SESSION",
            )}
            credentials = tuple(fixtures.values())
            cases = ["e2e/connectedWorkspace.real.spec.ts", "--grep",
                     "manages and recovers stable Vault tags|recovers and restores an archived Capture"]
        elif focus_case == "capture-taxonomy":
            token = asyncio.run(create_regular_session())
            fixtures = {"SYNAPSE_E2E_CAPTURE_ARCHIVE_SESSION": token}
            credentials = (token,)
            cases = ["e2e/connectedWorkspace.real.spec.ts", "--grep", "recovers and restores an archived Capture"]
        elif focus_case == "filing-provenance":
            fixtures = {key: asyncio.run(create_regular_session()) for key in (
                "SYNAPSE_E2E_DATABANK_PROVENANCE_SESSION", "SYNAPSE_E2E_PAGE_TEMPLATE_SESSION",
                "SYNAPSE_E2E_SMART_MEMO_SESSION", "SYNAPSE_E2E_CAPTURE_DIRECT_SESSION",
                "SYNAPSE_E2E_CAPTURE_ARCHIVE_SESSION",
            )}
            credentials = tuple(fixtures.values())
            cases = ["e2e/connectedWorkspace.real.spec.ts", "--grep",
                     "follows current Databank filing links|reviews and recovers a template insertion"
                     "|reviews and recovers individual Smart Memo outputs|reopens verified direct Capture filing"
                     "|recovers and restores an archived Capture"]
        elif focus_case == "page-template":
            fixtures = {key: asyncio.run(create_regular_session()) for key in (
                "SYNAPSE_E2E_PAGE_TEMPLATE_SESSION", "SYNAPSE_E2E_GRAPH_VIEWS_SESSION",
            )}
            credentials = tuple(fixtures.values())
            cases = ["e2e/connectedWorkspace.real.spec.ts", "--grep",
                     "reviews and recovers a template insertion|saves and recovers a private Graph view"]
        elif focus_case == "graph-views":
            fixtures = {key: asyncio.run(create_regular_session()) for key in (
                "SYNAPSE_E2E_GRAPH_VIEWS_SESSION", "SYNAPSE_E2E_GRAPH_PATH_SESSION",
            )}
            credentials = tuple(fixtures.values())
            cases = ["e2e/connectedWorkspace.real.spec.ts", "--grep",
                     "saves and recovers a private Graph view|traces a current Graph path"]
        elif focus_case == "graph-path":
            fixtures = {key: asyncio.run(create_regular_session()) for key in (
                "SYNAPSE_E2E_GRAPH_PATH_SESSION", "SYNAPSE_E2E_GRAPH_AUTHORING_SESSION",
            )}
            credentials = tuple(fixtures.values())
            cases = ["e2e/connectedWorkspace.real.spec.ts", "--grep",
                     "traces a current Graph path|authors the first current Graph link"]
        elif focus_case == "cloud-export":
            token = asyncio.run(create_regular_session())
            fixtures = {"SYNAPSE_E2E_CONTEXT_EXPORT_SESSION": token}
            credentials = (token,)
            cases = ["e2e/connectedWorkspace.real.spec.ts", "--grep", "exports an open Page and Canvas"]
        elif focus_case == "notification":
            token = asyncio.run(create_regular_session())
            asyncio.run(create_notification_fixture(token))
            fixtures = {"SYNAPSE_E2E_NOTIFICATION_SESSION": token}
            credentials = (token,)
            cases = ["e2e/connectedWorkspace.real.spec.ts", "--grep", "keeps a Critical alert unread"]
        elif focus_case == "synix-stream-progress":
            fixtures = {key: asyncio.run(create_regular_session()) for key in (
                "SYNAPSE_E2E_SYNIX_STREAM_SESSION", "SYNAPSE_E2E_SYNIX_RESEARCH_SESSION",
            )}
            credentials = tuple(fixtures.values())
            cases = ["e2e/connectedWorkspace.real.spec.ts", "--grep",
                     "cancels a partial Synix stream|grants Synix selected sources"]
        elif focus_case == "chrono-search":
            fixtures = {key: asyncio.run(create_regular_session()) for key in (
                "SYNAPSE_E2E_TIME_BLOCK_SESSION", "SYNAPSE_E2E_CONNECTED_GRAPH_SESSION", "SYNAPSE_E2E_SYNIX_CALENDAR_SESSION",
                "SYNAPSE_E2E_SECTOGRAPH_SESSION",
            )}
            credentials = tuple(fixtures.values())
            cases = ["e2e/connectedWorkspace.real.spec.ts", "--grep",
                     ("reviews a private time block|previews an owned Sectograph day|opens canonical Graph connections"
                      "|previews only eligible Synix Calendar events")]
        elif focus_case == "quest-recovery":
            fixtures = {key: asyncio.run(create_regular_session()) for key in (
                "SYNAPSE_E2E_SYNIX_QUEST_SESSION", "SYNAPSE_E2E_SYNIX_QUEST_RECOVERY_SESSION",
                "SYNAPSE_E2E_SMART_MEMO_SESSION", "SYNAPSE_E2E_SYNIX_CALENDAR_SESSION",
            )}
            credentials = tuple(fixtures.values())
            cases = ["e2e/connectedWorkspace.real.spec.ts", "--grep",
                     ("reviews and reconciles one simulated Synix Quest|reopens the original Synix Quest proposals"
                      "|reviews and recovers individual Smart Memo outputs|previews only eligible Synix Calendar events")]
        elif focus_case == "smart-memo":
            token = asyncio.run(create_regular_session())
            fixtures = {"SYNAPSE_E2E_SMART_MEMO_SESSION": token}
            credentials = (token,)
            cases = ["e2e/connectedWorkspace.real.spec.ts", "--grep",
                     "reviews and recovers individual Smart Memo outputs"]
        elif focused:
            fixtures = {
                key: asyncio.run(create_regular_session()) for key in (
                    "SYNAPSE_E2E_CHRONO_MARKER_SESSION", "SYNAPSE_E2E_CHRONO_ZONE_SESSION",
                    "SYNAPSE_E2E_CHRONO_RECURRENCE_SESSION", "SYNAPSE_E2E_CONNECTED_GRAPH_SESSION",
                    "SYNAPSE_E2E_SYNIX_QUEST_SESSION", "SYNAPSE_E2E_SYNIX_QUEST_RECOVERY_SESSION",
                    "SYNAPSE_E2E_GRAPH_AUTHORING_SESSION", "SYNAPSE_E2E_GRAPH_PATH_SESSION",
                    "SYNAPSE_E2E_GRAPH_VIEWS_SESSION",
                    "SYNAPSE_E2E_PAGE_TEMPLATE_SESSION",
                    "SYNAPSE_E2E_DATABANK_PROVENANCE_SESSION",
                    "SYNAPSE_E2E_CAPTURE_DIRECT_SESSION",
                    "SYNAPSE_E2E_CAPTURE_ARCHIVE_SESSION", "SYNAPSE_E2E_VAULT_TAG_SESSION",
                    "SYNAPSE_E2E_SYNIX_CALENDAR_SESSION", "SYNAPSE_E2E_TIME_BLOCK_SESSION",
                    "SYNAPSE_E2E_SYNIX_RESEARCH_SESSION",
                    "SYNAPSE_E2E_PAGE_RESTORE_SESSION",
                    "SYNAPSE_E2E_SMART_MEMO_SESSION", "SYNAPSE_E2E_CONTEXT_EXPORT_SESSION",
                )
            }
            credentials = tuple(fixtures.values())
            cases = ["e2e/connectedWorkspace.real.spec.ts", "e2e/knowledge-graph.spec.ts", "--grep",
                     ("opens current Chrono dates|opens canonical Graph connections|reviews and reconciles one simulated Synix Quest"
                      "|reopens the original Synix Quest proposals|requires a deliberate repeated calendar offset|reviews recurring Chrono edits before restoring a series"
                      "|authors the first current Graph link|traces a current Graph path|standalone graph provides map|relationships are created and removed"
                      "|saves and recovers a private Graph view"
                      "|reviews and recovers a template insertion"
                      "|follows current Databank filing links"
                      "|reopens verified direct Capture filing"
                      "|recovers and restores an archived Capture"
                      "|manages and recovers stable Vault tags"
                      "|previews only eligible Synix Calendar events|reviews a private time block"
                      "|grants Synix selected sources|restores a named Page version|reviews and recovers individual Smart Memo outputs"
                      "|exports an open Page and Canvas")]
        else:
            first, second = asyncio.run(create_invitations())
            normal_session = asyncio.run(create_regular_session())
            databank_session = asyncio.run(create_regular_session())
            cache_owner, cache_viewer = [asyncio.run(create_regular_session(unlocked=True)) for _ in range(2)]
            cache_vault, cache_page = asyncio.run(create_shared_cache_fixture(cache_owner, cache_viewer))
            from backend.security.browser_session import csrf_token
            cache_csrf = csrf_token(cache_owner)
            fixtures = dict(SYNAPSE_E2E_GUEST_FIRST=first, SYNAPSE_E2E_GUEST_SECOND=second,
                            SYNAPSE_E2E_REGULAR_SESSION=normal_session, SYNAPSE_E2E_DATABANK_SESSION=databank_session,
                            SYNAPSE_E2E_CACHE_OWNER=cache_owner, SYNAPSE_E2E_CACHE_VIEWER=cache_viewer,
                            SYNAPSE_E2E_CACHE_CSRF=cache_csrf, SYNAPSE_E2E_CACHE_VAULT=cache_vault,
                            SYNAPSE_E2E_CACHE_PAGE=cache_page)
            credentials = (first, second, normal_session, databank_session, cache_owner, cache_viewer, cache_csrf)
            cases = ["e2e/web-guest.real.spec.ts", "e2e/databank.real.spec.ts", "e2e/vault-role-cache.real.spec.ts"]
            if os.environ.get("SYNAPSE_CONNECTED_BROWSER_JOURNEYS") == "1":
                journey_fixtures = {
                    key: asyncio.run(create_regular_session()) for key in (
                        "SYNAPSE_E2E_CHRONO_MARKER_SESSION", "SYNAPSE_E2E_CHRONO_ZONE_SESSION",
                        "SYNAPSE_E2E_FOCUS_EFFORT_SESSION", "SYNAPSE_E2E_TIME_BLOCK_SESSION",
                        "SYNAPSE_E2E_CANVAS_REFERENCE_SESSION", "SYNAPSE_E2E_SYNIX_RESEARCH_SESSION",
                        "SYNAPSE_E2E_CONNECTED_GRAPH_SESSION", "SYNAPSE_E2E_SYNIX_QUEST_SESSION",
                        "SYNAPSE_E2E_SYNIX_QUEST_RECOVERY_SESSION",
                        "SYNAPSE_E2E_CHRONO_RECURRENCE_SESSION", "SYNAPSE_E2E_GRAPH_AUTHORING_SESSION", "SYNAPSE_E2E_GRAPH_PATH_SESSION",
                        "SYNAPSE_E2E_GRAPH_VIEWS_SESSION",
                        "SYNAPSE_E2E_PAGE_TEMPLATE_SESSION",
                        "SYNAPSE_E2E_DATABANK_PROVENANCE_SESSION",
                        "SYNAPSE_E2E_CAPTURE_DIRECT_SESSION",
                        "SYNAPSE_E2E_CAPTURE_ARCHIVE_SESSION", "SYNAPSE_E2E_VAULT_TAG_SESSION",
                        "SYNAPSE_E2E_SYNIX_CALENDAR_SESSION",
                        "SYNAPSE_E2E_PAGE_RESTORE_SESSION",
                        "SYNAPSE_E2E_SMART_MEMO_SESSION", "SYNAPSE_E2E_CONTEXT_EXPORT_SESSION",
                    )
                }
                fixtures.update(journey_fixtures)
                credentials += tuple(journey_fixtures.values())
                cases.append("e2e/connectedWorkspace.real.spec.ts")

        from backend.main import app
        if os.environ.get("SYNAPSE_CONNECTED_BROWSER_JOURNEYS") == "1":
            from backend.tests.synix_browser_provider import install_synthetic_synix
            install_synthetic_synix(app, streaming=focus_case == "synix-stream-progress")
        if evaluator_mcp:
            from backend.ai.synix_mcp import read_calendar_over_mcp, read_selected_sources_over_mcp
            from backend.api.v1.synix_connected import connected_calendar_transport, connected_source_transport
            app.dependency_overrides[connected_source_transport] = lambda: read_selected_sources_over_mcp
            app.dependency_overrides[connected_calendar_transport] = lambda: read_calendar_over_mcp

        @app.get("/", include_in_schema=False)
        @app.get("/demo", include_in_schema=False)
        @app.get("/workspace/{route:path}", include_in_schema=False)
        async def demo_entry(route: str = ""):
            return FileResponse(build / "index.html", headers={"Cache-Control": "no-store"})

        app.mount("/assets", StaticFiles(directory=build / "assets"), name="guest-fixture-assets")
        server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=port, lifespan="off",
                                              access_log=False, log_level="critical"))
        thread = threading.Thread(target=server.run, kwargs={"sockets": [listener]}, daemon=True)
        thread.start()
        try:
            deadline = time.monotonic() + 10
            while not server.started and thread.is_alive() and time.monotonic() < deadline:
                time.sleep(0.05)
            if not server.started:
                raise RuntimeError("Owned guest server failed to start.")
            # Do not pass PostgreSQL credentials or the server key to Node.
            browser_env = {k: v for k, v in os.environ.items() if k.upper() in {
                "PATH", "SYSTEMROOT", "WINDIR", "COMSPEC", "PATHEXT", "TEMP", "TMP",
                "USERPROFILE", "LOCALAPPDATA", "APPDATA",
            }}
            browser_env.update(PLAYWRIGHT_BASE_URL=origin, **fixtures)
            def sanitize(output_text: str) -> str:
                for credential in credentials:
                    output_text = output_text.replace(credential, "[synthetic credential]")
                output_text = re.sub(r"\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b",
                                     "[synthetic session]", output_text)
                return re.sub(r"(?i)\b[0-9a-f]{64}\b", "[synthetic recovery material]", output_text)

            result = subprocess.run([
                "node", "node_modules/@playwright/test/cli.js", "test", *cases,
                "--project=chromium", "--workers=1", "--retries=0", "--trace=off", "--reporter=list",
                "--output", str(output / "browser"),
            ], cwd=ROOT / "desktop", env=browser_env, check=False, capture_output=True,
               encoding="utf-8", errors="replace")
            for attachment in (output / "browser").rglob("error-context.md"):
                attachment.write_text(sanitize(attachment.read_text(encoding="utf-8")), encoding="utf-8")
            print(sanitize(result.stdout + result.stderr))
            return result.returncode
        finally:
            server.should_exit = True
            thread.join(timeout=10)
            if thread.is_alive():
                raise RuntimeError("Owned guest server shutdown could not be verified.")


if __name__ == "__main__":
    raise SystemExit(main())
