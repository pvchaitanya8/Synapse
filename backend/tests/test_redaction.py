from __future__ import annotations

from dataclasses import dataclass

from backend.ai.redaction import SynapseRedactionHandler


@dataclass(frozen=True)
class FakeMessage:
    content: str

    def model_copy(self, update: dict[str, str]) -> "FakeMessage":
        return FakeMessage(content=update.get("content", self.content))


@dataclass(frozen=True)
class FakeGeneration:
    text: str
    message: FakeMessage

    def model_copy(self, update: dict[str, object]) -> "FakeGeneration":
        return FakeGeneration(
            text=update.get("text", self.text),  # type: ignore[arg-type]
            message=update.get("message", self.message),  # type: ignore[arg-type]
        )


@dataclass
class FakeResponse:
    generations: list[list[FakeGeneration]]


def test_synapse_redaction_handler_removes_raw_vault_content() -> None:
    sensitive_text = "Patient diagnosis: private vault note."
    block_id = "block_abc123"
    handler = SynapseRedactionHandler({block_id: sensitive_text})

    prompts = [f"Summarize this context: {sensitive_text}"]
    handler.on_llm_start(serialized={}, prompts=prompts)

    assert sensitive_text not in prompts[0]
    assert "[REDACTED_QUOTE:block_abc123]" in prompts[0]

    original_generation = FakeGeneration(
        text=f"Quoted content: {sensitive_text}",
        message=FakeMessage(content=f"Message quote: {sensitive_text}"),
    )
    response = FakeResponse(generations=[[original_generation]])

    handler.on_llm_end(response)

    redacted_generation = response.generations[0][0]
    assert redacted_generation is not original_generation
    assert sensitive_text not in redacted_generation.text
    assert sensitive_text not in redacted_generation.message.content
    assert "[REDACTED_QUOTE:block_abc123]" in redacted_generation.text
    assert "[REDACTED_QUOTE:block_abc123]" in redacted_generation.message.content
    assert original_generation.text == f"Quoted content: {sensitive_text}"
    assert original_generation.message.content == f"Message quote: {sensitive_text}"
