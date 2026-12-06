"""Derived adherence across immutable schedule periods; no persisted counter reset."""
from bisect import bisect_right
from datetime import date, datetime, timedelta
from decimal import Decimal

from backend.habit_history_rules import HabitSchedule, civil_day, day_state, next_period, period_key, period_start, period_state


class AdherenceLimit(ValueError):
    pass


def key_start(key: str, period: str) -> date:
    if period == "weekly":
        year, week = key.split("-W")
        return date.fromisocalendar(int(year), int(week), 1)
    return date.fromisoformat(key + "-01" if period == "monthly" else key)


def adherence(versions, totals: dict, now: datetime, *, limit: int = 10000) -> dict:
    """Count completed schedule-period identities, never convert unlike units.

    Current planning follows effective-date/version precedence. Earned periods
    under superseded rules remain completed until their own sessions are undone.
    They preserve continuity over their original civil interval; they never add
    quantity to a newer rule. Exempt/open periods add no completion and no break.
    """
    configs = {row.id: HabitSchedule.model_validate_json(row.configuration) for row in versions}
    rules = {row.id: row for row in versions}
    by_date = {}
    for row in versions:
        existing = by_date.get(row.effective_from)
        if existing is None or row.version > existing.version:
            by_date[row.effective_from] = row
    ordered = sorted(by_date.values(), key=lambda row: row.effective_from)
    assessments, events, earned = {}, {}, []
    if len(totals) > limit:
        raise AdherenceLimit("Extensive adherence history exceeds this calculation's bound.")

    # Retain each actually earned historical period, including superseded rules.
    for (identity, key), (amount, _count) in totals.items():
        config, rule = configs[identity], rules[identity]
        start = key_start(key, config.period)
        end = next_period(start, config.period) - timedelta(days=1)
        as_of = civil_day(now, config)
        if amount >= config.target and start <= as_of:
            left, right = max(start, rule.effective_from), min(end, as_of)
            if left <= right:
                earned.append((left, right))
                events[(identity, key)] = (right, "completed", rule.version)
    merged = []
    for left, right in sorted(earned):
        if merged and left <= merged[-1][1] + timedelta(days=1):
            merged[-1] = (merged[-1][0], max(right, merged[-1][1]))
        else:
            merged.append((left, right))
    starts = [left for left, _right in merged]

    def covered(day):
        index = bisect_right(starts, day) - 1
        return index >= 0 and day <= merged[index][1]

    for index, rule in enumerate(ordered):
        config = configs[rule.id]
        as_of = civil_day(now, config)
        until = min(as_of, ordered[index + 1].effective_from - timedelta(days=1)) if index + 1 < len(ordered) else as_of
        first = rule.effective_from
        if until < first:
            continue
        start = period_start(first, config.period)
        while start <= until:
            key = period_key(start, config.period)
            end = next_period(start, config.period) - timedelta(days=1)
            left, right = max(start, first), min(end, until)
            amount, _count = totals.get((rule.id, key), (Decimal(0), 0))
            scheduled = [left + timedelta(days=i) for i in range((right - left).days + 1)
                         if day_state(left + timedelta(days=i), config) == "scheduled"]
            state = period_state(start, config, amount, as_of, effective_from=first,
                retired_from=ordered[index + 1].effective_from if index + 1 < len(ordered) else None)
            if state != "completed" and scheduled and all(covered(day) for day in scheduled):
                state = "retained_earned"
            assessments[(rule.id, key)] = state
            events.setdefault((rule.id, key), (right, state, rule.version))
            if len(events) > limit:
                raise AdherenceLimit("Extensive adherence history exceeds this calculation's bound.")
            start = next_period(start, config.period)

    current = longest = completed = 0
    by_version = {row.id: {"schedule_id": str(row.id), "version": row.version, "period": configs[row.id].period,
        "timezone": configs[row.id].timezone, "completed_periods": 0} for row in versions}
    for (identity, _key), (_end, state, _version) in sorted(events.items(), key=lambda item: (item[1][0], item[1][2], item[0][1])):
        if state == "completed":
            current += 1
            completed += 1
            longest = max(longest, current)
            by_version[identity]["completed_periods"] += 1
        elif state == "missed":
            current = 0
    return {
        "state": "available",
        "current_streak": current, "longest_streak": longest, "completed_periods": completed,
        "assessed_periods": len(events), "from": min((row.effective_from for row in versions), default=None),
        "as_of": now.isoformat(), "versions": list(by_version.values()),
        "scope": "Completed versioned schedule periods, not interchangeable days or units. Rest, grace, pause, unscheduled, open and retired partial periods do not break or add to the run. Earned superseded periods preserve continuity over their original dates; undo recomputes them. Legacy counters remain separate because their rule history is unknown.",
    }
