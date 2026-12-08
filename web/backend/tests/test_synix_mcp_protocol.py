import asyncio
from importlib.util import find_spec
import json
import logging
import unittest
from unittest.mock import patch
from uuid import uuid4

if find_spec("mcp") is None:
    raise unittest.SkipTest("Install the optional Synix MCP requirements to qualify its protocol.")

import httpx2
from mcp import MCPError
from mcp.types import TextResourceContents

from backend.ai.synix_mcp import (
    CALENDAR_TOOL_NAME, MAX_CALENDAR_TOOL_PAYLOAD_BYTES, PROTOCOL_VERSION, SELECTED_SOURCES_URI, TOOL_NAME, SelectedSources,
    _calendar_server, _open_private_client, _selected_source_server, read_calendar_over_mcp, read_selected_sources_over_mcp,
)
from backend.ai.synix_provider import MAX_INPUT_BYTES
from backend.ai.synix_source_contract import ScheduleEvidence, ScheduleOccurrence, SourceEvidence, SourceTransportUnavailable


class SynixMcpProtocolTest(unittest.IsolatedAsyncioTestCase):
    async def test_discovery_and_read_use_the_official_client_and_server(self):
        evidence = SourceEvidence(kind="collection_record", id=uuid4(), title="Reference log",
                                  page_revision="synthetic-revision", excerpt="Only the selected text.")
        reads = []
        exchanges = []

        async def read(ids):
            reads.append(ids)
            return [evidence]

        class ObserveFrames(httpx2.ASGITransport):
            async def handle_async_request(self, request):
                message = json.loads(request.content)
                exchanges.append((request.method, request.url.path, message["jsonrpc"], message["method"]))
                return await super().handle_async_request(request)

        with patch("backend.ai.synix_mcp.httpx2.ASGITransport", ObserveFrames):
            result, elapsed = await read_selected_sources_over_mcp([evidence.id], read, lambda: True)
        self.assertEqual(exchanges, [("POST", "/mcp", "2.0", method) for method in
                                     ("server/discover", "tools/list", "tools/call")])
        self.assertEqual(result, [evidence])
        self.assertEqual(reads, [(evidence.id,)])
        self.assertGreaterEqual(elapsed, 0)

    async def test_selected_source_resource_uses_framed_reads_and_current_authority(self):
        evidence = SourceEvidence(kind="page", id=uuid4(), title="Synthetic optical reference",
                                  page_revision="synthetic-revision", excerpt="Only the selected notes.")
        current, revoke_during_read = True, False
        frames, reads = [], []

        async def read(ids):
            nonlocal current
            reads.append(ids)
            if revoke_during_read:
                current = False
            return [evidence]

        class ObserveResources(httpx2.ASGITransport):
            async def handle_async_request(self, request):
                message = json.loads(request.content)
                frames.append((message["jsonrpc"], message["method"]))
                return await super().handle_async_request(request)

        server = _selected_source_server((evidence.id,), read, lambda: current)
        with patch("backend.ai.synix_mcp.httpx2.ASGITransport", ObserveResources):
            async with _open_private_client(server) as client:
                listing = await client.list_resources()
                self.assertEqual([entry.uri for entry in listing.resources], [SELECTED_SOURCES_URI])
                self.assertEqual((listing.cache_scope, listing.ttl_ms), ("private", 0))
                self.assertNotIn(evidence.title, str(listing))
                self.assertEqual(reads, [])

                with self.assertRaisesRegex(MCPError, "The requested sources are unavailable"):
                    await client.read_resource("synapse://context/unavailable")
                self.assertEqual(reads, [])

                result = await client.read_resource(SELECTED_SOURCES_URI)
                self.assertEqual((result.cache_scope, result.ttl_ms), ("private", 0))
                self.assertEqual(len(result.contents), 1)
                payload = result.contents[0]
                self.assertIsInstance(payload, TextResourceContents)
                self.assertEqual((payload.uri, payload.mime_type), (SELECTED_SOURCES_URI, "application/json"))
                self.assertEqual(SelectedSources.model_validate_json(payload.text).sources, [evidence])

                revoke_during_read = True
                with self.assertRaises(MCPError) as denied:
                    await client.read_resource(SELECTED_SOURCES_URI)
                self.assertEqual(denied.exception.code, -32602)
                self.assertNotIn(evidence.title, str(denied.exception))
                self.assertEqual((await client.list_resources()).resources, [])
                with self.assertRaises(MCPError):
                    await client.read_resource(SELECTED_SOURCES_URI)

        self.assertEqual(reads, [(evidence.id,), (evidence.id,)])
        self.assertEqual(frames, [("2.0", method) for method in (
            "server/discover", "resources/list", "resources/read", "resources/read",
            "resources/read", "resources/list", "resources/read",
        )])

    async def test_calendar_tool_frames_the_exact_reviewed_revision_and_minimizes_output(self):
        revision = "a" * 64
        occurrence = ScheduleOccurrence(
            title="Calibration check", start_time="2030-05-04T12:00:00Z", end_time="2030-05-04T13:00:00Z", is_all_day=False,
        )
        evidence = ScheduleEvidence(occurrences=[occurrence])
        reads = []
        exchanges = []

        async def read(selected_revision):
            reads.append(selected_revision)
            return evidence

        class ObserveCalendarFrames(httpx2.ASGITransport):
            async def handle_async_request(self, request):
                message = json.loads(request.content)
                exchanges.append((request.method, request.url.path, message["method"]))
                return await super().handle_async_request(request)

        with patch("backend.ai.synix_mcp.httpx2.ASGITransport", ObserveCalendarFrames):
            actual, elapsed = await read_calendar_over_mcp(revision, read, lambda: True)
        self.assertEqual(actual, evidence)
        self.assertGreaterEqual(elapsed, 0)
        self.assertEqual(reads, [revision])
        self.assertIn(("POST", "/mcp", "tools/list"), exchanges)
        self.assertIn(("POST", "/mcp", "tools/call"), exchanges)
        self.assertEqual(set(actual.occurrences[0].model_dump()), {"title", "start_time", "end_time", "is_all_day"})

    async def test_calendar_tool_rejects_wrong_scope_and_late_results_but_allows_empty_previews(self):
        revision = "a" * 64
        current = True
        reads = []

        async def read(selected_revision):
            reads.append(selected_revision)
            return ScheduleEvidence(occurrences=[])

        async with _open_private_client(_calendar_server(revision, read, lambda: current)) as client:
            self.assertEqual(client.protocol_version, PROTOCOL_VERSION)
            tool, = (await client.list_tools()).tools
            self.assertEqual(tool.name, CALENDAR_TOOL_NAME)
            self.assertTrue(tool.annotations.read_only_hint)
            wrong = await client.call_tool(CALENDAR_TOOL_NAME, {"snapshot_revision": "b" * 64})
            extra = await client.call_tool(CALENDAR_TOOL_NAME, {"snapshot_revision": revision, "vault_id": str(uuid4())})
            self.assertTrue(wrong.is_error)
            self.assertTrue(extra.is_error)
            self.assertEqual(reads, [])
            empty = await client.call_tool(CALENDAR_TOOL_NAME, {"snapshot_revision": revision})
            self.assertFalse(empty.is_error)
            self.assertEqual(empty.structured_content, {"occurrences": []})
            current = False
            retired = await client.call_tool(CALENDAR_TOOL_NAME, {"snapshot_revision": revision})
            self.assertTrue(retired.is_error)
            self.assertEqual(reads, [revision])

        current = True

        async def retire_during_read(selected_revision):
            nonlocal current
            self.assertEqual(selected_revision, revision)
            current = False
            return ScheduleEvidence(occurrences=[])

        with self.assertRaises(SourceTransportUnavailable):
            await read_calendar_over_mcp(revision, retire_during_read, lambda: current)

    async def test_calendar_tool_bounds_bytes_and_keeps_result_and_failure_logs_private(self):
        revision = "a" * 64
        private_title = "Synthetic Calendar context"
        occurrence = ScheduleOccurrence(
            title=private_title, start_time="2030-05-04T12:00:00Z", end_time="2030-05-04T13:00:00Z", is_all_day=False,
        )

        async def read(_revision):
            return ScheduleEvidence(occurrences=[occurrence])

        oversized = occurrence.model_copy(update={"title": chr(233) * (MAX_CALENDAR_TOOL_PAYLOAD_BYTES // 6)})
        oversized_projection = ScheduleEvidence(occurrences=[oversized])
        self.assertLess(len(oversized_projection.model_dump_json().encode("utf-8")), MAX_CALENDAR_TOOL_PAYLOAD_BYTES)
        self.assertGreater(len(oversized_projection.model_dump_json(ensure_ascii=True)), MAX_CALENDAR_TOOL_PAYLOAD_BYTES)

        async def too_large(_revision):
            return oversized_projection

        # DEL occupies one byte in the provider JSON and six in MCP's ASCII JSON.
        valid_title = chr(127) * (MAX_INPUT_BYTES // 2)
        valid_projection = ScheduleEvidence(occurrences=[occurrence.model_copy(update={"title": valid_title})])
        self.assertLess(len(valid_projection.model_dump_json().encode("utf-8")), MAX_INPUT_BYTES)
        encoded_valid = json.dumps(valid_projection.model_dump(mode="json"), ensure_ascii=True, separators=(",", ":"))
        self.assertGreater(len(encoded_valid), MAX_INPUT_BYTES * 3)

        async def unicode_within_input_budget(_revision):
            return valid_projection

        class FailedCalendarCall(httpx2.ASGITransport):
            async def handle_async_request(self, request):
                if json.loads(request.content)["method"] == "tools/call":
                    raise httpx2.ReadError(private_title, request=request)
                return await super().handle_async_request(request)

        logger = logging.getLogger("mcp.client.streamable_http")
        with self.assertLogs(level="DEBUG") as captured:
            evidence, _ = await read_calendar_over_mcp(revision, read, lambda: True)
            self.assertEqual(evidence.occurrences, [occurrence])
            unicode_evidence, _ = await read_calendar_over_mcp(revision, unicode_within_input_budget, lambda: True)
            self.assertEqual(unicode_evidence, valid_projection)
            with self.assertRaises(SourceTransportUnavailable):
                await read_calendar_over_mcp(revision, too_large, lambda: True)
            with patch("backend.ai.synix_mcp.httpx2.ASGITransport", FailedCalendarCall):
                with self.assertRaises(SourceTransportUnavailable):
                    await read_calendar_over_mcp(revision, read, lambda: True)
            logger.debug("SDK diagnostic after Calendar MCP")
        self.assertIn("DEBUG:mcp.client.streamable_http:SDK diagnostic after Calendar MCP", captured.output)
        self.assertFalse(any(private_title in line or revision in line for line in captured.output))

    async def test_private_frames_are_quiet_with_sdk_debug_enabled(self):
        evidence = SourceEvidence(kind="page", id=uuid4(), title="Synthetic private title",
                                  page_revision="synthetic-revision", excerpt="Synthetic private excerpt")
        reading, release = asyncio.Event(), asyncio.Event()
        sdk_logger = logging.getLogger("mcp.client.streamable_http")

        async def read(_ids):
            reading.set()
            await release.wait()
            return [evidence]

        with self.assertLogs(level="DEBUG") as captured:
            query = asyncio.create_task(read_selected_sources_over_mcp([evidence.id], read, lambda: True))
            try:
                await asyncio.wait_for(reading.wait(), timeout=2)
                sdk_logger.debug("Separate SDK task diagnostic")
            finally:
                release.set()
                result, _ = await query
        self.assertEqual(result, [evidence])
        messages = [record.getMessage() for record in captured.records]
        self.assertIn("Separate SDK task diagnostic", messages)
        for field in (str(evidence.id), evidence.title, evidence.excerpt):
            self.assertFalse(any(field in message for message in messages),
                             "A protected field reached the SDK logger")

    async def test_foreign_sources_invalid_arguments_and_revoked_authority_are_denied(self):
        selected = uuid4()
        active = True
        reads = []

        async def read(ids):
            nonlocal active
            reads.append(ids)
            active = False
            return [SourceEvidence(kind="page", id=selected, title="Protected title",
                                   page_revision="synthetic-revision", excerpt="Protected text")]

        server = _selected_source_server((selected,), read, lambda: active)
        async with _open_private_client(server) as client:
            self.assertEqual(client.protocol_version, PROTOCOL_VERSION)
            self.assertEqual([tool.name for tool in (await client.list_tools()).tools], [TOOL_NAME])
            for arguments in ({"source_ids": [str(uuid4())]}, {"source_ids": ["invalid"]},
                              {"source_ids": [str(selected)], "unexpected": True}):
                result = await client.call_tool(TOOL_NAME, arguments)
                self.assertTrue(result.is_error)
                self.assertIsNone(result.structured_content)
            self.assertEqual(reads, [])
            result = await client.call_tool(TOOL_NAME, {"source_ids": [str(selected)]})
            self.assertTrue(result.is_error)
            self.assertNotIn("Protected", str(result))
            self.assertTrue((await client.call_tool(TOOL_NAME, {"source_ids": [str(selected)]})).is_error)
            self.assertEqual(reads, [(selected,)])

    async def test_cancellation_retires_the_protocol_reader(self):
        selected = uuid4()
        started, stopped = asyncio.Event(), asyncio.Event()

        async def read(_ids):
            started.set()
            try:
                await asyncio.Event().wait()
            finally:
                stopped.set()

        task = asyncio.create_task(read_selected_sources_over_mcp([selected], read, lambda: True))
        try:
            await asyncio.wait_for(started.wait(), timeout=2)
        finally:
            task.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await task
        self.assertTrue(stopped.is_set())

    async def test_no_scope_is_denied_before_the_sdk_reads(self):
        async def read(_ids):
            self.fail("A retired request must not access the source reader.")

        with self.assertRaises(SourceTransportUnavailable):
            await read_selected_sources_over_mcp([uuid4()], read, lambda: False)

    async def test_transport_failure_keeps_exception_detail_private_and_restores_logging(self):
        private_detail = "Synthetic private transport detail"
        sdk_logger = logging.getLogger("mcp.client.streamable_http")
        call_reached = False

        class BrokenCallTransport(httpx2.ASGITransport):
            async def handle_async_request(self, request):
                nonlocal call_reached
                if json.loads(request.content)["method"] == "tools/call":
                    call_reached = True
                    raise httpx2.ReadError(private_detail, request=request)
                return await super().handle_async_request(request)

        async def read(_ids):
            self.fail("The transport never delivered the read request.")

        with self.assertLogs(level="DEBUG") as captured:
            with patch("backend.ai.synix_mcp.httpx2.ASGITransport", BrokenCallTransport):
                with self.assertRaisesRegex(SourceTransportUnavailable, "^The private MCP call could not be completed\\.$"):
                    await read_selected_sources_over_mcp([uuid4()], read, lambda: True)
            sdk_logger.debug("SDK diagnostic after private failure")
        self.assertTrue(call_reached)
        self.assertIn("DEBUG:mcp.client.streamable_http:SDK diagnostic after private failure", captured.output)
        self.assertFalse(any(private_detail in line for line in captured.output),
                         "A transport detail reached a formatted log record")

    async def test_the_public_adapter_rejects_an_empty_or_failed_authorized_read(self):
        async def empty(_ids):
            return []

        async def fails(_ids):
            raise RuntimeError("Synthetic private upstream detail")

        for reader in (empty, fails):
            with self.subTest(reader=reader.__name__):
                with self.assertRaisesRegex(SourceTransportUnavailable, "^The private MCP call could not be completed\\.$"):
                    await read_selected_sources_over_mcp([uuid4()], reader, lambda: True)
