"""Build safe timestamp expressions over retained ISO-8601 scheduling values."""

from sqlalchemy import DateTime, and_, case, cast, func

AWARE_TIMESTAMP = (
    r"^[0-9]{4}-[0-9]{2}-[0-9]{2}[Tt ]([01][0-9]|2[0-3]):[0-5][0-9]"
    r"(:[0-5][0-9]([.,][0-9]{1,9})?)?([Zz]|[+-][0-9]{2}(:?[0-9]{2})?)$"
)


def stored_aware_timestamp(raw):
    # Avoid PostgreSQL rounding a retained sub-microsecond value across a day boundary.
    normalized = func.regexp_replace(func.replace(raw, ",", "."), r"(\.[0-9]{6})[0-9]+", r"\1")
    return case((and_(raw.op("~")(AWARE_TIMESTAMP), func.pg_input_is_valid(normalized, "timestamp with time zone")),
                 cast(normalized, DateTime(timezone=True))))
