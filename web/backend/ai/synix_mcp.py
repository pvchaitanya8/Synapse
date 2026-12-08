"""Private MCP transport for already-admitted Synix context."""

import asyncio
import json
import logging
from collections.abc import Callable
from contextlib import asynccontextmanager
from contextvars import ContextVar
from typing import Annotated
from uuid import UUID

import httpx2
from mcp import Client, MCPError
from mcp.client.streamable_http import streamable_http_client
from mcp.server import Server
from mcp.types import (
    CallToolResult, Implementation, ListResourcesResult, ListToolsResult, ReadResourceResult,
    Resource, TextContent, TextResourceContents, Tool, ToolAnnotations,
)
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from backend.ai.synix_provider import MAX_INPUT_BYTES
from backend.ai.synix_source_contract import (
    MAX_SOURCES, ScheduleEvidence, ScheduleRead, SourceEvidence, SourceRead, SourceTransportUnavailable,
)

PROTOCOL_VERSION = "2026-07-28"
TOOL_NAME = "read_selected_sources"
CALENDAR_TOOL_NAME = "read_eligible_calendar"
# The pinned transport emits compact ASCII JSON. One byte can become six
# when escaped, so the bound preserves the existing UTF-8 provider allowance.
# The SDK adds the fixed protocol framing outside this structured payload.
MAX_CALENDAR_TOOL_PAYLOAD_BYTES = MAX_INPUT_BYTES * 6
SELECTED_SOURCES_URI = "synapse://context/selected-sources"
_ORIGIN = "http://127.0.0.1:8765"
_SOURCES_UNAVAILABLE = "The requested sources are unavailable."
_CALENDAR_UNAVAILABLE = "The selected Calendar context is unavailable."
_private_exchange = ContextVar("synix_private_mcp_exchange", default=False)


def _allow_sdk_log(_record: logging.LogRecord) -> bool:
    return not _private_exchange.get()


# The pinned SDK can log frames and validation exceptions. The private exchange
# uses these loggers, and spawned asyncio tasks inherit its context. Keep log
# settings and records from unrelated requests available.
for _sdk_logger_name in (
    "client",  # SDK client/session.py
    "httpx2",
    "mcp.client.client",
    "mcp.client.streamable_http",
    "mcp.server._streamable_http_modern",
    "mcp.server.connection",
    "mcp.server.lowlevel.server",
    "mcp.server.runner",
    "mcp.server.session",
    "mcp.server.streamable_http",
    "mcp.server.streamable_http_manager",
    "mcp.shared.dispatcher",
    "mcp.shared.jsonrpc_dispatcher",
):
    logging.getLogger(_sdk_logger_name).addFilter(_allow_sdk_log)


class SelectedSources(BaseModel):
    model_config = ConfigDict(extra="forbid")
    sources: Annotated[list[SourceEvidence], Field(min_length=1, max_length=MAX_SOURCES)]


class SourceSelection(BaseModel):
    model_config = ConfigDict(extra="forbid")
    source_ids: Annotated[list[UUID], Field(min_length=1, max_length=MAX_SOURCES)]


def _selected_source_server(allowed: tuple[UUID, ...], read_current: SourceRead, is_current: Callable[[], bool]):
    async def read_live_selection() -> SelectedSources:
        if not is_current():
            raise SourceTransportUnavailable(_SOURCES_UNAVAILABLE)
        rows = await read_current(allowed)
        if not is_current() or tuple(row.id for row in rows) != allowed:
            raise SourceTransportUnavailable(_SOURCES_UNAVAILABLE)
        return SelectedSources(sources=rows)

    async def list_tools(_context, _params):
        return ListToolsResult(tools=[Tool(
            name=TOOL_NAME, description="Read the currently authorized Cloud sources selected for this operation.",
            input_schema=SourceSelection.model_json_schema(), output_schema=SelectedSources.model_json_schema(),
            annotations=ToolAnnotations(read_only_hint=True, open_world_hint=False),
        )])

    async def call_tool(_context, params):
        denied = CallToolResult(is_error=True, content=[TextContent(type="text", text=_SOURCES_UNAVAILABLE)])
        try:
            if params.name != TOOL_NAME or not is_current():
                return denied
            request = SourceSelection.model_validate(params.arguments)
            if tuple(request.source_ids) != allowed:
                return denied
            result = await read_live_selection()
            return CallToolResult(content=[], structured_content=result.model_dump(mode="json"))
        except Exception:
            # Do not cross the protocol boundary with database, input or token details.
            return denied

    async def list_resources(_context, _params):
        resources = [Resource(name="selected-sources", title="Selected Cloud sources", uri=SELECTED_SOURCES_URI,
                              mime_type="application/json")] if is_current() else []
        return ListResourcesResult(resources=resources, ttl_ms=0, cache_scope="private")

    async def read_resource(_context, params):
        if params.uri != SELECTED_SOURCES_URI:
            raise MCPError(-32602, _SOURCES_UNAVAILABLE)
        try:
            result = await read_live_selection()
        except Exception:
            raise MCPError(-32602, _SOURCES_UNAVAILABLE) from None
        contents = TextResourceContents(uri=SELECTED_SOURCES_URI, mime_type="application/json",
                                        text=result.model_dump_json())
        return ReadResourceResult(contents=[contents], ttl_ms=0, cache_scope="private")

    return Server("Synapse private sources", on_list_tools=list_tools, on_call_tool=call_tool,
                  on_list_resources=list_resources, on_read_resource=read_resource)


class CalendarSelection(BaseModel):
    model_config = ConfigDict(extra="forbid")
    snapshot_revision: Annotated[str, Field(strict=True, pattern=r"^[a-f0-9]{64}$")]


def _calendar_server(revision: str, read_current: ScheduleRead, is_current: Callable[[], bool]):
    async def list_tools(_context, _params):
        return ListToolsResult(tools=[Tool(
            name=CALENDAR_TOOL_NAME,
            description="Read eligible Calendar occurrences for the exact reviewed preview.",
            input_schema=CalendarSelection.model_json_schema(), output_schema=ScheduleEvidence.model_json_schema(),
            annotations=ToolAnnotations(read_only_hint=True, open_world_hint=False),
        )])

    async def call_tool(_context, params):
        denied = CallToolResult(is_error=True, content=[TextContent(type="text", text=_CALENDAR_UNAVAILABLE)])
        try:
            if params.name != CALENDAR_TOOL_NAME or not is_current():
                return denied
            selection = CalendarSelection.model_validate(params.arguments)
            if selection.snapshot_revision != revision:
                return denied
            evidence = await read_current(revision)
            if evidence is None or not is_current():
                return denied
            output = evidence.model_dump(mode="json")
            encoded = json.dumps(output, ensure_ascii=True, separators=(",", ":"))
            if len(encoded) > MAX_CALENDAR_TOOL_PAYLOAD_BYTES:
                return denied
            return CallToolResult(content=[], structured_content=output)
        except Exception:
            return denied

    return Server("Synapse private Calendar preview", on_list_tools=list_tools, on_call_tool=call_tool)


@asynccontextmanager
async def _open_private_client(server):
    scope = _private_exchange.set(True)
    try:
        app = server.streamable_http_app(stateless_http=True, json_response=True, max_request_body_size=4096)
        async with app.router.lifespan_context(app), httpx2.AsyncClient(
            transport=httpx2.ASGITransport(app=app, raise_app_exceptions=False), trust_env=False, timeout=3,
        ) as http, Client(
            streamable_http_client(_ORIGIN + "/mcp", http_client=http, terminate_on_close=False),
            client_info=Implementation(name="synapse-internal-context", version="1.0"),
            read_timeout_seconds=3, cache=None,
        ) as client:
            yield client
    finally:
        _private_exchange.reset(scope)


async def read_selected_sources_over_mcp(
    selected: list[UUID], read_current: SourceRead, is_current: Callable[[], bool],
) -> tuple[list[SourceEvidence], int]:
    # The SDK frames MCP requests over Streamable HTTP on a request-local ASGI app.
    # The ASGI transport binds no port and cannot contact another process.
    # Client metadata is for protocol interoperability. The closure carries authority.
    allowed = tuple(selected)
    if not 1 <= len(allowed) <= MAX_SOURCES or len(set(allowed)) != len(allowed) or not is_current():
        raise SourceTransportUnavailable("The requested sources are unavailable.")
    started = asyncio.get_running_loop().time()
    server = _selected_source_server(allowed, read_current, is_current)
    try:
        async with asyncio.timeout(4), _open_private_client(server) as client:
            if client.protocol_version != PROTOCOL_VERSION:
                raise SourceTransportUnavailable("The private MCP protocol could not be verified.")
            listing = await client.list_tools()
            if [tool.name for tool in listing.tools] != [TOOL_NAME]:
                raise SourceTransportUnavailable("The private MCP tool could not be verified.")
            answer = await client.call_tool(TOOL_NAME, {"source_ids": [str(value) for value in allowed]})
            if answer.is_error:
                raise SourceTransportUnavailable("The requested sources are unavailable.")
            rows = SelectedSources.model_validate(answer.structured_content).sources
            if not is_current() or tuple(row.id for row in rows) != allowed:
                raise SourceTransportUnavailable("The requested sources are unavailable.")
    except* (TimeoutError, MCPError, ValidationError, httpx2.HTTPError, RuntimeError, SourceTransportUnavailable):
        # The SDK's task groups wrap errors raised during exchange or teardown.
        # Handle those failures while letting cancellation reach the caller.
        raise SourceTransportUnavailable("The private MCP call could not be completed.") from None
    return rows, round((asyncio.get_running_loop().time() - started) * 1000)


async def read_calendar_over_mcp(
    revision: str, read_current: ScheduleRead, is_current: Callable[[], bool],
) -> tuple[ScheduleEvidence, int]:
    if not is_current():
        raise SourceTransportUnavailable(_CALENDAR_UNAVAILABLE)
    selected = CalendarSelection(snapshot_revision=revision)
    started = asyncio.get_running_loop().time()
    server = _calendar_server(revision, read_current, is_current)
    try:
        async with asyncio.timeout(4), _open_private_client(server) as client:
            if client.protocol_version != PROTOCOL_VERSION:
                raise SourceTransportUnavailable("The private MCP protocol could not be verified.")
            listing = await client.list_tools()
            if [tool.name for tool in listing.tools] != [CALENDAR_TOOL_NAME]:
                raise SourceTransportUnavailable("The private MCP Calendar tool could not be verified.")
            answer = await client.call_tool(CALENDAR_TOOL_NAME, selected.model_dump(mode="json"))
            if answer.is_error or not is_current():
                raise SourceTransportUnavailable(_CALENDAR_UNAVAILABLE)
            evidence = ScheduleEvidence.model_validate(answer.structured_content)
    except* (TimeoutError, MCPError, ValidationError, httpx2.HTTPError, RuntimeError, SourceTransportUnavailable):
        raise SourceTransportUnavailable("The private MCP Calendar call could not be completed.") from None
    if not is_current():
        raise SourceTransportUnavailable(_CALENDAR_UNAVAILABLE)
    return evidence, round((asyncio.get_running_loop().time() - started) * 1000)
