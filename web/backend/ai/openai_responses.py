"""Strict Responses protocol for an approved provider call or an in-process simulation."""

import asyncio
import hashlib
import json
import re
from collections.abc import Callable
from contextlib import asynccontextmanager
from dataclasses import dataclass

import httpx
from pydantic import SecretStr

from backend.ai.openai_responses_stream import OpenAIStreamMetrics, StreamProgress, receive_openai_stream
from backend.ai.synix_contract import SmartMemoProviderResponse, SynixProviderResponse
from backend.ai.synix_provider import MAX_INPUT_BYTES, ProviderFailureReason, SynixInference, SynixProviderFailure, provider_json

RESPONSES_URL = "https://api.openai.com/v1/responses"
INPUT_TOKENS_URL = RESPONSES_URL + "/input_tokens"
MAX_RESPONSE_BYTES = 128_000
MAX_OUTPUT_TOKENS = 8_192
LIVE_EVALUATION_MODEL = "gpt-5.4-mini-2026-03-17"
LIVE_MAX_INPUT_BYTES = 11_000
LIVE_MAX_INPUT_TOKENS = 12_000
LIVE_MAX_OUTPUT_TOKENS = 1_200

Answer = SynixProviderResponse | SmartMemoProviderResponse
AnswerModel = type[SynixProviderResponse] | type[SmartMemoProviderResponse]


@dataclass(frozen=True, slots=True)
class OpenAIInputQuote:
    input_tokens: int
    request_sha256: str


@dataclass(frozen=True, slots=True)
class OpenAIUsage:
    input_tokens: int
    output_tokens: int
    cached_input_tokens: int | None
    reasoning_tokens: int | None


@dataclass(frozen=True, slots=True)
class MeteredOpenAIAnswer:
    answer: Answer
    usage: OpenAIUsage
    elapsed_ms: int
    streaming: OpenAIStreamMetrics | None = None


class MeteredOpenAIFailure(SynixProviderFailure):
    def __init__(self, reason: ProviderFailureReason, usage: OpenAIUsage, elapsed_ms: int):
        super().__init__(reason)
        self.usage = usage
        self.elapsed_ms = elapsed_ms


def _usage_from(envelope: dict[str, object]) -> OpenAIUsage:
    fields = envelope.get("usage")
    if not isinstance(fields, dict):
        raise ValueError("Missing usage")

    def count(fields: dict[str, object], name: str) -> int:
        value = fields.get(name)
        if type(value) is not int or value < 0 or value > 2_147_483_647:
            raise ValueError("Invalid token count")
        return value

    def optional_count(section: str, name: str, inclusive_max: int) -> int | None:
        detail = fields.get(section)
        if detail is None:
            return None
        if not isinstance(detail, dict):
            raise ValueError("Invalid token details")
        value = count(detail, name)
        if value > inclusive_max:
            raise ValueError("Invalid token breakdown")
        return value

    tokens_in = count(fields, "input_tokens")
    tokens_out = count(fields, "output_tokens")
    if count(fields, "total_tokens") != tokens_in + tokens_out:
        raise ValueError("Invalid token total")
    return OpenAIUsage(tokens_in, tokens_out, optional_count("input_tokens_details", "cached_tokens", tokens_in),
                       optional_count("output_tokens_details", "reasoning_tokens", tokens_out))


def openai_response_schema(model: AnswerModel = SynixProviderResponse) -> dict[str, object]:
    """Project the domain schema to the strict object subset used on the wire."""
    wire_fields = {"type", "$ref", "items", "enum", "anyOf", "additionalProperties", "description"}

    def project(node: dict[str, object]) -> dict[str, object]:
        result = {}
        for key, value in node.items():
            if key in {"properties", "$defs"}:
                result[key] = {name: project(field) for name, field in value.items()}
            elif key == "const":
                result["enum"] = [value]
            elif key == "anyOf":
                result[key] = [project(choice) for choice in value]
            elif key == "items":
                result[key] = project(value)
            elif key in wire_fields:
                result[key] = value
        if result.get("type") == "object":
            result["additionalProperties"] = False
            result["required"] = list(result["properties"])
        return result

    return project(model.model_json_schema())


def _answer_text(envelope: object) -> str:
    if not isinstance(envelope, dict) or envelope.get("object") != "response":
        raise ValueError("Invalid response envelope")
    if envelope.get("status") == "incomplete":
        details = envelope.get("incomplete_details")
        if isinstance(details, dict) and details.get("reason") == "content_filter":
            raise SynixProviderFailure("refused")
    if envelope.get("status") != "completed" or envelope.get("error") is not None:
        raise ValueError("Incomplete response")
    output = envelope.get("output")
    if not isinstance(output, list):
        raise ValueError("Invalid output")
    messages = []
    for item in output:
        if not isinstance(item, dict):
            raise ValueError("Invalid output item")
        if item.get("type") == "reasoning":
            continue
        if item.get("type") != "message" or item.get("role") != "assistant" or item.get("status") != "completed":
            raise ValueError("Unexpected output item")
        messages.append(item)
    if len(messages) != 1 or not isinstance(messages[0].get("content"), list):
        raise ValueError("Invalid assistant message")
    texts = []
    for part in messages[0]["content"]:
        if isinstance(part, dict) and part.get("type") == "refusal":
            raise SynixProviderFailure("refused")
        if not isinstance(part, dict) or part.get("type") != "output_text" or not isinstance(part.get("text"), str):
            raise ValueError("Invalid assistant content")
        texts.append(part["text"])
    if len(texts) != 1:
        raise ValueError("Expected one structured answer")
    return texts[0]


def _answer_from(envelope: object, output: AnswerModel) -> Answer:
    try:
        text = _answer_text(envelope)
        provider_json(text)
        return output.model_validate_json(text)
    except (ValueError, RecursionError):
        raise SynixProviderFailure("invalid_response") from None


class _OpenAIResponses:
    def __init__(self, *, model: str, transport: Callable[[], httpx.AsyncBaseTransport],
                 max_input_bytes: int, max_output_tokens: int, api_key: SecretStr | None):
        self._model = model
        self._transport = transport
        self._max_input_bytes = max_input_bytes
        self._max_output_tokens = max_output_tokens
        self._api_key = api_key

    def validate_inference(self, inference: SynixInference) -> None:
        if (type(inference.max_output_tokens) is not int or not 1 <= inference.max_output_tokens <= self._max_output_tokens
                or not inference.instructions.strip() or not inference.context_json.strip()):
            raise SynixProviderFailure("refused")
        try:
            encoded_bytes = sum(len(value.encode("utf-8")) for value in (inference.instructions, inference.context_json))
        except UnicodeEncodeError:
            raise SynixProviderFailure("refused") from None
        if encoded_bytes > self._max_input_bytes:
            raise SynixProviderFailure("refused")

    def _request(self, inference: SynixInference, *, streamed: bool = False) -> tuple[dict[str, object], AnswerModel]:
        self.validate_inference(inference)
        output = SmartMemoProviderResponse if inference.purpose == "smart_memo" else SynixProviderResponse
        request = {
            "model": self._model,
            "instructions": inference.instructions,
            "input": [{"role": "user", "content": [{"type": "input_text", "text": inference.context_json}]}],
            "text": {"format": {"type": "json_schema", "name": "synix_response", "strict": True,
                                "schema": openai_response_schema(output)}},
            "store": False,
            "background": False,
            "stream": streamed,
            "max_output_tokens": inference.max_output_tokens,
            "tools": [],
            "truncation": "disabled",
        }
        return request, output

    @asynccontextmanager
    async def _response(self, url: str, request: dict[str, object], *, streamed: bool = False):
        try:
            async with asyncio.timeout(25), httpx.AsyncClient(
                transport=self._transport(), trust_env=False, follow_redirects=False, timeout=25,
            ) as client:
                headers = {"Accept": "text/event-stream" if streamed else "application/json",
                           "Accept-Encoding": "identity"}
                if self._api_key:
                    headers["Authorization"] = f"Bearer {self._api_key.get_secret_value()}"
                async with client.stream("POST", url, json=request, headers=headers) as response:
                    if response.status_code == 429:
                        raise SynixProviderFailure("rate_limited")
                    if not response.is_success:
                        raise SynixProviderFailure("unavailable")
                    if response.headers.get("content-encoding", "identity").strip().lower() != "identity":
                        raise ValueError("Unexpected provider encoding")
                    yield response
        except (TimeoutError, httpx.TimeoutException):
            raise SynixProviderFailure("timeout") from None
        except httpx.RequestError:
            raise SynixProviderFailure("unavailable") from None
        except (ValueError, RecursionError):
            raise SynixProviderFailure("invalid_response") from None

    async def _post(self, url: str, request: dict[str, object]) -> object:
        async with self._response(url, request) as response:
            buffer = bytearray()
            async for chunk in response.aiter_bytes():
                if len(buffer) + len(chunk) > MAX_RESPONSE_BYTES:
                    raise ValueError("Response is too large")
                buffer.extend(chunk)
            return provider_json(bytes(buffer))


class SimulatedOpenAIResponses(_OpenAIResponses):
    def __init__(self, *, model: str, transport: httpx.MockTransport):
        if type(transport) is not httpx.MockTransport:
            raise TypeError("The simulated Responses adapter requires an in-process transport.")
        if not model.strip() or len(model) > 128:
            raise ValueError("A bounded provider model identifier is required.")
        super().__init__(model=model, transport=lambda: transport, max_input_bytes=MAX_INPUT_BYTES,
                         max_output_tokens=MAX_OUTPUT_TOKENS, api_key=None)

    async def generate(self, inference: SynixInference) -> Answer:
        request, output = self._request(inference)
        envelope = await self._post(RESPONSES_URL, request)
        return _answer_from(envelope, output)


class SimulatedStreamingOpenAIResponses(SimulatedOpenAIResponses):
    """Use the actual Responses SSE parser with an in-process wire fixture."""

    async def generate(self, inference: SynixInference) -> Answer:
        return await self.generate_with_progress(inference, None)

    async def generate_with_progress(self, inference: SynixInference, progress: StreamProgress | None) -> Answer:
        request, output = self._request(inference, streamed=True)
        started = asyncio.get_running_loop().time()
        async with self._response(RESPONSES_URL, request, streamed=True) as response:
            envelope, _ = await receive_openai_stream(response, self._model, started, progress)
        return _answer_from(envelope, output)


class OpenAIResponses(_OpenAIResponses):
    """Live transport. Its caller must enforce consent and reserve the operation budget."""

    def __init__(self, *, model: str, api_key: SecretStr):
        if model != LIVE_EVALUATION_MODEL or not re.fullmatch(r"sk-proj-[A-Za-z0-9_-]{24,240}", api_key.get_secret_value()):
            raise ValueError("Live Synix requires the configured evaluation model and a scoped project key.")
        # Explicit transport construction also disables proxy/environment defaults.
        def transport() -> httpx.AsyncHTTPTransport:
            return httpx.AsyncHTTPTransport(retries=0, trust_env=False)

        super().__init__(model=model, transport=transport, max_input_bytes=LIVE_MAX_INPUT_BYTES,
                         max_output_tokens=LIVE_MAX_OUTPUT_TOKENS, api_key=api_key)

    @staticmethod
    def _request_digest(request: dict[str, object]) -> str:
        encoded = json.dumps(request, sort_keys=True, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
        return hashlib.sha256(encoded.encode("utf-8")).hexdigest()

    async def quote_input(self, inference: SynixInference, *, streamed: bool = False) -> OpenAIInputQuote:
        """Count the same provider-visible input, including the structured response schema."""
        request, _ = self._request(inference, streamed=streamed)
        counting_fields = ("model", "instructions", "input", "text", "tools", "truncation")
        envelope = await self._post(INPUT_TOKENS_URL, {key: request[key] for key in counting_fields})
        if not isinstance(envelope, dict) or envelope.get("object") != "response.input_tokens":
            raise SynixProviderFailure("invalid_response")
        count = envelope.get("input_tokens")
        if type(count) is not int or count < 1:
            raise SynixProviderFailure("invalid_response")
        if count > LIVE_MAX_INPUT_TOKENS:
            raise SynixProviderFailure("refused")
        return OpenAIInputQuote(count, self._request_digest(request))

    async def generate_metered(self, inference: SynixInference, quote: OpenAIInputQuote, *,
                               streamed: bool = False, on_progress: StreamProgress | None = None) -> MeteredOpenAIAnswer:
        """Dispatch the quoted request only after the caller durably reserves its evaluation budget."""
        request, output = self._request(inference, streamed=streamed)
        if (type(quote.input_tokens) is not int or not 1 <= quote.input_tokens <= LIVE_MAX_INPUT_TOKENS
                or quote.request_sha256 != self._request_digest(request)):
            raise SynixProviderFailure("refused")
        clock = asyncio.get_running_loop().time
        started = clock()
        streaming = None
        if streamed:
            async with self._response(RESPONSES_URL, request, streamed=True) as response:
                envelope, streaming = await receive_openai_stream(response, self._model, started, on_progress)
        else:
            envelope = await self._post(RESPONSES_URL, request)
        elapsed = round((clock() - started) * 1000)
        try:
            if (not isinstance(envelope, dict) or envelope.get("object") != "response"
                    or envelope.get("model") != LIVE_EVALUATION_MODEL):
                raise ValueError("Unexpected provider model or response")
            usage = _usage_from(envelope)
        except ValueError:
            raise SynixProviderFailure("invalid_response") from None
        if usage.input_tokens != quote.input_tokens or usage.output_tokens > inference.max_output_tokens:
            raise MeteredOpenAIFailure("invalid_response", usage, elapsed)
        try:
            answer = _answer_from(envelope, output)
        except SynixProviderFailure as exc:
            raise MeteredOpenAIFailure(exc.reason, usage, elapsed) from None
        return MeteredOpenAIAnswer(answer, usage, elapsed, streaming)
