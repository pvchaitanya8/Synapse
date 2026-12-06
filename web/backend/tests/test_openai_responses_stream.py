"""Real Responses SSE framing over HTTPX's in-process fixture transport."""

import asyncio
import json
import unittest
from unittest.mock import patch

import httpx
from pydantic import SecretStr

from backend.ai.openai_responses import LIVE_EVALUATION_MODEL, MeteredOpenAIFailure, OpenAIResponses, OpenAIUsage
from backend.ai.openai_responses_stream import MAX_EVENT_BYTES, MAX_STREAM_BYTES
from backend.ai.synix_provider import SynixProviderFailure
from backend.tests.test_openai_responses_protocol import ANSWER, INFERENCE, envelope, metered_envelope


RESPONSE_ID = "resp_synthetic"


def stream_event(kind, sequence, *, result=None, **fields):
    payload = {"type": kind, "sequence_number": sequence, **fields}
    if result is not None:
        payload["response"] = result
    body = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    return f"event: {kind}\r\ndata: {body}\r\n\r\n".encode("utf-8")


def stream_created(*, response_id=RESPONSE_ID):
    return stream_event("response.created", 0,
                        result={"object": "response", "status": "in_progress", "model": LIVE_EVALUATION_MODEL,
                                "id": response_id})


def stream_completed(*, response_id=RESPONSE_ID, sequence=2, result=None):
    final = metered_envelope(envelope(json.dumps(ANSWER))) if result is None else result
    return stream_event("response.completed", sequence, result={**final, "id": response_id})


class Chunks(httpx.AsyncByteStream):
    def __init__(self, content: bytes, *, pause: asyncio.Event | None = None, chunk_size: int = 11):
        self.content = content
        self.pause = pause
        self.chunk_size = chunk_size
        self.closed = False

    async def __aiter__(self):
        # The small fragments split UTF-8, delimiters and JSON tokens.
        for pos in range(0, len(self.content), self.chunk_size):
            yield self.content[pos:pos + self.chunk_size]
        if self.pause is not None:
            await self.pause.wait()

    async def aclose(self):
        self.closed = True


def quoted_stream_response():
    return httpx.Response(200, json={"object": "response.input_tokens", "input_tokens": 75})


def event_response(body, *, headers=None):
    return httpx.Response(200, headers=headers or {"Content-Type": "text/event-stream; charset=utf-8"},
                          stream=Chunks(body))


def provider():
    key = SecretStr("sk-proj-" + "synthetic_stream_key_only" * 2)
    return OpenAIResponses(model=LIVE_EVALUATION_MODEL, api_key=key)


class OpenAIResponsesStreamTest(unittest.IsolatedAsyncioTestCase):
    async def test_stream_returns_only_the_typed_terminal_answer_and_safe_stages(self):
        paths, progress = [], []
        body = (b":keepalive\r\n\r\n" + stream_created()
                + stream_event("response.output_text.delta", 1, delta="Synthetic unvalidated fragment \u03bb")
                + stream_completed())
        stream = Chunks(body)
        response = httpx.Response(200, headers={"Content-Type": "text/event-stream"}, stream=stream)

        def reply(request):
            paths.append(request.url.path)
            if request.url.path.endswith("/input_tokens"):
                return quoted_stream_response()
            self.assertEqual(request.headers.get("Accept"), "text/event-stream")
            self.assertEqual(request.headers.get("Accept-Encoding"), "identity")
            self.assertIs(json.loads(request.content)["stream"], True)
            self.assertEqual(json.loads(request.content)["tools"], [])
            return response

        with patch("backend.ai.openai_responses.httpx.AsyncHTTPTransport", return_value=httpx.MockTransport(reply)):
            adapter = provider()
            quote = await adapter.quote_input(INFERENCE, streamed=True)
            with self.assertRaisesRegex(SynixProviderFailure, "^refused$"):
                await adapter.generate_metered(INFERENCE, quote)
            completion = await adapter.generate_metered(INFERENCE, quote, streamed=True, on_progress=progress.append)
        self.assertEqual(paths, ["/v1/responses/input_tokens", "/v1/responses"])
        self.assertEqual(completion.answer.model_dump(), ANSWER)
        self.assertEqual(completion.usage, OpenAIUsage(75, 35, 10, 21))
        self.assertEqual(progress, ["accepted", "generating"])
        self.assertEqual(completion.streaming.events, 3)
        self.assertGreaterEqual(completion.streaming.first_event_ms, 0)
        self.assertLessEqual(completion.streaming.first_event_ms, completion.elapsed_ms)
        self.assertTrue(stream.closed)

    async def test_standard_line_endings_and_bom_work_even_with_one_byte_chunks(self):
        count_request = "/v1/responses/input_tokens"
        normal_body = stream_created() + stream_completed(sequence=1)
        for ending in (b"\r", b"\r\n", b"\n"):
            body = b"\xef\xbb\xbf" + normal_body.replace(b"\r\n", ending)
            stream = Chunks(body, chunk_size=1)
            def reply(request):
                if request.url.path == count_request:
                    return quoted_stream_response()
                return httpx.Response(200, headers={"Content-Type": "text/event-stream"}, stream=stream)
            with self.subTest(ending=ending), patch("backend.ai.openai_responses.httpx.AsyncHTTPTransport",
                                                         return_value=httpx.MockTransport(reply)):
                adapter = provider()
                quote = await adapter.quote_input(INFERENCE, streamed=True)
                result = await adapter.generate_metered(INFERENCE, quote, streamed=True)
                self.assertEqual(result.streaming.events, 2)
                self.assertEqual(result.answer.model_dump(), ANSWER)
                self.assertTrue(stream.closed)

    async def test_usage_survives_incomplete_content_filter(self):
        body = stream_created() + stream_event(
            "response.incomplete", 1,
            result=metered_envelope({"object": "response", "status": "incomplete", "id": RESPONSE_ID,
                                     "incomplete_details": {"reason": "content_filter"}}),
        )

        def reply(request):
            return quoted_stream_response() if request.url.path.endswith("/input_tokens") else event_response(body)

        with patch("backend.ai.openai_responses.httpx.AsyncHTTPTransport", return_value=httpx.MockTransport(reply)):
            adapter = provider()
            quote = await adapter.quote_input(INFERENCE, streamed=True)
            with self.assertRaisesRegex(MeteredOpenAIFailure, "^refused$") as error:
                await adapter.generate_metered(INFERENCE, quote, streamed=True)
        self.assertEqual(error.exception.usage, OpenAIUsage(75, 35, 10, 21))

    async def test_partial_invalid_mismatched_and_reordered_streams_never_become_answers(self):
        terminal = stream_completed()
        malformed = terminal.replace(b'"sequence_number":2', b'"sequence_number":2,"sequence_number":3')
        terminal_parts = terminal.split(b"\r\n")
        utf16_data = b"data: " + terminal_parts[1].removeprefix(b"data: ").decode().encode("utf-16-le")
        wrong_codec = b"\r\n".join([terminal_parts[0], utf16_data, b"", b""])
        cases = [
            (stream_created() + stream_event("response.output_text.delta", 1, delta="Uncommitted text"), None),
            (stream_created() + stream_completed(response_id="resp_other"), None),
            (stream_created() + stream_completed(sequence=0), None),
            (terminal, None),
            (stream_created() + malformed, None),
            (stream_created() + wrong_codec, None),
            (stream_created() + terminal.replace(b"event: response.completed", b"event: response.incomplete"), None),
            (stream_created() + b"data: $" + b"x" * MAX_EVENT_BYTES, None),
            (stream_created() + (b": " + b"x" * 1000 + b"\n") * (MAX_STREAM_BYTES // 1000 + 1), None),
            (stream_created() + terminal.rstrip(), None),
            (stream_created() + terminal, {"Content-Type": "application/json"}),
            (stream_created() + terminal, {"Content-Type": "text/event-stream", "Content-Encoding": "gzip"}),
        ]
        for index, (body, headers) in enumerate(cases):
            def reply(request):
                return quoted_stream_response() if request.url.path.endswith("/input_tokens") else event_response(body, headers=headers)

            with self.subTest(index=index), patch("backend.ai.openai_responses.httpx.AsyncHTTPTransport",
                                                   return_value=httpx.MockTransport(reply)):
                adapter = provider()
                quote = await adapter.quote_input(INFERENCE, streamed=True)
                with self.assertRaisesRegex(SynixProviderFailure, "^invalid_response$") as error:
                    await adapter.generate_metered(INFERENCE, quote, streamed=True)
                self.assertNotIsInstance(error.exception, MeteredOpenAIFailure)

    async def test_cancellation_stops_stream_without_parsing_or_publishing_partial_content(self):
        accepted = asyncio.Event()
        body = Chunks(stream_created(), pause=asyncio.Event())

        def reply(request):
            if request.url.path.endswith("/input_tokens"):
                return quoted_stream_response()
            return httpx.Response(200, headers={"Content-Type": "text/event-stream"}, stream=body)

        with patch("backend.ai.openai_responses.httpx.AsyncHTTPTransport", return_value=httpx.MockTransport(reply)):
            adapter = provider()
            quote = await adapter.quote_input(INFERENCE, streamed=True)
            pending = asyncio.create_task(adapter.generate_metered(
                INFERENCE, quote, streamed=True, on_progress=lambda stage: accepted.set(),
            ))
            try:
                await asyncio.wait_for(accepted.wait(), 1)
            finally:
                pending.cancel()
                with self.assertRaises(asyncio.CancelledError):
                    await pending
        self.assertTrue(body.closed)

    async def test_error_event_maps_rate_limit_without_echoing_the_provider_message(self):
        def reply(request):
            if request.url.path.endswith("/input_tokens"):
                return quoted_stream_response()
            return event_response(stream_event("error", 0, code="rate_limit_exceeded", message="private upstream detail"))

        with patch("backend.ai.openai_responses.httpx.AsyncHTTPTransport", return_value=httpx.MockTransport(reply)):
            adapter = provider()
            quote = await adapter.quote_input(INFERENCE, streamed=True)
            with self.assertRaisesRegex(SynixProviderFailure, "^rate_limited$"):
                await adapter.generate_metered(INFERENCE, quote, streamed=True)
