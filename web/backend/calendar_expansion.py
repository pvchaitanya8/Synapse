"""Bound shared recurrence work without changing its counting or DST rules."""
from dataclasses import dataclass


class CalendarExpansionLimit(Exception):
    pass


@dataclass
class CalendarExpansionBudget:
    remaining: int

    def consume(self) -> None:
        if self.remaining <= 0:
            raise CalendarExpansionLimit
        self.remaining -= 1
