"""Versioned civil-period rules. No clock mutation, external requests or implicit awards."""
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from typing import Annotated, Literal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError, available_timezones

from dateutil.tz import gettz
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator


class HabitException(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: Literal["rest", "grace", "pause"]
    start: date
    end: date

    @model_validator(mode="after")
    def interval(self):
        if self.end < self.start or (self.end - self.start).days > 366:
            raise ValueError("Choose an explicit rest, grace or pause interval of at most one year.")
        return self


class HabitSchedule(BaseModel):
    model_config = ConfigDict(extra="forbid")
    period: Literal["daily", "weekly", "monthly"]
    timezone: str = Field(min_length=1, max_length=100)
    unit: Literal["sessions", "quantity", "minutes"] = "sessions"
    unit_label: str = Field(default="sessions", min_length=1, max_length=40)
    target: Decimal = Field(default=Decimal("1"), gt=0, le=1000000000, decimal_places=6, max_digits=16)
    weekdays: list[Annotated[int, Field(strict=True, ge=0, le=6)]] = Field(min_length=1, max_length=7)
    exceptions: list[HabitException] = Field(default_factory=list, max_length=1000)

    @model_validator(mode="after")
    def validate_schedule(self):
        if self.timezone not in available_timezones() | {"UTC", "GMT"}:
            raise ValueError("Choose an IANA schedule timezone.")
        if len(set(self.weekdays)) != len(self.weekdays) or any(type(day) is not int or not 0 <= day <= 6 for day in self.weekdays):
            raise ValueError("Choose distinct scheduled weekdays from Monday to Sunday.")
        if self.unit == "sessions" and self.target != self.target.to_integral_value():
            raise ValueError("A session target must be a positive whole number.")
        if not self.unit_label.strip():
            raise ValueError("Name the quantity unit.")
        intervals = sorted(self.exceptions, key=lambda item: item.start)
        if any(left.end >= right.start for left, right in zip(intervals, intervals[1:])):
            raise ValueError("Rest, grace and pause intervals cannot overlap.")
        return self

    @field_validator("target", mode="before")
    @classmethod
    def numeric_target(cls, value):
        if isinstance(value, bool):
            raise ValueError("Enter a positive numeric target.")
        return value


def zone(name: str):
    try:
        return ZoneInfo(name)
    except ZoneInfoNotFoundError:
        value = gettz(name)
        if value is None:
            raise ValueError("Schedule timezone is unavailable.")
        return value


def civil_day(instant: datetime, configuration: HabitSchedule) -> date:
    if instant.tzinfo is None:
        instant = instant.replace(tzinfo=timezone.utc)
    return instant.astimezone(zone(configuration.timezone)).date()


def period_start(day: date, period: str) -> date:
    if period == "weekly":
        return day - timedelta(days=day.weekday())
    if period == "monthly":
        return day.replace(day=1)
    return day


def next_period(day: date, period: str) -> date:
    if period == "weekly":
        return day + timedelta(days=7)
    if period == "monthly":
        return date(day.year + (day.month == 12), day.month % 12 + 1, 1)
    return day + timedelta(days=1)


def period_key(day: date, period: str) -> str:
    if period == "weekly":
        year, week, _ = day.isocalendar()
        return f"{year:04d}-W{week:02d}"
    if period == "monthly":
        return day.strftime("%Y-%m")
    return day.isoformat()


def day_state(day: date, configuration: HabitSchedule) -> str:
    # Explicit pause/rest/grace is inspectable even on an unscheduled weekday.
    for exception in configuration.exceptions:
        if exception.start <= day <= exception.end:
            return exception.kind
    return "scheduled" if day.weekday() in configuration.weekdays else "unscheduled"


def period_state(start: date, configuration: HabitSchedule, amount: Decimal, as_of: date,
                 *, effective_from: date | None = None, retired_from: date | None = None) -> str:
    if amount >= configuration.target:
        return "completed"
    end = next_period(start, configuration.period)
    left, right = max(start, effective_from or start), min(end, retired_from or end)
    if left >= right:
        return "retired_open"
    if as_of < left:
        return "upcoming"
    days = [left + timedelta(days=index) for index in range((right - left).days)]
    states = {day_state(day, configuration) for day in days}
    if "scheduled" not in states:
        # Exemptions preserve continuity but never fabricate a completion/award.
        for state in ("pause", "grace", "rest"):
            if state in states:
                return state
        return "unscheduled"
    if retired_from is not None and retired_from < end and as_of >= retired_from:
        return "retired_open"
    return "in_progress" if start <= as_of < end else "missed" if as_of >= end else "upcoming"
