"""Repair malformed/duplicate Quest ranks while preserving each list's order."""
from collections import defaultdict
from datetime import datetime, timezone
import re
from types import SimpleNamespace

from alembic import context, op
from py_lexorank import LexoRank, LexoRankKey
import sqlalchemy as sa

from backend.sync_utils import hlc_compare, stamp_sync_record


revision = "0026_quest_ordering_repair"
down_revision = "0025_synix_review_actions"
branch_labels = None
depends_on = None


def _valid_rank(value):
    # Freeze this migration's format; do not depend on future application validation.
    if not isinstance(value, str) or len(value) > 256 or not re.fullmatch(r"0\|[0-9a-z]{6}:[0-9a-z]*", value, re.ASCII):
        return False
    try:
        return str(LexoRank.parse(value)) == value and "0|000000:" < value < "0|zzzzzz:"
    except (ValueError, TypeError, IndexError):
        return False


def upgrade() -> None:
    if context.is_offline_mode():
        raise RuntimeError("Quest ordering repair requires an online migration to preserve existing list order.")
    bind = op.get_bind()
    # Block concurrent writes/row-lock workflows before examining any rank. Never disable RLS.
    bind.execute(sa.text("SET LOCAL lock_timeout = '15s'"))
    bind.execute(sa.text("LOCK TABLE quest_collection, quest, quest_subtask IN EXCLUSIVE MODE"))
    previous_context = bind.execute(sa.text("SELECT current_setting('app.current_user_id', true)")).scalar()
    now = datetime.now(timezone.utc).replace(tzinfo=None)
    try:
        for user_id in bind.execute(sa.text('SELECT id FROM "user" ORDER BY id')).scalars().all():
            bind.execute(sa.text("SELECT set_config('app.current_user_id', :user, true)"), {"user": str(user_id)})
            for table, scope, ownership in (
                ("quest_collection", "t.vault_id", "JOIN vault v ON v.id = t.vault_id"),
                ("quest", "t.vault_id, t.collection_id", "JOIN vault v ON v.id = t.vault_id"),
                ("quest_subtask", "t.quest_id", "JOIN quest q ON q.id = t.quest_id JOIN vault v ON v.id = q.vault_id"),
            ):
                rows = bind.execute(sa.text(f"""SELECT t.id, {scope}, t.ordering_index, t.hlc_timestamp
                    FROM {table} t {ownership} WHERE v.user_id = :user
                    ORDER BY {scope}, t.ordering_index, t.created_at, t.id"""), {"user": user_id}).mappings().all()
                groups = defaultdict(list)
                for row in rows:
                    key = tuple(row[field.strip().removeprefix("t.")] for field in scope.split(","))
                    groups[key].append(row)
                for records in groups.values():
                    ranks = [row["ordering_index"] for row in records]
                    if all(_valid_rank(rank) for rank in ranks) and len(set(ranks)) == len(ranks):
                        continue
                    newest = records[0]["hlc_timestamp"]
                    for row in records[1:]:
                        if hlc_compare(row["hlc_timestamp"], newest) > 0:
                            newest = row["hlc_timestamp"]
                    clock = SimpleNamespace(hlc_timestamp=newest, updated_at=now)
                    rank = LexoRankKey.init_for_empty_list()
                    for row in records:
                        if row["ordering_index"] != rank:
                            stamp_sync_record(clock, now)
                            bind.execute(sa.text(f"""UPDATE {table} SET ordering_index = :rank,
                                hlc_timestamp = :hlc, updated_at = :now WHERE id = :id"""),
                                {"rank": rank, "hlc": clock.hlc_timestamp, "now": now, "id": row["id"]})
                        rank = LexoRankKey.insert_after(rank)
    finally:
        bind.execute(sa.text("SELECT set_config('app.current_user_id', :user, true)"), {"user": previous_context or ""})


def downgrade() -> None:
    # A downgrade must not resurrect corrupt ordering or rewind synchronized revisions.
    pass
