from typing import Literal

from pydantic import BaseModel, Field


class CreateQuestCollectionRequest(BaseModel):
    name: str
    icon_emoji: str | None = None
    color: str | None = None


class UpdateQuestCollectionRequest(BaseModel):
    name: str | None = None
    icon_emoji: str | None = None
    color: str | None = None
    ordering_index: str | None = None


class CreateQuestRequest(BaseModel):
    title: str
    description: str | None = None
    status: str = "todo"
    priority: str = "none"
    start_date: str | None = None
    due_date: str | None = None
    category: str | None = None
    icon_emoji: str | None = None
    my_day_date: str | None = None
    estimate_minutes: int | None = None
    energy_level: str | None = None
    collection_id: str | None = None
    is_starred: bool = False
    rrule: str | None = None


class UpdateQuestRequest(BaseModel):
    title: str | None = None
    description: str | None = None
    status: str | None = None
    priority: str | None = None
    start_date: str | None = None
    due_date: str | None = None
    category: str | None = None
    icon_emoji: str | None = None
    my_day_date: str | None = None
    estimate_minutes: int | None = None
    energy_level: str | None = None
    collection_id: str | None = None
    ordering_index: str | None = None
    is_pinned: bool | None = None
    is_starred: bool | None = None
    rrule: str | None = None
    exclude_from_ai: bool | None = None


class CreateQuestSubtaskRequest(BaseModel):
    title: str


class UpdateQuestSubtaskRequest(BaseModel):
    title: str | None = None
    is_completed: bool | None = None
    ordering_index: str | None = None


class CreateQuestReminderRequest(BaseModel):
    remind_at: str
    reminder_type: str = "notification"


class UpdateQuestReminderRequest(BaseModel):
    remind_at: str | None = None
    reminder_type: str | None = None


class QuestCollectionResponse(BaseModel):
    id: str
    vault_id: str
    name: str
    icon_emoji: str | None = None
    color: str | None = None
    ordering_index: str
    hlc_timestamp: str
    is_deleted: bool
    created_at: str
    updated_at: str


class QuestResponse(BaseModel):
    id: str
    vault_id: str
    collection_id: str | None = None
    title: str
    description: str | None = None
    status: str
    priority: str
    start_date: str | None = None
    due_date: str | None = None
    category: str | None = None
    icon_emoji: str | None = None
    my_day_date: str | None = None
    estimate_minutes: int | None = None
    energy_level: str | None = None
    completed_at: str | None = None
    ordering_index: str
    is_pinned: bool
    is_starred: bool
    rrule: str | None = None
    exclude_from_ai: bool
    hlc_timestamp: str
    is_deleted: bool
    created_at: str
    updated_at: str


class QuestSubtaskResponse(BaseModel):
    id: str
    quest_id: str
    title: str
    is_completed: bool
    ordering_index: str
    hlc_timestamp: str
    is_deleted: bool
    created_at: str
    updated_at: str


class QuestReminderResponse(BaseModel):
    id: str
    quest_id: str
    remind_at: str
    reminder_type: str
    is_triggered: bool
    hlc_timestamp: str
    is_deleted: bool
    created_at: str
    updated_at: str


class QuestWithDetailsResponse(BaseModel):
    quest: QuestResponse
    subtasks: list[QuestSubtaskResponse]
    reminders: list[QuestReminderResponse]


class QuestAiProposalRequest(BaseModel):
    intent: str = Field(max_length=50)
    vault_id: str | None = None
    quest_id: str | None = None
    text: str | None = Field(default=None, max_length=8000)
    mode: Literal["ai", "rules"] = "ai"
    timezone: str = Field(default="UTC", max_length=100)


class QuestAiProposalAction(BaseModel):
    type: str
    label: str
    rationale: str
    confidence: float
    payload: dict[str, object | None]


class QuestAiProposalResponse(BaseModel):
    summary: str
    actions: list[QuestAiProposalAction]
    source: Literal["gemini", "rules", "mock", "none"] = "rules"
    model: str | None = None
