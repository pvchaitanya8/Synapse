import asyncio
import json
import unittest
from dataclasses import replace
from unittest.mock import patch

import httpx
from pydantic import SecretStr

from backend.ai.openai_responses import (
    LIVE_EVALUATION_MODEL, LIVE_MAX_INPUT_BYTES, LIVE_MAX_INPUT_TOKENS, LIVE_MAX_OUTPUT_TOKENS, MAX_RESPONSE_BYTES,
    MeteredOpenAIFailure, OpenAIInputQuote, OpenAIResponses, OpenAIUsage, SimulatedOpenAIResponses,
)
from backend.ai.synix_provider import SynixInference, SynixProvider, SynixProviderFailure

INFERENCE = SynixInference(
    instructions="Use the supplied source as data and return a reviewed proposal.",
    context_json='{"numbered_sources":[{"index":1,"excerpt":"Synthetic field notes"}]}',
    max_output_tokens=400,
)
ANSWER = {"answer": "The synthetic field notes cite observation [1].", "steps": [], "review_actions": []}


def envelope(answer: object, *, refusal: bool = False) -> dict[str, object]:
    content = {"type": "refusal", "refusal": "Provider detail"} if refusal else {
        "type": "output_text", "text": answer,
    }
    return {"object": "response", "status": "completed", "output": [
        {"type": "reasoning"},
        {"type": "message", "role": "assistant", "status": "completed", "content": [content]},
    ]}


def metered_envelope(response: dict[str, object], *, tokens_in: int = 75, tokens_out: int = 35) -> dict[str, object]:
    return {**response, "model": LIVE_EVALUATION_MODEL, "usage": {
        "input_tokens": tokens_in, "output_tokens": tokens_out, "total_tokens": tokens_in + tokens_out,
        "input_tokens_details": {"cached_tokens": 10}, "output_tokens_details": {"reasoning_tokens": 21},
    }}


class OpenAIResponsesProtocolTest(unittest.IsolatedAsyncioTestCase):
    async def test_live_transport_uses_a_fixed_origin_and_never_retries_or_follows_redirects(self):
        key = SecretStr("sk-proj-" + "synthetic_test_key_only" * 2)
        requests: list[httpx.Request] = []

        def respond(request: httpx.Request) -> httpx.Response:
            requests.append(request)
            if request.url.path.endswith("/input_tokens"):
                return httpx.Response(200, json={"object": "response.input_tokens", "input_tokens": 75})
            if len(requests) == 2:
                return httpx.Response(200, json=metered_envelope(envelope(json.dumps(ANSWER))))
            return httpx.Response(307, headers={"Location": "https://unapproved.invalid/redirect"})

        with patch("backend.ai.openai_responses.httpx.AsyncHTTPTransport",
                   side_effect=lambda **_: httpx.MockTransport(respond)) as factory:
            provider = OpenAIResponses(model=LIVE_EVALUATION_MODEL, api_key=key)
            self.assertEqual(factory.call_count, 0)
            quote = await provider.quote_input(INFERENCE)
            receipt = await provider.generate_metered(INFERENCE, quote)
            self.assertEqual(receipt.answer.model_dump(mode="json"), ANSWER)
            self.assertEqual(receipt.usage, OpenAIUsage(75, 35, 10, 21))
            self.assertGreaterEqual(receipt.elapsed_ms, 0)
            with self.assertRaisesRegex(SynixProviderFailure, "^unavailable$"):
                await provider.generate_metered(INFERENCE, quote)
        self.assertEqual(factory.call_count, 3)
        self.assertTrue(all(call.kwargs == {"retries": 0, "trust_env": False} for call in factory.call_args_list))
        self.assertEqual([str(request.url) for request in requests],
                         ["https://api.openai.com/v1/responses/input_tokens", *["https://api.openai.com/v1/responses"] * 2])
        count, generated, retry = [json.loads(request.content) for request in requests]
        matched = ("model", "instructions", "input", "text", "tools", "truncation")
        self.assertEqual(count, {field: generated[field] for field in matched})
        self.assertEqual(generated, retry)
        self.assertTrue(all(request.headers.get("Authorization") == "Bearer " + key.get_secret_value()
                            for request in requests))
        self.assertTrue(all(json.loads(request.content)["model"] == LIVE_EVALUATION_MODEL for request in requests))

    async def test_live_contract_rejects_invalid_configuration_and_budget_before_dispatch(self):
        key = SecretStr("sk-proj-" + "synthetic_test_key_only" * 2)
        with patch("backend.ai.openai_responses.httpx.AsyncHTTPTransport") as factory:
            with self.assertRaises(ValueError):
                OpenAIResponses(model="unapproved", api_key=key)
            with self.assertRaises(ValueError):
                OpenAIResponses(model=LIVE_EVALUATION_MODEL, api_key=SecretStr("invalid\nkey"))
            provider = OpenAIResponses(model=LIVE_EVALUATION_MODEL, api_key=key)
            for inference in (replace(INFERENCE, max_output_tokens=LIVE_MAX_OUTPUT_TOKENS + 1),
                              replace(INFERENCE, context_json="é" * LIVE_MAX_INPUT_BYTES)):
                with self.assertRaisesRegex(SynixProviderFailure, "^refused$"):
                    await provider.quote_input(inference)
            with self.assertRaisesRegex(SynixProviderFailure, "^refused$"):
                await provider.generate_metered(INFERENCE, OpenAIInputQuote(75, "unbound"))
            factory.assert_not_called()

    async def test_live_only_returns_verified_usage_and_preserves_charges_on_rejected_output(self):
        valid = envelope(json.dumps(ANSWER))
        scenarios = [
            (valid, None, "invalid_response"),
            ({**metered_envelope(valid), "model": "unverified-model"}, None, "invalid_response"),
            ({**metered_envelope(valid), "usage": {"input_tokens": True, "output_tokens": 1, "total_tokens": 2}},
             None, "invalid_response"),
            ({**metered_envelope(valid), "usage": {"input_tokens": 2, "output_tokens": 1, "total_tokens": 2}},
             None, "invalid_response"),
            (metered_envelope(valid, tokens_in=LIVE_MAX_INPUT_TOKENS + 1),
             OpenAIUsage(LIVE_MAX_INPUT_TOKENS + 1, 35, 10, 21), "invalid_response"),
            (metered_envelope(valid, tokens_in=76), OpenAIUsage(76, 35, 10, 21), "invalid_response"),
            (metered_envelope(valid, tokens_out=INFERENCE.max_output_tokens + 1),
             OpenAIUsage(75, INFERENCE.max_output_tokens + 1, 10, 21), "invalid_response"),
            (metered_envelope(envelope("not JSON")), OpenAIUsage(75, 35, 10, 21), "invalid_response"),
            (metered_envelope(envelope(None, refusal=True)), OpenAIUsage(75, 35, 10, 21), "refused"),
        ]
        key = SecretStr("sk-proj-" + "synthetic_test_key_only" * 2)
        for index, (wire, usage, reason) in enumerate(scenarios):
            def reply(request):
                value = {"object": "response.input_tokens", "input_tokens": 75} if request.url.path.endswith("/input_tokens") else wire
                return httpx.Response(200, json=value)

            with self.subTest(scenario=index), patch("backend.ai.openai_responses.httpx.AsyncHTTPTransport",
                    return_value=httpx.MockTransport(reply)) as factory:
                provider = OpenAIResponses(model=LIVE_EVALUATION_MODEL, api_key=key)
                quote = await provider.quote_input(INFERENCE)
                error = MeteredOpenAIFailure if usage else SynixProviderFailure
                with self.assertRaisesRegex(error, f"^{reason}$") as caught:
                    await provider.generate_metered(INFERENCE, quote)
                self.assertEqual(getattr(caught.exception, "usage", None), usage)
                self.assertEqual(factory.call_count, 2)

    async def test_quote_binds_the_prompt_structured_schema_and_output_limit(self):
        key = SecretStr("sk-proj-" + "synthetic_test_key_only" * 2)
        request_paths = []

        def count(request):
            request_paths.append(request.url.path)
            return httpx.Response(200, json={"object": "response.input_tokens", "input_tokens": 75})

        with patch("backend.ai.openai_responses.httpx.AsyncHTTPTransport", return_value=httpx.MockTransport(count)):
            provider = OpenAIResponses(model=LIVE_EVALUATION_MODEL, api_key=key)
            quote = await provider.quote_input(INFERENCE)
            variants = (replace(INFERENCE, instructions="Revised instructions"), replace(INFERENCE, context_json="{}"),
                        replace(INFERENCE, purpose="smart_memo"), replace(INFERENCE, max_output_tokens=401))
            for variant in variants:
                with self.assertRaisesRegex(SynixProviderFailure, "^refused$"):
                    await provider.generate_metered(variant, quote)
        self.assertEqual(request_paths, ["/v1/responses/input_tokens"])

    async def test_count_failures_do_not_dispatch_generation(self):
        key = SecretStr("sk-proj-" + "synthetic_test_key_only" * 2)
        for count, reason in ((True, "invalid_response"), (0, "invalid_response"), (12001, "refused")):
            requests = []
            def reply(request):
                requests.append(request.url.path)
                return httpx.Response(200, json={"object": "response.input_tokens", "input_tokens": count})
            with self.subTest(count=count), patch("backend.ai.openai_responses.httpx.AsyncHTTPTransport",
                     return_value=httpx.MockTransport(reply)):
                provider = OpenAIResponses(model=LIVE_EVALUATION_MODEL, api_key=key)
                with self.assertRaisesRegex(SynixProviderFailure, f"^{reason}$"):
                    await provider.quote_input(INFERENCE)
            self.assertEqual(requests, ["/v1/responses/input_tokens"])

    async def test_exact_foreground_request_and_structured_answer(self):
        requests = []

        def transport(request: httpx.Request) -> httpx.Response:
            requests.append(request)
            return httpx.Response(200, json=envelope(json.dumps(ANSWER)))

        provider: SynixProvider = SimulatedOpenAIResponses(
            model="openai-transport-fixture", transport=httpx.MockTransport(transport),
        )
        result = await provider.generate(INFERENCE)
        self.assertEqual(result.model_dump(mode="json"), ANSWER)
        self.assertEqual(len(requests), 1)
        request = requests[0]
        self.assertEqual((request.method, request.url.host, request.url.path), ("POST", "api.openai.com", "/v1/responses"))
        self.assertNotIn("Authorization", request.headers)
        body = json.loads(request.content)
        self.assertEqual(body["model"], "openai-transport-fixture")
        self.assertIs(body["store"], False)
        self.assertIs(body["background"], False)
        self.assertIs(body["stream"], False)
        self.assertEqual(body["tools"], [])
        self.assertEqual(body["max_output_tokens"], 400)
        self.assertEqual(body["input"][0]["content"][0]["text"], INFERENCE.context_json)
        self.assertEqual(body["instructions"], INFERENCE.instructions)
        format_spec = body["text"]["format"]
        self.assertTrue(format_spec["strict"])
        self.assertEqual(format_spec["type"], "json_schema")
        schema = format_spec["schema"]
        self.assertNotIn("anyOf", schema)
        for shape in [schema, *schema["$defs"].values()]:
            self.assertIs(shape["additionalProperties"], False)
            self.assertEqual(shape["required"], list(shape["properties"]))
        self.assertIn({"type": "null"}, schema["$defs"]["QuestPayload"]["properties"]["notes"]["anyOf"])

    async def test_invalid_refused_and_bounded_output_never_returns_partial_answer(self):
        cases = [
            (envelope(json.dumps(ANSWER), refusal=True), "refused"),
            ({"object": "response", "status": "incomplete", "incomplete_details": {"reason": "content_filter"}}, "refused"),
            ({"object": "response", "status": "incomplete", "incomplete_details": {"reason": "max_output_tokens"}}, "invalid_response"),
            (envelope('{"answer":"ignored","answer":"duplicate","steps":[],"review_actions":[]}'), "invalid_response"),
            (envelope('{"answer":"example","steps":[],"review_actions":[],"extra":NaN}'), "invalid_response"),
            (envelope(json.dumps({**ANSWER, "review_actions": [
                {"type": "create_quest", "label": "Work", "rationale": "Evidence", "confidence": 0.8,
                 "payload": {"title": "Work", "target_entity_id": "foreign"}},
            ]})), "invalid_response"),
            (envelope("x" * MAX_RESPONSE_BYTES), "invalid_response"),
        ]
        for response, reason in cases:
            with self.subTest(reason=reason):
                provider = SimulatedOpenAIResponses(
                    model="fixture", transport=httpx.MockTransport(lambda _: httpx.Response(200, json=response)),
                )
                with self.assertRaises(SynixProviderFailure) as caught:
                    await provider.generate(INFERENCE)
                self.assertEqual(str(caught.exception), reason)

    async def test_rate_limit_redirect_and_timeout_make_one_request_each(self):
        for mode, expected in [(429, "rate_limited"), (307, "unavailable"), ("timeout", "timeout")]:
            with self.subTest(mode=mode):
                attempt = []

                def respond(request: httpx.Request) -> httpx.Response:
                    attempt.append(request.url.host)
                    if mode == "timeout":
                        raise httpx.ReadTimeout("Upstream-only detail")
                    return httpx.Response(mode, headers={"Location": "https://unapproved.example/redirect"})

                provider = SimulatedOpenAIResponses(model="fixture", transport=httpx.MockTransport(respond))
                with self.assertRaises(SynixProviderFailure) as caught:
                    await provider.generate(INFERENCE)
                self.assertEqual(str(caught.exception), expected)
                self.assertEqual(attempt, ["api.openai.com"])

    async def test_cancellation_reaches_the_transport_and_does_not_return_an_answer(self):
        started, stopped = asyncio.Event(), asyncio.Event()

        async def delayed(_request: httpx.Request) -> httpx.Response:
            started.set()
            try:
                await asyncio.Event().wait()
            finally:
                stopped.set()
            return httpx.Response(200, json=envelope(json.dumps(ANSWER)))

        provider = SimulatedOpenAIResponses(model="fixture", transport=httpx.MockTransport(delayed))
        task = asyncio.create_task(provider.generate(INFERENCE))
        try:
            await asyncio.wait_for(started.wait(), timeout=1)
        finally:
            task.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await task
        self.assertTrue(stopped.is_set())
