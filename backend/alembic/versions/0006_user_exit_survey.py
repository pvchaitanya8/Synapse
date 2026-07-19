"""Add user_exit_survey table

Revision ID: 0006_user_exit_survey
Revises: 0005_phase16a2_synix_tables
Create Date: 2026-04-27

"""
from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision = '0006_user_exit_survey'
down_revision = '0005_phase16a2_synix_tables'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        'user_exit_survey',
        sa.Column('id', sa.Uuid(), nullable=False),
        sa.Column('user_id', sa.Uuid(), nullable=False),
        sa.Column('reason', sa.String(), nullable=False),
        sa.Column('elaboration', sa.String(), nullable=False, server_default=""),
        sa.Column('submitted_at', sa.DateTime(), nullable=False, server_default=sa.func.now()),
        sa.ForeignKeyConstraint(['user_id'], ['user.id'], ),
        sa.PrimaryKeyConstraint('id')
    )
    op.create_index(op.f('ix_user_exit_survey_user_id'), 'user_exit_survey', ['user_id'], unique=False)

    # RLS — one statement per op.execute (asyncpg rejects multi-statement strings)
    op.execute("ALTER TABLE user_exit_survey ENABLE ROW LEVEL SECURITY")
    op.execute(
        """
        CREATE POLICY user_exit_survey_user_isolation ON user_exit_survey
            USING (user_id = current_setting('app.current_user_id')::uuid)
        """
    )


def downgrade() -> None:
    op.execute("DROP POLICY IF EXISTS user_exit_survey_user_isolation ON user_exit_survey;")
    op.drop_index(op.f('ix_user_exit_survey_user_id'), table_name='user_exit_survey')
    op.drop_table('user_exit_survey')
