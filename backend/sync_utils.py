import time
from typing import NamedTuple
from uuid import uuid4

from fastapi import HTTPException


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

