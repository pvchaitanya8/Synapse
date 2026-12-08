"""Durable accounting for a standalone, synthetic OpenAI evaluation.

No application route composes this service. The evaluation database is separate
from the workspace, and a migration identity configures its one budget.
"""

from dataclasses import dataclass
from typing import Literal
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from backend.ai.openai_responses import (
    LIVE_EVALUATION_MODEL, LIVE_MAX_INPUT_TOKENS, MeteredOpenAIAnswer, MeteredOpenAIFailure, OpenAIResponses, OpenAIUsage,
)
from backend.ai.openai_responses_stream import StreamProgress
from backend.ai.synix_provider import ProviderFailureReason, SynixInference, SynixProviderFailure


# Same transaction lock for every evaluation process and operator revocation.
# PostgreSQL advisory locks are namespaced by database.
_APPROVAL_LOCK = text("SELECT pg_advisory_xact_lock(1948275632, 184225)")
_INPUT_NANO_USD = 750
_OUTPUT_NANO_USD = 4500
BudgetReason = Literal["not_authorized", "duplicate", "unresolved", "limited", "retired"]


class EvaluationAdmissionError(Exception):
    def __init__(self, reason: BudgetReason):
        super().__init__(reason)
        self.reason = reason


@dataclass(frozen=True, slots=True)
class EvaluationAttempt:
    state: str
    reserved_nano_usd: int
    quoted_input_tokens: int | None
    input_tokens: int | None
    output_tokens: int | None
    settled_nano_usd: int | None
    accounted_nano_usd: int
    failure_reason: str | None
    elapsed_ms: int | None


class OpenAIEvaluation:
    def __init__(self, sessions: async_sessionmaker[AsyncSession], authorization_id: UUID,
                 provider: OpenAIResponses):
        self._sessions = sessions
        self._authorization = authorization_id
        self._provider = provider

    async def _current_budget(self, db: AsyncSession):
        return (await db.execute(text("""
            SELECT attempt_limit, ceiling_nano_usd
            FROM synix_evaluation.budget
            WHERE singleton AND authorization_id = :approval AND enabled
              AND expires_at > statement_timestamp() AND model = :model
        """), {"approval": self._authorization, "model": LIVE_EVALUATION_MODEL})).one_or_none()

    async def _approved_budget(self, db: AsyncSession):
        await db.execute(_APPROVAL_LOCK)
        budget = await self._current_budget(db)
        if budget is None:
            raise EvaluationAdmissionError("not_authorized")
        return budget

    async def inspect(self, operation_id: UUID) -> EvaluationAttempt | None:
        async with self._sessions() as db:
            row = (await db.execute(text("""
                SELECT state, reserved_nano_usd, quoted_input_tokens, input_tokens, output_tokens,
                       settled_nano_usd, accounted_nano_usd, failure_reason, elapsed_ms
                FROM synix_evaluation.attempt
                WHERE authorization_id = :approval AND operation_id = :operation
            """), {"approval": self._authorization, "operation": operation_id})).mappings().one_or_none()
            return EvaluationAttempt(**row) if row is not None else None

    async def _reserve(self, operation_id: UUID, output_limit: int) -> None:
        params = {"approval": self._authorization, "operation": operation_id, "output_limit": output_limit}
        async with self._sessions.begin() as db:
            approval = await self._approved_budget(db)
            totals = (await db.execute(text("""
                SELECT count(*) AS attempts,
                       count(*) FILTER (WHERE started_at > statement_timestamp() - interval '1 minute') AS recent,
                       coalesce(sum(accounted_nano_usd), 0) AS accounted,
                       coalesce(bool_or(operation_id = :operation), false) AS duplicate,
                       coalesce(bool_or(state <> 'metered'), false) AS unresolved
                FROM synix_evaluation.attempt WHERE authorization_id = :approval
            """), params)).one()
            if totals.duplicate:
                raise EvaluationAdmissionError("duplicate")
            if totals.unresolved:
                raise EvaluationAdmissionError("unresolved")
            # Reserve both the token-count request and the generation input.
            requested = 2 * LIVE_MAX_INPUT_TOKENS * _INPUT_NANO_USD + output_limit * _OUTPUT_NANO_USD
            if (totals.attempts >= approval.attempt_limit or totals.recent >= 4
                    or totals.accounted + requested > approval.ceiling_nano_usd):
                raise EvaluationAdmissionError("limited")
            await db.execute(text("""
                INSERT INTO synix_evaluation.attempt (authorization_id, operation_id, output_limit)
                VALUES (:approval, :operation, :output_limit)
            """), params)

    async def _start_generation(self, operation_id: UUID, input_tokens: int) -> None:
        async with self._sessions.begin() as db:
            await self._approved_budget(db)
            row = await db.execute(text("""
                UPDATE synix_evaluation.attempt
                SET state = 'dispatching', quoted_input_tokens = :input_tokens
                WHERE authorization_id = :approval AND operation_id = :operation AND state = 'reserved'
                RETURNING operation_id
            """), {"approval": self._authorization, "operation": operation_id, "input_tokens": input_tokens})
            if row.scalar_one_or_none() is None:
                raise EvaluationAdmissionError("retired")

    async def _uncertain(self, operation_id: UUID, reason: ProviderFailureReason | None) -> None:
        async with self._sessions.begin() as db:
            await db.execute(_APPROVAL_LOCK)
            await db.execute(text("""
                UPDATE synix_evaluation.attempt SET state = 'uncertain', failure_reason = :reason
                WHERE authorization_id = :approval AND operation_id = :operation
                  AND state IN ('reserved', 'dispatching')
            """), {"approval": self._authorization, "operation": operation_id, "reason": reason})

    async def _settle(self, operation_id: UUID, usage: OpenAIUsage, elapsed_ms: int,
                      reason: ProviderFailureReason | None) -> None:
        async with self._sessions.begin() as db:
            await db.execute(_APPROVAL_LOCK)
            row = await db.execute(text("""
                UPDATE synix_evaluation.attempt
                SET state = CASE WHEN :input_tokens <> quoted_input_tokens OR :output_tokens > output_limit
                            THEN 'breach' ELSE 'metered' END,
                    input_tokens = :input_tokens, output_tokens = :output_tokens,
                    elapsed_ms = :elapsed_ms, failure_reason = :reason
                WHERE authorization_id = :approval AND operation_id = :operation AND state = 'dispatching'
                RETURNING state
            """), {"approval": self._authorization, "operation": operation_id, "input_tokens": usage.input_tokens,
                   "output_tokens": usage.output_tokens, "elapsed_ms": elapsed_ms, "reason": reason})
            status = row.scalar_one_or_none()
            if status is None:
                raise EvaluationAdmissionError("retired")
            authorized = await self._current_budget(db) is not None
        if status == "breach":
            raise EvaluationAdmissionError("unresolved")
        if not authorized:
            raise EvaluationAdmissionError("not_authorized")

    async def run(self, operation_id: UUID, inference: SynixInference, *,
                  streamed: bool = False, on_progress: StreamProgress | None = None) -> MeteredOpenAIAnswer:
        # A refusal that is known before HTTP acquisition needs no ledger entry.
        self._provider.validate_inference(inference)
        # The first commit covers the quote and generation attempt. A cancelled
        # or crashed process leaves this reservation blocking further egress.
        await self._reserve(operation_id, inference.max_output_tokens)
        try:
            quote = await self._provider.quote_input(inference, streamed=streamed)
            await self._start_generation(operation_id, quote.input_tokens)
            result = await self._provider.generate_metered(inference, quote, streamed=streamed, on_progress=on_progress)
        except MeteredOpenAIFailure as error:
            await self._settle(operation_id, error.usage, error.elapsed_ms, error.reason)
            raise
        except SynixProviderFailure as error:
            await self._uncertain(operation_id, error.reason)
            raise
        except EvaluationAdmissionError:
            await self._uncertain(operation_id, None)
            raise
        await self._settle(operation_id, result.usage, result.elapsed_ms, None)
        return result
