from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from pydantic import BaseModel, ValidationError


@dataclass
class LocalLLMValidationError(Exception):
    """Raised when local LLM output fails schema validation after retries."""

    message: str
    attempts: int
    errors: list[str]

    def __str__(self) -> str:
        return f"{self.message} (attempts={self.attempts})"


def _mock_local_llm_json_response(prompt: str, temperature: float) -> dict[str, Any]:
    """
    Mock local model output used by call_local_llm().

    This intentionally returns invalid JSON payload on the first attempt,
    then emits a corrected payload when validation feedback is appended.
    """
    if "ValidationError:" not in prompt:
        return {"invalid": True, "temperature_used": temperature}
    return {"result": "ok", "temperature_used": temperature}


def call_local_llm(prompt: str, schema: type[BaseModel]) -> BaseModel:
    """
    Run local LLM with Instructor-style validation and self-healing retries.

    - max attempts: 3
    - validation failure feedback: appended to prompt
    - temperature: reduced every retry, floor at 0.1
    """
    from backend.config import settings

    if not settings.llm_mock_enabled:
        raise LocalLLMValidationError(
            message="Local LLM not configured. Set LLM_MOCK_ENABLED=true for dev mode.",
            attempts=0,
            errors=["Production mode requires a real LLM endpoint"],
        )

    working_prompt = prompt
    validation_errors: list[str] = []

    for attempt in range(1, 4):
        temperature = max(0.1, 0.7 - ((attempt - 1) * 0.2))
        raw_output = _mock_local_llm_json_response(working_prompt, temperature)

        try:
            return schema.model_validate(raw_output)
        except ValidationError as exc:
            validation_message = str(exc)
            validation_errors.append(validation_message)
            if attempt == 3:
                break

            working_prompt = (
                f"{working_prompt}\n\n"
                "ValidationError: The previous JSON response did not match the required schema.\n"
                f"{validation_message}\n"
                "Return valid JSON only."
            )

    raise LocalLLMValidationError(
        message="LLM output failed validation after 3 attempts",
        attempts=3,
        errors=validation_errors,
    )
