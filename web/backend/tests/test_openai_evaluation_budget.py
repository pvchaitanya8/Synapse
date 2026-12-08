"""Real restricted-PostgreSQL evidence for the synthetic OpenAI evaluator."""

import asyncio
from dataclasses import replace
from contextlib import asynccontextmanager
import json
import os
from uuid import uuid4
from unittest.mock import patch

import httpx
import pytest
from pydantic import SecretStr
from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine
from sqlalchemy.pool import NullPool

from backend.ai.openai_evaluation import EvaluationAdmissionError, OpenAIEvaluation
from backend.ai.openai_responses import LIVE_EVALUATION_MODEL, LIVE_MAX_INPUT_BYTES, MeteredOpenAIFailure, OpenAIResponses
from backend.ai.synix_provider import SynixProviderFailure
from backend.db.session import AsyncSessionLocal
from backend.tests.test_openai_responses_protocol import ANSWER, INFERENCE, envelope, metered_envelope
from backend.tests.test_openai_responses_stream import event_response, stream_completed, stream_created, stream_event


pytestmark = [
    pytest.mark.anyio,
    pytest.mark.skipif(os.environ.get("SYNAPSE_OPENAI_EVALUATION_FIXTURE") != "1",
                       reason="Requires the isolated OpenAI evaluation PostgreSQL fixture."),
]
_APPROVAL_LOCK = text("SELECT pg_advisory_xact_lock(1948275632, 184225)")


@pytest.fixture
def anyio_backend():
    return "asyncio"


@pytest.fixture
async def evaluation_budget(anyio_backend):
    async with AsyncSessionLocal() as db:
        standalone = await db.scalar(text("""
            SELECT to_regclass('synix_evaluation.budget') IS NOT NULL
               AND to_regclass('synix_evaluation.attempt') IS NOT NULL
               AND to_regclass('public.alembic_version') IS NULL
               AND to_regclass('public.vault') IS NULL
        """))
        if not standalone:
            pytest.fail("The evaluation fixture must be a separate PostgreSQL database without workspace tables.")
    admin = create_async_engine(os.environ["TEST_MIGRATION_DATABASE_URL"], poolclass=NullPool, hide_parameters=True)

    @asynccontextmanager
    async def configure(*, enabled=True, attempts=60, ceiling=1_500_000_000):
        approval = uuid4()
        async with admin.begin() as db:
            await db.execute(text("""
                INSERT INTO synix_evaluation.budget (authorization_id, enabled, expires_at, model, attempt_limit, ceiling_nano_usd)
                VALUES (:approval, :enabled, statement_timestamp() + interval '30 minutes', :model, :attempts, :ceiling)
            """), {"approval": approval, "enabled": enabled, "model": LIVE_EVALUATION_MODEL, "attempts": attempts,
                   "ceiling": ceiling})

        async def revoke():
            async with admin.begin() as db:
                await db.execute(_APPROVAL_LOCK)
                await db.execute(text("UPDATE synix_evaluation.budget SET enabled = false WHERE authorization_id = :approval"),
                                 {"approval": approval})

        try:
            yield approval, revoke
        finally:
            async with admin.begin() as db:
                await db.execute(text("DELETE FROM synix_evaluation.attempt WHERE authorization_id = :approval"),
                                 {"approval": approval})
                await db.execute(text("DELETE FROM synix_evaluation.budget WHERE authorization_id = :approval"),
                                 {"approval": approval})

    try:
        yield configure
    finally:
        await admin.dispose()


def evaluator(authorization):
    # The transport constructor is always mocked for these functions.
    key = SecretStr("sk-proj-" + "synthetic_evaluation_probe" * 2)
    return OpenAIEvaluation(AsyncSessionLocal, authorization, OpenAIResponses(model=LIVE_EVALUATION_MODEL, api_key=key))


def quoted():
    return httpx.Response(200, json={"object": "response.input_tokens", "input_tokens": 75})


def generated(*, invalid_answer=False, tokens_in=75):
    return httpx.Response(200, json=metered_envelope(envelope("invalid answer" if invalid_answer else json.dumps(ANSWER)),
                                                   tokens_in=tokens_in))


async def test_disabled_and_foreign_approval_never_create_a_transport(evaluation_budget):
    async with evaluation_budget(enabled=False) as (approval, _):
        with patch("backend.ai.openai_responses.httpx.AsyncHTTPTransport") as transport:
            for target in (approval, uuid4()):
                with pytest.raises(EvaluationAdmissionError, match="^not_authorized$"):
                    await evaluator(target).run(uuid4(), INFERENCE)
            transport.assert_not_called()
        async with AsyncSessionLocal() as db:
            role = (await db.execute(text("""
                SELECT rolsuper, rolbypassrls, rolcreaterole,
                       has_schema_privilege(current_user, 'synix_evaluation', 'CREATE'),
                       has_table_privilege(current_user, 'synix_evaluation.budget', 'UPDATE'),
                       has_table_privilege(current_user, 'synix_evaluation.attempt', 'DELETE'),
                       has_column_privilege(current_user, 'synix_evaluation.attempt', 'output_limit', 'UPDATE')
                FROM pg_roles WHERE rolname = current_user
            """))).one()
            assert tuple(role) == (False, False, False, False, False, False, False)


async def test_local_validation_refuses_without_reserving_or_blocking_the_next_valid_case(evaluation_budget):
    async with evaluation_budget(attempts=1) as (approval, _):
        paths = []

        def reply(request):
            paths.append(request.url.path)
            return quoted() if request.url.path.endswith("/input_tokens") else generated()

        with patch("backend.ai.openai_responses.httpx.AsyncHTTPTransport", return_value=httpx.MockTransport(reply)):
            provider = evaluator(approval)
            invalid = (replace(INFERENCE, instructions=" "), replace(INFERENCE, context_json="x" * LIVE_MAX_INPUT_BYTES),
                       replace(INFERENCE, context_json=chr(0xD800)), replace(INFERENCE, max_output_tokens=0))
            for inference in invalid:
                operation = uuid4()
                with pytest.raises(SynixProviderFailure, match="^refused$"):
                    await provider.run(operation, inference)
                assert await provider.inspect(operation) is None
            assert paths == []
            await provider.run(uuid4(), INFERENCE)
            assert paths == ["/v1/responses/input_tokens", "/v1/responses"]


async def test_concurrent_workers_see_committed_reservation_and_never_repeat_original(evaluation_budget):
    async with evaluation_budget() as (approval, _):
        provider = evaluator(approval)
        operation = uuid4()
        quote_started, allow_quote = asyncio.Event(), asyncio.Event()
        paths = []

        async def reply(request):
            paths.append(request.url.path)
            if request.url.path.endswith("/input_tokens"):
                receipt = await evaluator(approval).inspect(operation)
                assert receipt.state == "reserved"
                assert receipt.reserved_nano_usd == 19_800_000
                quote_started.set()
                await allow_quote.wait()
                return quoted()
            assert (await evaluator(approval).inspect(operation)).state == "dispatching"
            return generated()

        with patch("backend.ai.openai_responses.httpx.AsyncHTTPTransport", return_value=httpx.MockTransport(reply)):
            async with asyncio.TaskGroup() as tasks:
                running = tasks.create_task(provider.run(operation, INFERENCE))
                try:
                    await asyncio.wait_for(quote_started.wait(), 1.5)
                    with pytest.raises(EvaluationAdmissionError, match="^duplicate$"):
                        await evaluator(approval).run(operation, INFERENCE)
                    with pytest.raises(EvaluationAdmissionError, match="^unresolved$"):
                        await evaluator(approval).run(uuid4(), INFERENCE)
                finally:
                    allow_quote.set()
            assert running.result().answer.model_dump() == ANSWER
            again = evaluator(approval)
            with pytest.raises(EvaluationAdmissionError, match="^duplicate$"):
                await again.run(operation, INFERENCE)
            receipt = await again.inspect(operation)
            assert receipt.state == "metered" and receipt.quoted_input_tokens == 75
            assert receipt.input_tokens == 75 and receipt.output_tokens == 35
            assert receipt.settled_nano_usd == 213_750
            assert receipt.accounted_nano_usd == 9_213_750
            assert await evaluator(uuid4()).inspect(operation) is None
        assert paths == ["/v1/responses/input_tokens", "/v1/responses"]


@pytest.mark.parametrize(("attempts", "ceiling", "admitted"), [(1, 1_500_000_000, 1), (60, 26_000_000, 1), (60, 1_500_000_000, 4)])
async def test_attempt_cost_and_rate_limits_precede_all_provider_requests(evaluation_budget, attempts, ceiling, admitted):
    async with evaluation_budget(attempts=attempts, ceiling=ceiling) as (approval, _):
        calls = []
        def reply(request):
            calls.append(request.url.path)
            return quoted() if request.url.path.endswith("/input_tokens") else generated()

        with patch("backend.ai.openai_responses.httpx.AsyncHTTPTransport", return_value=httpx.MockTransport(reply)):
            for _ in range(admitted):
                await evaluator(approval).run(uuid4(), INFERENCE)
            denied = uuid4()
            with pytest.raises(EvaluationAdmissionError, match="^limited$"):
                await evaluator(approval).run(denied, INFERENCE)
            assert await evaluator(approval).inspect(denied) is None
        assert calls == ["/v1/responses/input_tokens", "/v1/responses"] * admitted


@pytest.mark.parametrize("mode", ["timeout", "cancel", "invalid_answer", "drift"])
async def test_known_costs_and_uncertain_outcomes_survive_a_new_worker(evaluation_budget, mode):
    async with evaluation_budget() as (approval, _):
        operation = uuid4()
        generation_started = asyncio.Event()
        paths = []

        async def reply(request):
            paths.append(request.url.path)
            if request.url.path.endswith("/input_tokens"):
                return quoted()
            generation_started.set()
            if mode == "timeout":
                raise httpx.ReadTimeout("synthetic provider detail")
            if mode == "cancel":
                await asyncio.Event().wait()
            return generated(invalid_answer=mode == "invalid_answer", tokens_in=76 if mode == "drift" else 75)

        with patch("backend.ai.openai_responses.httpx.AsyncHTTPTransport", return_value=httpx.MockTransport(reply)):
            if mode == "cancel":
                task = asyncio.create_task(evaluator(approval).run(operation, INFERENCE))
                try:
                    await asyncio.wait_for(generation_started.wait(), 1.5)
                finally:
                    task.cancel()
                    with pytest.raises(asyncio.CancelledError):
                        await task
            elif mode == "timeout":
                with pytest.raises(SynixProviderFailure, match="^timeout$"):
                    await evaluator(approval).run(operation, INFERENCE)
            elif mode == "invalid_answer":
                with pytest.raises(MeteredOpenAIFailure, match="^invalid_response$"):
                    await evaluator(approval).run(operation, INFERENCE)
            else:
                with pytest.raises(EvaluationAdmissionError, match="^unresolved$"):
                    await evaluator(approval).run(operation, INFERENCE)

            worker = evaluator(approval)
            receipt = await worker.inspect(operation)
            assert receipt.state == {"cancel": "dispatching", "timeout": "uncertain",
                                     "invalid_answer": "metered", "drift": "breach"}[mode]
            if mode in ("cancel", "timeout"):
                assert receipt.settled_nano_usd is None
                assert receipt.accounted_nano_usd == receipt.reserved_nano_usd == 19_800_000
            else:
                assert receipt.failure_reason == "invalid_response"
                assert receipt.settled_nano_usd == (214_500 if mode == "drift" else 213_750)
            with pytest.raises(EvaluationAdmissionError, match="^duplicate$"):
                await worker.run(operation, INFERENCE)
            if mode != "invalid_answer":
                with pytest.raises(EvaluationAdmissionError, match="^unresolved$"):
                    await worker.run(uuid4(), INFERENCE)
        assert paths == ["/v1/responses/input_tokens", "/v1/responses"]


@pytest.mark.parametrize("revoke_during", ["quote", "generation"])
async def test_revocation_fences_generation_and_late_results_without_forgetting_usage(evaluation_budget, revoke_during):
    async with evaluation_budget() as (approval, revoke):
        operation = uuid4()
        paths = []

        async def reply(request):
            paths.append(request.url.path)
            if request.url.path.endswith("/input_tokens"):
                if revoke_during == "quote":
                    await revoke()
                return quoted()
            await revoke()
            return generated()

        with patch("backend.ai.openai_responses.httpx.AsyncHTTPTransport", return_value=httpx.MockTransport(reply)):
            with pytest.raises(EvaluationAdmissionError, match="^not_authorized$"):
                await evaluator(approval).run(operation, INFERENCE)
            receipt = await evaluator(approval).inspect(operation)
            if revoke_during == "quote":
                assert receipt.state == "uncertain" and receipt.settled_nano_usd is None
                assert paths == ["/v1/responses/input_tokens"]
            else:
                assert receipt.state == "metered" and receipt.settled_nano_usd == 213_750
                assert paths == ["/v1/responses/input_tokens", "/v1/responses"]

@pytest.mark.parametrize("terminal", [True, False], ids=["complete", "premature-eof"])
async def test_streaming_reserves_before_transport_and_requires_terminal_usage(evaluation_budget, terminal):
    async with evaluation_budget() as (approval, _):
        operation = uuid4()
        stages = []
        calls = []
        body = stream_created() + stream_event("response.output_text.delta", 1, delta="Unvalidated synthetic fragment")
        if terminal:
            body += stream_completed()

        async def reply(request):
            calls.append(request.url.path)
            receipt = await evaluator(approval).inspect(operation)
            if request.url.path.endswith("/input_tokens"):
                assert receipt.state == "reserved"
                return quoted()
            assert receipt.state == "dispatching"
            return event_response(body)

        with patch("backend.ai.openai_responses.httpx.AsyncHTTPTransport", return_value=httpx.MockTransport(reply)):
            runner = evaluator(approval)
            if terminal:
                result = await runner.run(operation, INFERENCE, streamed=True, on_progress=stages.append)
                assert result.streaming.events == 3 and result.answer.model_dump() == ANSWER
            else:
                with pytest.raises(SynixProviderFailure, match="^invalid_response$"):
                    await runner.run(operation, INFERENCE, streamed=True, on_progress=stages.append)
                with pytest.raises(EvaluationAdmissionError, match="^unresolved$"):
                    await runner.run(uuid4(), INFERENCE, streamed=True)
            receipt = await runner.inspect(operation)
        assert stages == ["accepted", "generating"]
        assert calls == ["/v1/responses/input_tokens", "/v1/responses"]
        assert receipt.state == ("metered" if terminal else "uncertain")
        assert receipt.settled_nano_usd == (213_750 if terminal else None)
        assert receipt.accounted_nano_usd == (9_213_750 if terminal else 19_800_000)
