"""Fixed OpenAI wire fixture for the owned Synix browser journey."""
import asyncio
import json
from collections.abc import AsyncIterator

import httpx
from fastapi import FastAPI

from backend.ai.openai_responses import SimulatedOpenAIResponses, SimulatedStreamingOpenAIResponses
from backend.api.v1.synix_connected import connected_provider


class FixtureResponsesEvents(httpx.AsyncByteStream):
    def __init__(self, model: str, result: dict, *, held: bool):
        self.model = model
        self.result = result
        self.held = held

    async def __aiter__(self) -> AsyncIterator[bytes]:
        identity = {"object": "response", "id": "synthetic-foreground-responses", "model": self.model}

        def frame(kind: str, number: int, **detail) -> bytes:
            payload = {"type": kind, "sequence_number": number, **detail}
            return f"event: {kind}\ndata: {json.dumps(payload)}\n\n".encode()

        yield frame("response.created", 0, response={**identity, "status": "in_progress"})
        yield frame("response.output_text.delta", 1, delta="PROVISIONAL-FIXTURE-TEXT")
        if self.held:
            await asyncio.sleep(8)
        yield frame("response.completed", 2, response={**identity, **self.result})


def install_synthetic_synix(app: FastAPI, *, streaming: bool = False) -> None:
    def respond(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        data = json.loads(body["input"][0]["content"][0]["text"])
        if (body["store"] or body["background"] or body["stream"] is not streaming or body["tools"]
                or not data.get("numbered_sources")):
            return httpx.Response(422)
        result = {"answer": "The controlled alignment observation appears in the selected source [1].",
                  "steps": [], "review_actions": []}
        if "original Smart Memo" in body["instructions"]:
            result["review_actions"] = [
                {"type": "create_page", "label": "Bench Page", "rationale": "Retain the original observation.",
                 "confidence": 0.9, "payload": {"title": "Bench reading", "body": "Calibrate the lens."}},
                {"type": "create_quest", "label": "Check the lens", "rationale": "Track the follow-up.",
                 "confidence": 0.9, "payload": {"title": "Check the lens", "priority": "medium"}},
                {"type": "create_calendar_event", "label": "Lens follow-up", "rationale": "Review the scheduled time.",
                 "confidence": 0.9, "payload": {"title": "Lens follow-up",
                     "start_time": "2030-05-04T14:00:00Z", "end_time": "2030-05-04T14:30:00Z"}},
            ]
        elif "create_quest review proposals" in body["instructions"]:
            result["review_actions"] = [
                {"type": "create_quest", "label": "Inspect reference", "rationale": "Verify the source reading.",
                 "confidence": 0.9, "payload": {"title": "Inspect the lens", "priority": "medium"}},
                {"type": "create_quest", "label": "Check alignment", "rationale": "Record a separate follow-up.",
                 "confidence": 0.9, "payload": {"title": "Check alignment"}},
            ]
        elif "create_time_block review proposals" in body["instructions"]:
            assert data["window"]["start_time"].startswith("2030-05-04")
            assert [event["title"] for event in data["numbered_sources"]] == ["Mirror calibration session"]
            result = {"answer": "Use the calibration session [1] as context.", "steps": [], "review_actions": [
                {"type": "create_time_block", "label": label, "rationale": "Follow up on calibration.",
                 "confidence": 0.9, "payload": {"title": label,
                     "start_time": f"2030-05-04T{hour}:00:00Z", "end_time": f"2030-05-04T{hour}:30:00Z"}}
                for label, hour in (("Draft inspection", "14"), ("Draft follow-up", "16"))
            ]}
        answer = {"object": "response", "status": "completed", "output": [{
            "type": "message", "role": "assistant", "status": "completed",
            "content": [{"type": "output_text", "text": json.dumps(result)}],
        }]}
        if streaming:
            return httpx.Response(200, headers={"Content-Type": "text/event-stream"},
                                  stream=FixtureResponsesEvents(body["model"], answer,
                                      held=data["question"] == "Hold the streamed alignment observation."))
        return httpx.Response(200, json=answer)

    provider = SimulatedStreamingOpenAIResponses if streaming else SimulatedOpenAIResponses
    adapter = provider(model="synix-browser-protocol-fixture", transport=httpx.MockTransport(respond))
    app.dependency_overrides[connected_provider] = lambda: adapter
