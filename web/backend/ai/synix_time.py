"""Bounded civil-date anchors for explicitly requested scheduling timezones."""
import re
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError


NAMED_ZONE = re.compile(
    r'(?<![A-Za-z0-9_./+-])(?:(?:[A-Za-z0-9_+-]+/){1,2}[A-Za-z0-9_+-]+|UTC|GMT)(?![A-Za-z0-9_/+-])'
)
MAX_REFERENCE_ZONES = 8


def relative_date_reference(content: str, context: list[dict[str, object]], now: datetime) -> dict[str, object]:
    if now.tzinfo is None or now.utcoffset() is None:
        raise ValueError('AI time references require an aware server instant.')
    instant = now.astimezone(timezone.utc)
    candidates = []
    for item in context:
        window = item.get('window')
        if item.get('kind') == 'calendar_window' and isinstance(window, dict) and isinstance(window.get('timezone'), str):
            candidates.append(window['timezone'])
    candidates.extend(match.group() for match in NAMED_ZONE.finditer(content))
    anchors = []
    seen = set()
    limited = False
    for name in candidates:
        if name in seen or len(name) > 128:
            continue
        seen.add(name)
        try:
            zone = ZoneInfo(name)
        except (ZoneInfoNotFoundError, ValueError):
            continue
        if len(anchors) == MAX_REFERENCE_ZONES:
            limited = True
            continue
        local = instant.astimezone(zone)
        # Civil tomorrow is not an instant plus 24 hours across DST changes.
        anchors.append({'timezone': name, 'local_now': local.isoformat(),
            'today': local.date().isoformat(), 'tomorrow': (local.date() + timedelta(days=1)).isoformat()})
    return {'reference_time_utc': instant.isoformat(), 'date_anchors': anchors, 'timezone_limit_reached': limited}
