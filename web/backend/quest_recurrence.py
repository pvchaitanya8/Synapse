"""Quest UTC recurrence, including the existing rolling month-end clamp policy."""
import re
from calendar import monthrange
from datetime import datetime, timezone

from dateutil.rrule import DAILY, MONTHLY, WEEKLY, FR, MO, SA, SU, TH, TU, WE, rrule

KEYS = ('FREQ', 'INTERVAL', 'BYDAY', 'COUNT', 'UNTIL')
WEEKDAYS = {'MO': MO, 'TU': TU, 'WE': WE, 'TH': TH, 'FR': FR, 'SA': SA, 'SU': SU}
FREQUENCIES = {'DAILY': DAILY, 'WEEKLY': WEEKLY, 'MONTHLY': MONTHLY}


def parse_rule(value: str) -> dict[str, str]:
    if not isinstance(value, str):
        raise ValueError('Recurrence must be an RRULE string.')
    normalized = value.strip().upper()
    if normalized.startswith('RRULE:'):
        normalized = normalized[6:]
    parts = {}
    for segment in normalized.split(';'):
        pair = segment.split('=')
        if len(pair) != 2 or pair[0] not in KEYS or not pair[1] or pair[0] in parts:
            raise ValueError('Invalid or unsupported RRULE segment.')
        parts[pair[0]] = pair[1]
    if parts.get('FREQ') not in FREQUENCIES:
        raise ValueError('RRULE FREQ must be DAILY, WEEKLY, or MONTHLY.')
    for key in ('INTERVAL', 'COUNT'):
        if key in parts and (not re.fullmatch(r'[0-9]+', parts[key]) or not 1 <= int(parts[key]) <= 2**53 - 1):
            raise ValueError(f'RRULE {key} must be a positive safe integer.')
    if 'BYDAY' in parts and any(day not in WEEKDAYS for day in parts['BYDAY'].split(',')):
        raise ValueError('RRULE BYDAY contains an unsupported weekday.')
    if 'UNTIL' in parts:
        if not re.fullmatch(r'[0-9]{8}T[0-9]{6}Z', parts['UNTIL']):
            raise ValueError('RRULE UNTIL must use YYYYMMDDTHHMMSSZ.')
        try:
            datetime.strptime(parts['UNTIL'], '%Y%m%dT%H%M%SZ')
        except ValueError as exc:
            raise ValueError('RRULE UNTIL must be a valid UTC date and time.') from exc
    return parts


def remaining_rule(parts: dict[str, str]) -> str | None:
    parts = dict(parts)
    if 'COUNT' in parts:
        if int(parts['COUNT']) <= 1:
            return None
        parts['COUNT'] = str(int(parts['COUNT']) - 1)
    return ';'.join(f'{key}={parts[key]}' for key in KEYS if key in parts)


def utc_naive(value: datetime) -> datetime:
    return value.astimezone(timezone.utc).replace(tzinfo=None) if value.tzinfo else value


def occurrence_after(origin: datetime, after: datetime, parts: dict[str, str]) -> datetime | None:
    """COUNT includes the original task; repeated reads never restart the series."""
    origin, after = utc_naive(origin), utc_naive(after)
    count = int(parts['COUNT']) if 'COUNT' in parts else None
    until = datetime.strptime(parts['UNTIL'], '%Y%m%dT%H%M%SZ') if 'UNTIL' in parts else None
    if count == 1 or until is not None and after >= until:
        return None
    interval = int(parts.get('INTERVAL', '1'))
    if parts['FREQ'] == 'MONTHLY' and 'BYDAY' not in parts:
        # RRULE owns eligible months/count; mapping retains Synapse's rolling clamp.
        periods = rrule(MONTHLY, dtstart=origin.replace(day=1, microsecond=0),
            interval=interval, bymonthday=1, count=count)
        day = origin.day
        for period in periods:
            day = min(day, monthrange(period.year, period.month)[1])
            candidate = period.replace(day=day, microsecond=origin.microsecond)
            if until is not None and candidate > until:
                return None
            if candidate > after:
                return candidate
        return None
    weekdays = tuple(WEEKDAYS[day] for day in parts['BYDAY'].split(',')) if 'BYDAY' in parts else None
    base = origin.replace(microsecond=0)
    options = dict(freq=FREQUENCIES[parts['FREQ']], dtstart=base, interval=interval,
        byweekday=weekdays, wkst=MO)
    # Even a task outside BYDAY is already occurrence one; do not add an extra COUNT.
    if count is not None and rrule(**options).after(base, inc=True) != base:
        count -= 1
    try:
        candidate = rrule(**options, count=count).after(after.replace(microsecond=0))
    except (OverflowError, ValueError) as exc:
        raise ValueError('This recurrence exceeds the supported date range.') from exc
    if candidate is None:
        return None
    candidate = candidate.replace(microsecond=origin.microsecond)
    return None if until is not None and candidate > until else candidate
