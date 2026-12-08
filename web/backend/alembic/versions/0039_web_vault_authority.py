"""Add scoped Cloud Vault membership without granting implicit shared access."""

import sqlalchemy as sa
from alembic import op


revision = "0039_web_vault_authority"
down_revision = "0038_databank_capture_source"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("vault", sa.Column("role_policy_version", sa.Integer(), server_default="10", nullable=False))
    op.alter_column("vault", "role_policy_version", server_default="11")
    op.create_check_constraint("ck_vault_role_policy_version", "vault", "role_policy_version IN (10, 11)")
    op.create_unique_constraint("uq_vault_id_owner", "vault", ["id", "user_id"])
    op.create_table(
        "vault_membership",
        sa.Column("vault_id", sa.Uuid(), primary_key=True),
        sa.Column("user_id", sa.Uuid(), sa.ForeignKey("user.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("owner_id", sa.Uuid(), nullable=False),
        sa.Column("role", sa.String(), nullable=False),
        sa.Column("revision", sa.Integer(), nullable=False),
        sa.Column("revoked", sa.Boolean(), nullable=False),
        sa.ForeignKeyConstraint(
            ["vault_id", "owner_id"], ["vault.id", "vault.user_id"], ondelete="CASCADE",
            name="fk_vault_membership_owner",
        ),
        sa.CheckConstraint("role IN ('editor', 'viewer')", name="ck_vault_membership_role"),
        sa.CheckConstraint("user_id <> owner_id AND revision > 0", name="ck_vault_membership_identity"),
    )
    op.execute("ALTER TABLE vault_membership ENABLE ROW LEVEL SECURITY")
    op.execute("ALTER TABLE vault_membership FORCE ROW LEVEL SECURITY")
    op.execute("""
        CREATE POLICY vault_membership_read ON vault_membership FOR SELECT
        USING (user_id = synapse_current_user_id() OR owner_id = synapse_current_user_id())
    """)
    owner = """
        owner_id = synapse_current_user_id()
        AND EXISTS (
            SELECT 1 FROM vault WHERE id = vault_membership.vault_id
              AND user_id = vault_membership.owner_id AND vault_type = 'cloud' AND NOT is_deleted
        )
    """
    op.execute(f"CREATE POLICY vault_membership_add ON vault_membership FOR INSERT WITH CHECK ({owner})")
    # Members may take a row lock while relying on their grant. Only the
    # verified Vault owner may write a new value to the membership row.
    op.execute(f"""
        CREATE POLICY vault_membership_change ON vault_membership FOR UPDATE
        USING (user_id = synapse_current_user_id() OR ({owner})) WITH CHECK ({owner})
    """)
    op.execute("REVOKE ALL ON vault_membership FROM PUBLIC, synapse_api")
    op.execute("GRANT SELECT, INSERT, UPDATE ON vault_membership TO synapse_api")
    op.execute("""
        CREATE FUNCTION synapse_keep_membership_identity()
        RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
        BEGIN
            IF (OLD.vault_id, OLD.owner_id, OLD.user_id) <> (NEW.vault_id, NEW.owner_id, NEW.user_id)
                OR NEW.revision <> OLD.revision + 1 THEN
                RAISE EXCEPTION 'Membership identity or revision cannot be changed this way' USING ERRCODE = '42501';
            END IF;
            RETURN NEW;
        END
        $$
    """)
    op.execute("""
        CREATE TRIGGER web_keep_membership_identity BEFORE UPDATE ON vault_membership
        FOR EACH ROW EXECUTE FUNCTION synapse_keep_membership_identity()
    """)

    # Policy opt-in is transaction-local and checks the active membership again;
    # existing sync, export and provider paths do not inherit any new rows.
    op.execute("""
        CREATE FUNCTION synapse_web_vault_allows(scope uuid, requested text)
        RETURNS boolean LANGUAGE sql STABLE
        SET search_path = pg_catalog, public
        AS $$
            SELECT scope::text = current_setting('app.web_vault_scope', true) AND EXISTS (
                SELECT 1 FROM public.vault_membership AS grant_row
                WHERE grant_row.vault_id = scope
                  AND grant_row.user_id = public.synapse_current_user_id()
                  AND NOT grant_row.revoked
                  AND (
                      requested = 'read'
                      OR (grant_row.role = 'editor' AND (
                          (requested = 'edit' AND current_setting('app.web_vault_action', true) IN ('edit', 'create'))
                          OR (requested = 'create' AND current_setting('app.web_vault_action', true) = 'create')
                      ))
                  )
            )
        $$
    """)
    op.execute("REVOKE ALL ON FUNCTION synapse_web_vault_allows(uuid, text) FROM PUBLIC")
    op.execute("GRANT EXECUTE ON FUNCTION synapse_web_vault_allows(uuid, text) TO synapse_api")
    op.execute("""
        CREATE POLICY web_member_read_vault ON vault FOR SELECT
        USING (vault_type = 'cloud' AND NOT is_deleted AND synapse_web_vault_allows(id, 'read'))
    """)
    for table in ("folder", "page", "databank_collection"):
        op.execute(f"""
            CREATE POLICY web_member_read_{table} ON {table} FOR SELECT
            USING (NOT is_deleted AND synapse_web_vault_allows(vault_id, 'read')
                AND EXISTS (SELECT 1 FROM vault WHERE id = {table}.vault_id AND NOT is_deleted))
        """)
    op.execute("""
        CREATE POLICY web_member_read_block ON block FOR SELECT
        USING (NOT is_deleted AND EXISTS (
            SELECT 1 FROM page WHERE id = block.page_id AND NOT is_deleted
              AND synapse_web_vault_allows(vault_id, 'read')
        ))
    """)
    op.execute("""
        CREATE POLICY web_member_read_record ON databank_record FOR SELECT
        USING (synapse_web_vault_allows(vault_id, 'read') AND EXISTS (
            SELECT 1 FROM databank_collection WHERE id = databank_record.collection_id AND NOT is_deleted
        ) AND EXISTS (SELECT 1 FROM page WHERE id = databank_record.page_id AND NOT is_deleted))
    """)
    active_collection = """
        EXISTS (SELECT 1 FROM databank_collection WHERE id = databank_record.collection_id AND NOT is_deleted)
        AND EXISTS (SELECT 1 FROM page WHERE id = databank_record.page_id AND NOT is_deleted)
    """
    op.execute(f"""
        CREATE POLICY web_member_create_record ON databank_record FOR INSERT
        WITH CHECK (synapse_web_vault_allows(vault_id, 'create') AND ({active_collection})
            AND EXISTS (SELECT 1 FROM vault WHERE id = databank_record.vault_id AND role_policy_version = 11))
    """)
    op.execute(f"""
        CREATE POLICY web_member_edit_record ON databank_record FOR UPDATE
        USING (synapse_web_vault_allows(vault_id, 'edit') AND ({active_collection}))
        WITH CHECK (synapse_web_vault_allows(vault_id, 'edit') AND ({active_collection}))
    """)
    page_folder = """
        folder_id IS NULL OR EXISTS (
            SELECT 1 FROM folder WHERE id = page.folder_id AND vault_id = page.vault_id AND NOT is_deleted
        )
    """
    op.execute(f"""
        CREATE POLICY web_member_create_page ON page FOR INSERT
        WITH CHECK (NOT is_deleted AND NOT exclude_from_ai AND synapse_web_vault_allows(vault_id, 'create')
            AND ({page_folder}) AND EXISTS (SELECT 1 FROM vault WHERE id = page.vault_id AND role_policy_version = 11))
    """)
    op.execute(f"""
        CREATE POLICY web_member_edit_page ON page FOR UPDATE
        USING (NOT is_deleted AND synapse_web_vault_allows(vault_id, 'read') AND EXISTS (
            SELECT 1 FROM vault WHERE id = page.vault_id AND NOT is_deleted
        ))
        WITH CHECK (NOT is_deleted AND synapse_web_vault_allows(vault_id, 'edit') AND ({page_folder}) AND EXISTS (
            SELECT 1 FROM vault WHERE id = page.vault_id AND NOT is_deleted
        ))
    """)
    op.execute("""
        CREATE POLICY web_member_create_block ON block FOR INSERT
        WITH CHECK (NOT is_deleted AND EXISTS (
            SELECT 1 FROM page
            WHERE page.id = block.page_id AND synapse_web_vault_allows(page.vault_id, 'edit')
              AND NOT page.is_deleted
        ))
    """)
    block_editor = """
        NOT is_deleted AND EXISTS (
            SELECT 1 FROM page WHERE id = block.page_id AND NOT is_deleted AND synapse_web_vault_allows(vault_id, 'edit')
        )
    """
    op.execute(f"CREATE POLICY web_member_edit_block ON block FOR UPDATE USING ({block_editor}) WITH CHECK ({block_editor})")

    op.execute("""
        CREATE FUNCTION synapse_keep_member_content_identity()
        RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
        BEGIN
            IF TG_TABLE_NAME = 'databank_record' THEN
                IF public.synapse_web_vault_allows(OLD.vault_id, 'edit') AND (
                    OLD.page_id <> NEW.page_id OR OLD.vault_id <> NEW.vault_id
                    OR OLD.collection_id <> NEW.collection_id OR OLD.historical_values IS DISTINCT FROM NEW.historical_values
                ) THEN
                    RAISE EXCEPTION 'A member cannot change record identity or history' USING ERRCODE = '42501';
                END IF;
            ELSIF TG_TABLE_NAME = 'page' THEN
                IF public.synapse_web_vault_allows(OLD.vault_id, 'read') AND (
                    OLD.id <> NEW.id OR OLD.vault_id <> NEW.vault_id
                    OR OLD.exclude_from_ai IS DISTINCT FROM NEW.exclude_from_ai
                ) THEN
                    RAISE EXCEPTION 'A member cannot change Page identity or protection' USING ERRCODE = '42501';
                END IF;
            ELSIF EXISTS (
                SELECT 1 FROM public.page
                WHERE id = OLD.page_id AND public.synapse_web_vault_allows(vault_id, 'edit')
            ) AND (OLD.id <> NEW.id OR OLD.page_id <> NEW.page_id) THEN
                RAISE EXCEPTION 'A member cannot change block identity' USING ERRCODE = '42501';
            END IF;
            RETURN NEW;
        END
        $$
    """)
    for table in ("databank_record", "page", "block"):
        op.execute(f"""
            CREATE TRIGGER web_member_keep_identity BEFORE UPDATE ON {table}
            FOR EACH ROW EXECUTE FUNCTION synapse_keep_member_content_identity()
        """)
    op.execute("DROP POLICY databank_capture_read ON databank_capture_source")
    op.execute("DROP POLICY databank_capture_insert ON databank_capture_source")
    op.execute("""
        CREATE POLICY databank_capture_read ON databank_capture_source FOR SELECT
        USING (
            EXISTS (SELECT 1 FROM databank_record WHERE page_id = record_id)
            AND EXISTS (SELECT 1 FROM capture_item WHERE id = capture_id AND user_id = synapse_current_user_id())
        )
    """)
    op.execute("""
        CREATE POLICY databank_capture_insert ON databank_capture_source FOR INSERT WITH CHECK (
            EXISTS (
                SELECT 1 FROM databank_record AS record
                JOIN capture_item AS capture ON capture.id = databank_capture_source.capture_id
                WHERE record.page_id = databank_capture_source.record_id
                  AND capture.user_id = synapse_current_user_id()
                  AND NOT capture.is_deleted
                  AND (capture.vault_id = record.vault_id OR (
                      capture.vault_id IS NULL AND databank_capture_source.disposition = 'keep'
                      AND synapse_web_vault_allows(record.vault_id, 'create')
                  ))
            )
        )
    """)
    op.execute("""
        CREATE POLICY web_member_write_view ON databank_view AS RESTRICTIVE FOR ALL
        USING (true)
        WITH CHECK (
            synapse_web_vault_allows(vault_id, 'edit') OR EXISTS (
                SELECT 1 FROM vault WHERE id = databank_view.vault_id AND user_id = synapse_current_user_id()
            )
        )
    """)


def downgrade() -> None:
    raise RuntimeError("Preserve recorded Cloud Vault membership and policy versions.")
