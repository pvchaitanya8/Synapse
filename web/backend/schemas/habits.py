from pydantic import BaseModel


class CreateHabitRequest(BaseModel):
    name: str
    icon_emoji: str | None = None
    vault_id: str | None = None
    target_frequency: str = "daily"
    target_count: int = 1
    recurrence_rule: str | None = None
    timezone: str = "UTC"
    color: str = "#0044FF"


class UpdateHabitRequest(BaseModel):
    name: str | None = None
    icon_emoji: str | None = None
    target_frequency: str | None = None
    target_count: int | None = None
    recurrence_rule: str | None = None
    timezone: str | None = None
    color: str | None = None


class CompleteHabitRequest(BaseModel):
    completed_at: str | None = None
    timezone: str | None = None


class HabitResponse(BaseModel):
    id: str
    user_id: str
    vault_id: str | None
    name: str
    icon_emoji: str | None
    target_frequency: str
    target_count: int
    recurrence_rule: str | None
    timezone: str
    current_streak: int
    longest_streak: int
    total_completions: int
    color: str
    hlc_timestamp: str
    is_deleted: bool
    created_at: str
    updated_at: str
    history_version: int = 1


class HabitCompletionResponse(BaseModel):
    id: str
    habit_id: str
    user_id: str
    completed_date: str
    completed_at: str
    timezone: str
    period_key: str
    hlc_timestamp: str
    is_deleted: bool
    created_at: str
    updated_at: str


class StreakResponse(BaseModel):
    habit_id: str
    current_streak: int
    longest_streak: int
    total_completions: int
    last_completed_date: str | None
    timezone: str
