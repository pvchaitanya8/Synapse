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

from fastapi.routing import APIRoute

from backend.main import app
from backend.api.v1.analytics import ingest_events
from backend.api.v1.feedback import submit_feedback
from backend.api.v1.web_guest import GuestRoute, guest_session_scope, guest_workspace_scope, redeem
from backend.db.session import get_db
from backend.security.rls import set_rls_context

PUBLIC_PATH_PREFIXES = (
    "/api/v1/auth/",
    "/health",
    "/api/v1/telemetry/",
    "/api/v1/releases/",
)

# Exact terminal handlers only. This never exempts historical feedback GET or
# an unrelated future route under either prefix. ASGI receive-trap tests prove
# these handlers do not parse body/auth or write a database.
RETIRED_POSTS = {
    '/api/v1/analytics/events': ingest_events,
    '/api/v1/feedback/': submit_feedback,
}


# Guest authority is bound to a credential and uses its own transaction scope.
# Each content route must use the ready-workspace guard as well as session scope.
GUEST_SESSION_ROUTES = {
    ('GET', '/api/v1/demo/session'),
    ('POST', '/api/v1/demo/profile'),
    ('POST', '/api/v1/demo/privacy'),
    ('POST', '/api/v1/demo/lock'),
    ('POST', '/api/v1/demo/unlock'),
    ('POST', '/api/v1/demo/activity'),
    ('POST', '/api/v1/demo/retire'),
}
GUEST_WORKSPACE_ROUTES = {
    ('GET', '/api/v1/demo/captures'),
    ('GET', '/api/v1/demo/captures/{capture_id}'),
    ('POST', '/api/v1/demo/captures'),
}
GUEST_REDEEM = ('POST', '/api/v1/demo/redeem')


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
    """Every protected route must use its designated RLS authority."""
    violations = []
    observed_guest_routes = set()

    for route in app.routes:
        if not isinstance(route, APIRoute):
            continue
        if any(route.path.startswith(prefix) for prefix in PUBLIC_PATH_PREFIXES):
            continue
        if route.path in RETIRED_POSTS and route.methods == {'POST'}:
            assert route.endpoint is RETIRED_POSTS[route.path]
            assert not route.dependant.body_params
            assert not _collect_dep_calls(route.dependant)
            continue

        dep_calls = _collect_dep_calls(route.dependant)
        methods = ",".join(sorted(route.methods or []))
        identity = (methods, route.path)
        if identity in GUEST_SESSION_ROUTES | GUEST_WORKSPACE_ROUTES | {GUEST_REDEEM}:
            assert isinstance(route, GuestRoute)
            assert get_db in dep_calls
            assert set_rls_context not in dep_calls
            if identity == GUEST_REDEEM:
                # This endpoint binds the invitation before its query, inside
                # its rate limiter. PostgreSQL tests exercise that exact scope.
                assert route.endpoint is redeem
            else:
                assert guest_session_scope in dep_calls
                assert (guest_workspace_scope in dep_calls) == (identity in GUEST_WORKSPACE_ROUTES)
            observed_guest_routes.add(identity)
        elif set_rls_context not in dep_calls:
            violations.append(f"  [{methods}] {route.path}")

    assert observed_guest_routes == GUEST_SESSION_ROUTES | GUEST_WORKSPACE_ROUTES | {GUEST_REDEEM}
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
