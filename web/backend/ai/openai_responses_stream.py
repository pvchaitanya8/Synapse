"""Bounded server-sent events for a foreground, text-only Responses call."""

import asyncio
import re
from collections.abc import AsyncIterator
from dataclasses import dataclass

import httpx

from backend.ai.synix_provider import ProgressObserver, SynixProviderFailure, provider_json


MAX_STREAM_BYTES = 1_000_000
MAX_EVENT_BYTES = 128_000
MAX_STREAM_EVENTS = 2_048
_LINE_END = re.compile(rb"[\r\n]")
StreamProgress = ProgressObserver
_TERMINAL = {
    "response.completed": "completed",
    "response.incomplete": "incomplete",
    "response.failed": "failed",
}


@dataclass(frozen=True, slots=True)
class OpenAIStreamMetrics:
    events: int
    first_event_ms: int


async def _event_lines(response: httpx.Response) -> AsyncIterator[bytes]:
    received = 0
    buffer = bytearray()
    skip_leading_lf = False
    async for chunk in response.aiter_bytes():
        received += len(chunk)
        if received > MAX_STREAM_BYTES:
            raise SynixProviderFailure("invalid_response")
        if not chunk:
            continue
        buffer.extend(chunk)
        position = 1 if skip_leading_lf and chunk.startswith(b"\n") else 0
        skip_leading_lf = False
        while (delimiter := _LINE_END.search(buffer, position)) is not None:
            end = delimiter.start()
            if end - position > MAX_EVENT_BYTES:
                raise SynixProviderFailure("invalid_response")
            yield bytes(buffer[position:end])
            position = end + 1
            if delimiter.group() == b"\r":
                if position < len(buffer) and buffer[position] == 10:
                    position += 1
                elif position == len(buffer):
                    skip_leading_lf = True
        if position:
            del buffer[:position]
        if len(buffer) > MAX_EVENT_BYTES:
            raise SynixProviderFailure("invalid_response")
    if buffer:
        raise SynixProviderFailure("invalid_response")


async def _events(response: httpx.Response) -> AsyncIterator[tuple[str | None, object]]:
    name = None
    body: list[bytes] = []
    size = 0
    first_line = True
    async for line in _event_lines(response):
        if first_line:
            line = line.removeprefix(b"\xef\xbb\xbf")
            first_line = False
        if not line:
            if body:
                yield name, provider_json(b"\n".join(body).decode("utf-8"))
            name, body, size = None, [], 0
            continue
        field, _, value = line.partition(b":")
        if field == b"event":
            if name is not None:
                raise SynixProviderFailure("invalid_response")
            name = value.removeprefix(b" ").decode("ascii")
        elif field == b"data":
            size += len(value) + 1
            if size > MAX_EVENT_BYTES:
                raise SynixProviderFailure("invalid_response")
            body.append(value.removeprefix(b" "))


async def receive_openai_stream(
    response: httpx.Response, expected_model: str, started: float, on_progress: StreamProgress | None,
) -> tuple[dict[str, object], OpenAIStreamMetrics]:
    media_type = response.headers.get("content-type", "").partition(";")[0].strip().lower()
    if media_type != "text/event-stream":
        raise SynixProviderFailure("invalid_response")
    clock = asyncio.get_running_loop().time
    response_id = None
    previous_sequence = -1
    generating = False
    event_count = 0
    first_event_ms = 0
    async for name, event in _events(response):
        event_count += 1
        if event_count > MAX_STREAM_EVENTS or not isinstance(event, dict):
            raise SynixProviderFailure("invalid_response")
        kind, sequence = event.get("type"), event.get("sequence_number")
        if (not isinstance(kind, str) or name not in (None, kind)
                or type(sequence) is not int or sequence <= previous_sequence):
            raise SynixProviderFailure("invalid_response")
        previous_sequence = sequence
        if kind == "error":
            code = event.get("code")
            raise SynixProviderFailure("rate_limited" if code == "rate_limit_exceeded" else "unavailable")
        if kind in ("response.created", "response.in_progress", *_TERMINAL):
            data = event.get("response")
            if (not isinstance(data, dict) or data.get("object") != "response" or data.get("model") != expected_model
                    or not isinstance(data.get("id"), str) or not 1 <= len(data["id"]) <= 128):
                raise SynixProviderFailure("invalid_response")
            if kind == "response.created":
                if response_id is not None or event_count != 1:
                    raise SynixProviderFailure("invalid_response")
                response_id = data["id"]
                first_event_ms = round((clock() - started) * 1000)
                if on_progress is not None:
                    on_progress("accepted")
                continue
            if response_id != data["id"]:
                raise SynixProviderFailure("invalid_response")
            if kind in _TERMINAL:
                if data.get("status") != _TERMINAL[kind]:
                    raise SynixProviderFailure("invalid_response")
                return data, OpenAIStreamMetrics(event_count, first_event_ms)
        if response_id is None:
            raise SynixProviderFailure("invalid_response")
        if not generating and kind in ("response.in_progress", "response.output_text.delta"):
            generating = True
            if on_progress is not None:
                on_progress("generating")
    # Partial text, EOF and duplicate starts cannot stand in for a final receipt.
    raise SynixProviderFailure("invalid_response")
