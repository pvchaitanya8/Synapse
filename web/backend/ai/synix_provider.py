"""Server-side inference boundary. The caller owns grants, consent and publication."""

import json
from collections.abc import Callable
from dataclasses import dataclass
from typing import Literal, Protocol, runtime_checkable

from backend.ai.synix_contract import SmartMemoProviderResponse, SynixProviderResponse


MAX_INPUT_BYTES = 96_000


@dataclass(frozen=True, slots=True, kw_only=True)
class SynixInference:
    instructions: str
    context_json: str
    max_output_tokens: int
    purpose: Literal["general", "smart_memo"] = "general"


ProviderFailureReason = Literal["refused", "timeout", "rate_limited", "unavailable", "invalid_response"]


class SynixProviderFailure(Exception):
    def __init__(self, reason: ProviderFailureReason):
        super().__init__(reason)
        self.reason = reason


class SynixProvider(Protocol):
    async def generate(self, inference: SynixInference) -> SynixProviderResponse | SmartMemoProviderResponse: ...


ProviderProgress = Literal["accepted", "generating"]
ProgressObserver = Callable[[ProviderProgress], None]


@runtime_checkable
class StreamingSynixProvider(SynixProvider, Protocol):
    async def generate_with_progress(
        self, inference: SynixInference, progress: ProgressObserver | None,
    ) -> SynixProviderResponse | SmartMemoProviderResponse: ...


def provider_json(value: str | bytes) -> object:
    """Keep duplicate fields and non-finite values from traversing provider wire formats."""
    def reject_constant(_value: str) -> None:
        raise ValueError("Non-finite JSON field")

    def unique_fields(entries: list[tuple[str, object]]) -> dict[str, object]:
        result: dict[str, object] = {}
        for name, field in entries:
            if name in result:
                raise ValueError("Duplicate JSON field")
            result[name] = field
        return result

    return json.loads(value, object_pairs_hook=unique_fields, parse_constant=reject_constant)
