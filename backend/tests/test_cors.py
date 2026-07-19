"""CORS regression coverage for the desktop Vite and Tauri webview origins."""

import httpx
import pytest

from backend.main import app


pytestmark = pytest.mark.anyio


@pytest.mark.parametrize(
    "origin",
    [
        "http://localhost:1420",
        "http://localhost:5173",
        "http://tauri.localhost",
        "https://tauri.localhost",
        "tauri://localhost",
    ],
)
async def test_desktop_origins_pass_preflight(origin: str):
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        response = await client.options(
            "/api/v1/synix/provider-status",
            headers={
                "Origin": origin,
                "Access-Control-Request-Method": "GET",
                "Access-Control-Request-Headers": "authorization",
            },
        )

    assert response.status_code == 200, response.text
    assert response.headers["access-control-allow-origin"] == origin


async def test_untrusted_origin_is_not_allowed():
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        response = await client.options(
            "/api/v1/synix/provider-status",
            headers={
                "Origin": "https://untrusted.example",
                "Access-Control-Request-Method": "GET",
                "Access-Control-Request-Headers": "authorization",
            },
        )

    assert response.status_code == 400
    assert "access-control-allow-origin" not in response.headers
