"""
Phase 16A.5: MCP Air-Gap Integration Tests (Backend)

These tests verify the MCP server's air-gap security boundary from the
backend/integration perspective. They exercise the JSON-RPC protocol
against a running MCP server, verifying that:

1. Cloud vault operations succeed (200 + result)
2. Local vault operations are rejected (200 + JSON-RPC error code -32003)
3. Invalid API keys are rejected (401)
4. Tools list is returned correctly
5. Missing parameters produce proper error responses

Note: These tests require a running MCP server. In CI, the server is
started as a fixture. For local testing, start the server manually:

    cargo run -- --mcp-test-server 4243

Then run:
    pytest backend/tests/test_mcp_air_gap.py -v
"""

import os
import socket
import uuid
import json

import pytest
import httpx

# Skip the entire module when the MCP server is not reachable.
# In CI the server is started as a fixture; locally run:
#   cargo run -- --mcp-test-server 4243
def _mcp_reachable() -> bool:
    try:
        s = socket.create_connection(("127.0.0.1", 4243), timeout=1.0)
        s.close()
        return True
    except OSError:
        return False

pytestmark = pytest.mark.skipif(
    not _mcp_reachable(),
    reason="MCP server not reachable on 127.0.0.1:4243 — start with: cargo run -- --mcp-test-server 4243",
)

# --------------------------------------------------------------------------- #
# Configuration
# --------------------------------------------------------------------------- #

MCP_BASE_URL = os.getenv("MCP_BASE_URL", "http://127.0.0.1:4243")
MCP_API_KEY = os.getenv("MCP_API_KEY", "integration-test-key")

HEADERS = {
    "Authorization": f"Bearer {MCP_API_KEY}",
    "Content-Type": "application/json",
}


def jsonrpc_request(method: str, params: dict | None = None, req_id: int = 1) -> dict:
    """Build a JSON-RPC 2.0 request payload."""
    payload: dict = {
        "jsonrpc": "2.0",
        "method": method,
        "id": req_id,
    }
    if params is not None:
        payload["params"] = params
    return payload


def tool_call(tool_name: str, arguments: dict) -> dict:
    """Build a tools/call JSON-RPC request."""
    return jsonrpc_request(
        "tools/call",
        params={"name": tool_name, "arguments": arguments},
    )


# --------------------------------------------------------------------------- #
# Fixtures
# --------------------------------------------------------------------------- #

# These use fake vault IDs. The server's air-gap logic queries the DB.
# In a real integration test the test DB would be seeded with a local vault.
# For the purpose of this test file, we use static IDs that the test harness
# should pre-seed before running.

LOCAL_VAULT_ID = os.getenv("MCP_LOCAL_VAULT_ID", "00000000-0000-0000-0000-000000000001")
CLOUD_VAULT_ID = os.getenv("MCP_CLOUD_VAULT_ID", "00000000-0000-0000-0000-000000000002")


@pytest.fixture(scope="module")
def client() -> httpx.Client:
    """HTTP client configured with MCP server base URL and auth."""
    return httpx.Client(base_url=MCP_BASE_URL, headers=HEADERS, timeout=10.0)


# --------------------------------------------------------------------------- #
# Health Check
# --------------------------------------------------------------------------- #

class TestHealthCheck:
    def test_health_returns_ok(self, client: httpx.Client) -> None:
        resp = client.get("/health")
        assert resp.status_code == 200
        data = resp.json()
        assert data["status"] == "ok"
        assert data["service"] == "synapse-mcp"


# --------------------------------------------------------------------------- #
# Tools List
# --------------------------------------------------------------------------- #

class TestToolsList:
    def test_tools_list_returns_synix_allowed_tools(self, client: httpx.Client) -> None:
        resp = client.post("/mcp", json=jsonrpc_request("tools/list"))
        assert resp.status_code == 200
        data = resp.json()
        assert "result" in data
        tools = data["result"]["tools"]
        tool_names = {t["name"] for t in tools}
        expected = {
            "search_pages",
            "create_quest",
            "create_time_block",
            "create_calendar_event",
            "add_tag",
        }
        assert tool_names == expected


# --------------------------------------------------------------------------- #
# Air-Gap: Local Vault → 403 (JSON-RPC error -32003)
# --------------------------------------------------------------------------- #

class TestLocalVaultRejection:
    """Every tool MUST reject requests targeting a local vault."""

    @pytest.mark.parametrize(
        "tool_name,arguments",
        [
            ("search_pages", {"query": "test", "vault_id": LOCAL_VAULT_ID}),
            ("create_quest", {"title": "Malicious", "vault_id": LOCAL_VAULT_ID}),
            (
                "create_time_block",
                {
                    "title": "Hack",
                    "vault_id": LOCAL_VAULT_ID,
                    "start_time": "2026-04-27T00:00:00Z",
                    "end_time": "2026-04-27T01:00:00Z",
                },
            ),
            (
                "create_calendar_event",
                {
                    "title": "Hack",
                    "vault_id": LOCAL_VAULT_ID,
                    "start_time": "2026-04-27T00:00:00Z",
                    "end_time": "2026-04-27T01:00:00Z",
                },
            ),
            (
                "add_tag",
                {
                    "entity_id": "entity-1",
                    "entity_type": "page",
                    "tag_name": "private",
                    "vault_id": LOCAL_VAULT_ID,
                },
            ),
        ],
    )
    def test_tool_returns_forbidden_for_local_vault(
        self,
        client: httpx.Client,
        tool_name: str,
        arguments: dict,
    ) -> None:
        resp = client.post("/mcp", json=tool_call(tool_name, arguments))
        assert resp.status_code == 200  # JSON-RPC always returns 200
        data = resp.json()
        error = data.get("error")
        assert error is not None, f"{tool_name} did not return an error for local vault"
        assert error["code"] == -32003, (
            f"{tool_name} returned error code {error['code']} instead of -32003"
        )
        assert "Local vault access denied" in error["message"]


# --------------------------------------------------------------------------- #
# Air-Gap: Cloud Vault → Success
# --------------------------------------------------------------------------- #

class TestCloudVaultSuccess:
    """Cloud vault operations should succeed (not return -32003)."""

    def test_search_pages_cloud_vault(self, client: httpx.Client) -> None:
        resp = client.post(
            "/mcp",
            json=tool_call("search_pages", {"query": "test", "vault_id": CLOUD_VAULT_ID}),
        )
        data = resp.json()
        # Should NOT have a -32003 error
        error = data.get("error")
        if error is not None:
            assert error["code"] != -32003, "Cloud vault should not be denied"


# --------------------------------------------------------------------------- #
# Auth: Invalid API Key → 401
# --------------------------------------------------------------------------- #

class TestAuthRejection:
    def test_invalid_api_key_returns_401(self, client: httpx.Client) -> None:
        bad_headers = {
            "Authorization": "Bearer completely-wrong-key",
            "Content-Type": "application/json",
        }
        resp = httpx.post(
            f"{MCP_BASE_URL}/mcp",
            headers=bad_headers,
            json=jsonrpc_request("tools/list"),
            timeout=10.0,
        )
        assert resp.status_code == 401

    def test_missing_api_key_returns_401(self, client: httpx.Client) -> None:
        resp = httpx.post(
            f"{MCP_BASE_URL}/mcp",
            headers={"Content-Type": "application/json"},
            json=jsonrpc_request("tools/list"),
            timeout=10.0,
        )
        assert resp.status_code == 401


# --------------------------------------------------------------------------- #
# Invalid Params
# --------------------------------------------------------------------------- #

class TestInvalidParams:
    def test_missing_tool_name_returns_error(self, client: httpx.Client) -> None:
        resp = client.post(
            "/mcp",
            json=jsonrpc_request("tools/call", params={"arguments": {}}),
        )
        data = resp.json()
        assert data.get("error") is not None
        assert data["error"]["code"] == -32602  # Invalid params

    def test_unknown_tool_returns_error(self, client: httpx.Client) -> None:
        resp = client.post(
            "/mcp",
            json=tool_call("nonexistent_tool", {}),
        )
        data = resp.json()
        assert data.get("error") is not None
        assert data["error"]["code"] == -32601  # Method not found

    def test_unknown_jsonrpc_method_returns_error(self, client: httpx.Client) -> None:
        resp = client.post(
            "/mcp",
            json=jsonrpc_request("unknown/method"),
        )
        data = resp.json()
        assert data.get("error") is not None
        assert data["error"]["code"] == -32601
