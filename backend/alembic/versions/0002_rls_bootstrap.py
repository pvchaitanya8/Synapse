"""RLS bootstrap — policies + role separation.

Revision ID: 0002_rls_bootstrap
Revises: 72f120a30a67
Create Date: 2026-04-20
"""
from pathlib import Path

from alembic import op
import sqlalchemy as sa

# revision identifiers, used by Alembic.
revision = "0002_rls_bootstrap"
down_revision = "72f120a30a67"
branch_labels = None
depends_on = None

SQL_DIR = Path(__file__).resolve().parents[2] / "sql"


def upgrade() -> None:
    """Apply RLS policies and role separation (idempotent)."""
    rls_sql = (SQL_DIR / "rls_policies.sql").read_text(encoding="utf-8")
    role_sql = (SQL_DIR / "role_separation.sql").read_text(encoding="utf-8")

    # Execute RLS policies (DROP IF EXISTS makes re-runs safe)
    for statement in _split_sql(rls_sql):
        op.execute(statement)

    # Role separation is optional in local/CI databases. Use savepoints so a
    # failed CREATE ROLE/GRANT does not poison Alembic's migration transaction.
    bind = op.get_bind()
    for statement in _split_sql(role_sql):
        savepoint = bind.begin_nested()
        try:
            bind.execute(sa.text(statement))
        except Exception:
            savepoint.rollback()
        else:
            savepoint.commit()


def downgrade() -> None:
    """Remove all RLS policies (does NOT drop the synapse_api role)."""
    tables = [
        "vault", "user_session", "push_token", "capture_item",
        "folder", "page", "canvas", "quest_collection", "quest",
        "calendar_event", "time_block", "tag", "knowledge_graph_edge",
        "block", "page_version", "canvas_node", "canvas_edge",
        "quest_subtask", "quest_reminder", "calendar_event_reminder",
        "entity_tag",
    ]
    for table in tables:
        op.execute(f"DROP POLICY IF EXISTS user_isolation_{table} ON {table}")
        op.execute(f"ALTER TABLE {table} DISABLE ROW LEVEL SECURITY")

    op.execute("DROP FUNCTION IF EXISTS synapse_current_user_id()")


def _split_sql(sql: str) -> list[str]:
    """Split a SQL script into individual statements, handling $$ blocks."""
    statements = []
    current = []
    in_dollar_block = False

    for line in sql.splitlines():
        stripped = line.strip()
        # Skip empty lines and comments
        if not stripped or stripped.startswith("--"):
            continue

        current.append(line)

        # Track $$ function bodies
        if "$$" in stripped:
            in_dollar_block = not in_dollar_block

        # Statement boundary: semicolon at end of line, outside $$ block
        if stripped.endswith(";") and not in_dollar_block:
            stmt = "\n".join(current).strip()
            if stmt:
                statements.append(stmt)
            current = []

    # Handle any trailing content
    if current:
        stmt = "\n".join(current).strip()
        if stmt:
            statements.append(stmt)

    return statements
