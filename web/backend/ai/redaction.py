from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from langchain_core.callbacks.base import BaseCallbackHandler


def _safe_model_copy(model: Any, update: dict[str, Any]) -> Any:
    """Clone Pydantic-backed LangChain models without in-place mutation."""
    if hasattr(model, "model_copy"):
        return model.model_copy(update=update)
    if hasattr(model, "copy"):
        return model.copy(update=update)
    return model


class SynapseRedactionHandler(BaseCallbackHandler):
    """Redact vault block content from callback payloads before tracing."""

    def __init__(self, block_content_map: Mapping[str, str]) -> None:
        self.block_content_map = dict(block_content_map)

    def _redact_text(self, text: str | None) -> str:
        if not text:
            return ""

        redacted = text
        for block_id, raw_content in self.block_content_map.items():
            if raw_content:
                redacted = redacted.replace(
                    raw_content, f"[REDACTED_QUOTE:{block_id}]"
                )
        return redacted

    def on_llm_start(
        self,
        serialized: dict[str, Any],
        prompts: list[str],
        **kwargs: Any,
    ) -> None:
        redacted_prompts = [self._redact_text(prompt) for prompt in prompts]

        # Mutate the prompt list in place so downstream tracers see redacted text.
        prompts[:] = redacted_prompts

    def on_llm_end(self, response: Any, **kwargs: Any) -> Any:
        if not hasattr(response, "generations"):
            return response

        redacted_generations: list[list[Any]] = []
        for generation_list in response.generations:
            redacted_generation_list: list[Any] = []
            for generation in generation_list:
                update_dict: dict[str, Any] = {}

                if hasattr(generation, "text"):
                    redacted_text = self._redact_text(getattr(generation, "text"))
                    update_dict["text"] = redacted_text

                if hasattr(generation, "message") and hasattr(
                    generation.message, "content"
                ):
                    redacted_content = self._redact_text(generation.message.content)
                    redacted_message = _safe_model_copy(
                        generation.message, {"content": redacted_content}
                    )
                    update_dict["message"] = redacted_message

                if update_dict:
                    redacted_generation_list.append(
                        _safe_model_copy(generation, update_dict)
                    )
                else:
                    redacted_generation_list.append(generation)
            redacted_generations.append(redacted_generation_list)

        # NOTE: In-place assignment of the list is required because LangChain callbacks do not propagate return values from on_llm_end. Individual generation objects are safely copied via model_copy()—only the top-level list reference is swapped to enforce LangSmith redaction.
        response.generations = redacted_generations
        return response
