import re
import time
from datetime import datetime
from typing import NamedTuple
from uuid import uuid4

from fastapi import HTTPException


BROWSER_HLC_PATTERN = re.compile(r"[0-9]{13}:[0-9]{6}:[^:\s\x00-\x1f\x7f]+")
MAX_CLOCK_DRIFT_MS = 5 * 60 * 1000  # 5 minutes


class HLCTimestamp(NamedTuple):
    ms: int
    counter: int
    node_id: str


def parse_hlc(hlc: str) -> HLCTimestamp:
    """Parse '<13-digit-ms>:<6-digit-counter>:<node_id>' into a comparable NamedTuple."""
    try:
        parts = hlc.split(":", 2)
        if len(parts) != 3:
            raise ValueError(f"Expected 3 parts, got {len(parts)}")
        return HLCTimestamp(ms=int(parts[0]), counter=int(parts[1]), node_id=parts[2])
    except ValueError as exc:
        raise HTTPException(
            status_code=400,
            detail={"error": "INVALID_HLC", "message": f"Invalid HLC format: {hlc}"},
        ) from exc


def hlc_compare(a: str, b: str) -> int:
    """Returns positive if a > b, negative if a < b, 0 if equal.

    Uses HLCTimestamp NamedTuple comparison: ms first, then counter (numeric),
    then node_id (lexicographic). This avoids string-comparison bugs where
    counter '5' > '1000' lexicographically.
    """
    ta, tb = parse_hlc(a), parse_hlc(b)
    if ta < tb:
        return -1
    if ta > tb:
        return 1
    return 0


def generate_server_hlc() -> str:
    time_ms = int(time.time() * 1000)
    # HLC format is "<13-digit-ms>:<6-digit-counter>:<node_id>"; node_id must not contain ":".
    return f"{time_ms:013d}:000000:{uuid4().hex}"


def stamp_sync_record(record, now: datetime) -> None:
    """Advance server-owned projections beyond their current client revision."""
    previous = parse_hlc(record.hlc_timestamp)
    generated = parse_hlc(generate_server_hlc())
    ms = max(previous.ms, generated.ms)
    counter = previous.counter + 1 if ms == previous.ms else 0
    if counter > 999999:
        ms += 1
        counter = 0
    record.hlc_timestamp = f'{ms:013}:{counter:06}:{generated.node_id}'
    record.updated_at = now


def stamp_sync_cohort(records, now: datetime) -> None:
    """Advance one atomic multi-row effect past every touched revision.

    Distinct increasing clocks also survive a global pull cursor with a page
    boundary inside this cohort; assigning one equal clock would lose siblings.
    Callers hold and validate the complete bounded set before changing it.
    """
    rows = list(records)
    if not rows:
        return
    generated = parse_hlc(generate_server_hlc())
    previous = max([generated, *(parse_hlc(row.hlc_timestamp) for row in rows)])
    ms, counter = previous.ms, previous.counter
    for row in rows:
        counter += 1
        if counter > 999999:
            ms += 1
            counter = 0
        row.hlc_timestamp = f'{ms:013}:{counter:06}:{generated.node_id}'
        row.updated_at = now


def validate_browser_hlc(hlc: str) -> None:
    """Require the current Web wire format when accepting a new revision."""
    if len(hlc) > 128 or BROWSER_HLC_PATTERN.fullmatch(hlc) is None:
        raise HTTPException(400, "The browser revision format is invalid. Review the retained change.")


def validate_hlc_drift(incoming_hlc: str, server_time_ms: int) -> None:
    client_time = parse_hlc(incoming_hlc)[0]
    drift_ms = client_time - server_time_ms
    if drift_ms > MAX_CLOCK_DRIFT_MS:
        raise HTTPException(
            status_code=400,
            detail={
                "error": "CLOCK_DRIFT",
                "message": "Client clock is too far ahead of server time.",
                "server_time_ms": server_time_ms,
                "client_time_ms": client_time,
                "max_drift_ms": MAX_CLOCK_DRIFT_MS,
            },
        )

