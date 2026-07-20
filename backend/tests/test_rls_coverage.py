"""16B.3.1 — RLS coverage test.

Statically inspects every APIRoute registered in the FastAPI app and
asserts that all non-public routes have `set_rls_context` somewhere in
their dependency tree.  Failures are a build break.

Public routes (explicitly excluded):
- /api/v1/auth/*   — OAuth/JWT endpoints, auth is handled inside them
- /health          — Unauthenticated liveness probe

Run with: pytest backend/tests/test_rls_coverage.py
"""
import sys
from pathlib import Path

workspace_root = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(workspace_root))

from dotenv import load_dotenv
load_dotenv(workspace_root / ".env")

from fastapi.routing import APIRoute

from backend.main import app
from backend.security.rls import set_rls_context

PUBLIC_PATH_PREFIXES = (
    "/api/v1/auth/",
    "/health",
    "/api/v1/telemetry/",
    "/api/v1/releases/",
)


def _collect_dep_calls(dependant, seen=None):
    """Recursively collect all dependency callables in a route's dep tree.

    Does NOT include the endpoint function itself — only its Depends chain.
    """
    if seen is None:
        seen = set()
    calls = set()
    for dep in dependant.dependencies:
        dep_key = id(dep)
        if dep_key in seen:
            continue
        seen.add(dep_key)
        if dep.call is not None:
            calls.add(dep.call)
        calls.update(_collect_dep_calls(dep, seen))
    return calls


def test_all_protected_routes_have_rls_context():
    """Every non-public route must pull in set_rls_context."""
    violations = []

    for route in app.routes:
        if not isinstance(route, APIRoute):
            continue
        if any(route.path.startswith(prefix) for prefix in PUBLIC_PATH_PREFIXES):
            continue

        dep_calls = _collect_dep_calls(route.dependant)
        if set_rls_context not in dep_calls:
            methods = ",".join(sorted(route.methods or []))
            violations.append(f"  [{methods}] {route.path}")

    assert not violations, (
        f"{len(violations)} route(s) missing set_rls_context dependency:\n"
        + "\n".join(violations)
    )


def test_public_auth_routes_do_not_have_rls_context():
    """Auth routes must NOT have set_rls_context — they handle auth themselves."""
    for route in app.routes:
        if not isinstance(route, APIRoute):
            continue
        if not route.path.startswith("/api/v1/auth/"):
            continue

        dep_calls = _collect_dep_calls(route.dependant)
        methods = ",".join(sorted(route.methods or []))
        assert set_rls_context not in dep_calls, (
            f"Auth route [{methods}] {route.path} unexpectedly has set_rls_context"
        )


def test_known_protected_routes_are_registered():
    """Spot-check that well-known protected routes are registered in the app.

    Guards against accidentally dropping a router from main.py.
    """
    must_exist = [
        "/api/v1/vaults/",
        "/api/v1/vaults/{vault_id}/pages",
        "/api/v1/sync/push",
        "/api/v1/habits",
        "/api/v1/vaults/{vault_id}/quests",
        "/api/v1/vaults/{vault_id}/calendar-events",
        "/api/v1/captures",
        "/api/v1/vaults/{vault_id}/canvases",
        "/api/v1/vaults/{vault_id}/graph-edges",
        "/api/v1/vaults/{vault_id}/tags",
        "/api/v1/conversations",
        "/api/v1/onboarding/status",
        "/api/v1/users/me",
        "/api/v1/feedback/",
    ]
    registered_paths = {route.path for route in app.routes if isinstance(route, APIRoute)}
    missing = [p for p in must_exist if p not in registered_paths]
    assert not missing, (
        f"Expected routes not registered:\n" + "\n".join(f"  - {p}" for p in missing)
    )
