-- =============================================================================
-- Synapse RLS Policy Bootstrap
-- =============================================================================
-- Execute as superuser (postgres) on the Railway console.
-- These policies enforce user-scoped data isolation on ALL 20 user-owned tables.
--
-- Architecture:
--   Tier 1 (Root):       Direct `user_id` column match.
--   Tier 2 (Via Vault):  EXISTS subquery joining through `vault.user_id`.
--   Tier 3 (Grandchild): EXISTS subquery 2 hops up to `vault.user_id`.
--
-- The runtime app role sets `app.current_user_id` via:
--   SELECT set_config('app.current_user_id', '<uuid>', true)
-- =============================================================================

-- Helper: safely read the current user setting (returns NULL if unset instead of error)
CREATE OR REPLACE FUNCTION synapse_current_user_id() RETURNS uuid AS $$
BEGIN
    RETURN current_setting('app.current_user_id', true)::uuid;
EXCEPTION WHEN OTHERS THEN
    RETURN NULL;
END;
$$ LANGUAGE plpgsql STABLE;


-- =============================================================================
-- TIER 1: Root tables with direct user_id
-- =============================================================================

-- vault
ALTER TABLE vault ENABLE ROW LEVEL SECURITY;
ALTER TABLE vault FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS user_isolation_vault ON vault;
CREATE POLICY user_isolation_vault ON vault
    USING (user_id = synapse_current_user_id())
    WITH CHECK (user_id = synapse_current_user_id());

-- user_session
ALTER TABLE user_session ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_session FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS user_isolation_user_session ON user_session;
CREATE POLICY user_isolation_user_session ON user_session
    USING (user_id = synapse_current_user_id())
    WITH CHECK (user_id = synapse_current_user_id());

-- push_token
ALTER TABLE push_token ENABLE ROW LEVEL SECURITY;
ALTER TABLE push_token FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS user_isolation_push_token ON push_token;
CREATE POLICY user_isolation_push_token ON push_token
    USING (user_id = synapse_current_user_id())
    WITH CHECK (user_id = synapse_current_user_id());

-- capture_item
ALTER TABLE capture_item ENABLE ROW LEVEL SECURITY;
ALTER TABLE capture_item FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS user_isolation_capture_item ON capture_item;
CREATE POLICY user_isolation_capture_item ON capture_item
    USING (user_id = synapse_current_user_id())
    WITH CHECK (user_id = synapse_current_user_id());

-- =============================================================================
-- TIER 2: Tables owned via vault_id FK
-- =============================================================================

-- folder
ALTER TABLE folder ENABLE ROW LEVEL SECURITY;
ALTER TABLE folder FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS user_isolation_folder ON folder;
CREATE POLICY user_isolation_folder ON folder
    USING (EXISTS (SELECT 1 FROM vault v WHERE v.id = folder.vault_id AND v.user_id = synapse_current_user_id()))
    WITH CHECK (EXISTS (SELECT 1 FROM vault v WHERE v.id = folder.vault_id AND v.user_id = synapse_current_user_id()));

-- page
ALTER TABLE page ENABLE ROW LEVEL SECURITY;
ALTER TABLE page FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS user_isolation_page ON page;
CREATE POLICY user_isolation_page ON page
    USING (EXISTS (SELECT 1 FROM vault v WHERE v.id = page.vault_id AND v.user_id = synapse_current_user_id()))
    WITH CHECK (EXISTS (SELECT 1 FROM vault v WHERE v.id = page.vault_id AND v.user_id = synapse_current_user_id()));

-- canvas
ALTER TABLE canvas ENABLE ROW LEVEL SECURITY;
ALTER TABLE canvas FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS user_isolation_canvas ON canvas;
CREATE POLICY user_isolation_canvas ON canvas
    USING (EXISTS (SELECT 1 FROM vault v WHERE v.id = canvas.vault_id AND v.user_id = synapse_current_user_id()))
    WITH CHECK (EXISTS (SELECT 1 FROM vault v WHERE v.id = canvas.vault_id AND v.user_id = synapse_current_user_id()));

-- quest_collection
ALTER TABLE quest_collection ENABLE ROW LEVEL SECURITY;
ALTER TABLE quest_collection FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS user_isolation_quest_collection ON quest_collection;
CREATE POLICY user_isolation_quest_collection ON quest_collection
    USING (EXISTS (SELECT 1 FROM vault v WHERE v.id = quest_collection.vault_id AND v.user_id = synapse_current_user_id()))
    WITH CHECK (EXISTS (SELECT 1 FROM vault v WHERE v.id = quest_collection.vault_id AND v.user_id = synapse_current_user_id()));

-- quest
ALTER TABLE quest ENABLE ROW LEVEL SECURITY;
ALTER TABLE quest FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS user_isolation_quest ON quest;
CREATE POLICY user_isolation_quest ON quest
    USING (EXISTS (SELECT 1 FROM vault v WHERE v.id = quest.vault_id AND v.user_id = synapse_current_user_id()))
    WITH CHECK (EXISTS (SELECT 1 FROM vault v WHERE v.id = quest.vault_id AND v.user_id = synapse_current_user_id()));

-- calendar_event
ALTER TABLE calendar_event ENABLE ROW LEVEL SECURITY;
ALTER TABLE calendar_event FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS user_isolation_calendar_event ON calendar_event;
CREATE POLICY user_isolation_calendar_event ON calendar_event
    USING (EXISTS (SELECT 1 FROM vault v WHERE v.id = calendar_event.vault_id AND v.user_id = synapse_current_user_id()))
    WITH CHECK (EXISTS (SELECT 1 FROM vault v WHERE v.id = calendar_event.vault_id AND v.user_id = synapse_current_user_id()));

-- time_block
ALTER TABLE time_block ENABLE ROW LEVEL SECURITY;
ALTER TABLE time_block FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS user_isolation_time_block ON time_block;
CREATE POLICY user_isolation_time_block ON time_block
    USING (EXISTS (SELECT 1 FROM vault v WHERE v.id = time_block.vault_id AND v.user_id = synapse_current_user_id()))
    WITH CHECK (EXISTS (SELECT 1 FROM vault v WHERE v.id = time_block.vault_id AND v.user_id = synapse_current_user_id()));

-- tag
ALTER TABLE tag ENABLE ROW LEVEL SECURITY;
ALTER TABLE tag FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS user_isolation_tag ON tag;
CREATE POLICY user_isolation_tag ON tag
    USING (EXISTS (SELECT 1 FROM vault v WHERE v.id = tag.vault_id AND v.user_id = synapse_current_user_id()))
    WITH CHECK (EXISTS (SELECT 1 FROM vault v WHERE v.id = tag.vault_id AND v.user_id = synapse_current_user_id()));

-- knowledge_graph_edge
ALTER TABLE knowledge_graph_edge ENABLE ROW LEVEL SECURITY;
ALTER TABLE knowledge_graph_edge FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS user_isolation_knowledge_graph_edge ON knowledge_graph_edge;
CREATE POLICY user_isolation_knowledge_graph_edge ON knowledge_graph_edge
    USING (EXISTS (SELECT 1 FROM vault v WHERE v.id = knowledge_graph_edge.vault_id AND v.user_id = synapse_current_user_id()))
    WITH CHECK (EXISTS (SELECT 1 FROM vault v WHERE v.id = knowledge_graph_edge.vault_id AND v.user_id = synapse_current_user_id()));


-- =============================================================================
-- TIER 3: Grandchild tables (2-hop FK chain to vault)
-- =============================================================================

-- block (via page -> vault)
ALTER TABLE block ENABLE ROW LEVEL SECURITY;
ALTER TABLE block FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS user_isolation_block ON block;
CREATE POLICY user_isolation_block ON block
    USING (EXISTS (
        SELECT 1 FROM page p
        JOIN vault v ON v.id = p.vault_id
        WHERE p.id = block.page_id AND v.user_id = synapse_current_user_id()
    ))
    WITH CHECK (EXISTS (
        SELECT 1 FROM page p
        JOIN vault v ON v.id = p.vault_id
        WHERE p.id = block.page_id AND v.user_id = synapse_current_user_id()
    ));

-- page_version (via page -> vault)
ALTER TABLE page_version ENABLE ROW LEVEL SECURITY;
ALTER TABLE page_version FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS user_isolation_page_version ON page_version;
CREATE POLICY user_isolation_page_version ON page_version
    USING (EXISTS (
        SELECT 1 FROM page p
        JOIN vault v ON v.id = p.vault_id
        WHERE p.id = page_version.page_id AND v.user_id = synapse_current_user_id()
    ))
    WITH CHECK (EXISTS (
        SELECT 1 FROM page p
        JOIN vault v ON v.id = p.vault_id
        WHERE p.id = page_version.page_id AND v.user_id = synapse_current_user_id()
    ));

-- canvas_node (via canvas -> vault)
ALTER TABLE canvas_node ENABLE ROW LEVEL SECURITY;
ALTER TABLE canvas_node FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS user_isolation_canvas_node ON canvas_node;
CREATE POLICY user_isolation_canvas_node ON canvas_node
    USING (EXISTS (
        SELECT 1 FROM canvas c
        JOIN vault v ON v.id = c.vault_id
        WHERE c.id = canvas_node.canvas_id AND v.user_id = synapse_current_user_id()
    ))
    WITH CHECK (EXISTS (
        SELECT 1 FROM canvas c
        JOIN vault v ON v.id = c.vault_id
        WHERE c.id = canvas_node.canvas_id AND v.user_id = synapse_current_user_id()
    ));

-- canvas_edge (via canvas -> vault)
ALTER TABLE canvas_edge ENABLE ROW LEVEL SECURITY;
ALTER TABLE canvas_edge FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS user_isolation_canvas_edge ON canvas_edge;
CREATE POLICY user_isolation_canvas_edge ON canvas_edge
    USING (EXISTS (
        SELECT 1 FROM canvas c
        JOIN vault v ON v.id = c.vault_id
        WHERE c.id = canvas_edge.canvas_id AND v.user_id = synapse_current_user_id()
    ))
    WITH CHECK (EXISTS (
        SELECT 1 FROM canvas c
        JOIN vault v ON v.id = c.vault_id
        WHERE c.id = canvas_edge.canvas_id AND v.user_id = synapse_current_user_id()
    ));

-- quest_subtask (via quest -> vault)
ALTER TABLE quest_subtask ENABLE ROW LEVEL SECURITY;
ALTER TABLE quest_subtask FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS user_isolation_quest_subtask ON quest_subtask;
CREATE POLICY user_isolation_quest_subtask ON quest_subtask
    USING (EXISTS (
        SELECT 1 FROM quest q
        JOIN vault v ON v.id = q.vault_id
        WHERE q.id = quest_subtask.quest_id AND v.user_id = synapse_current_user_id()
    ))
    WITH CHECK (EXISTS (
        SELECT 1 FROM quest q
        JOIN vault v ON v.id = q.vault_id
        WHERE q.id = quest_subtask.quest_id AND v.user_id = synapse_current_user_id()
    ));

-- quest_reminder (via quest -> vault)
ALTER TABLE quest_reminder ENABLE ROW LEVEL SECURITY;
ALTER TABLE quest_reminder FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS user_isolation_quest_reminder ON quest_reminder;
CREATE POLICY user_isolation_quest_reminder ON quest_reminder
    USING (EXISTS (
        SELECT 1 FROM quest q
        JOIN vault v ON v.id = q.vault_id
        WHERE q.id = quest_reminder.quest_id AND v.user_id = synapse_current_user_id()
    ))
    WITH CHECK (EXISTS (
        SELECT 1 FROM quest q
        JOIN vault v ON v.id = q.vault_id
        WHERE q.id = quest_reminder.quest_id AND v.user_id = synapse_current_user_id()
    ));

-- calendar_event_reminder (via calendar_event -> vault)
ALTER TABLE calendar_event_reminder ENABLE ROW LEVEL SECURITY;
ALTER TABLE calendar_event_reminder FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS user_isolation_calendar_event_reminder ON calendar_event_reminder;
CREATE POLICY user_isolation_calendar_event_reminder ON calendar_event_reminder
    USING (EXISTS (
        SELECT 1 FROM calendar_event ce
        JOIN vault v ON v.id = ce.vault_id
        WHERE ce.id = calendar_event_reminder.event_id AND v.user_id = synapse_current_user_id()
    ))
    WITH CHECK (EXISTS (
        SELECT 1 FROM calendar_event ce
        JOIN vault v ON v.id = ce.vault_id
        WHERE ce.id = calendar_event_reminder.event_id AND v.user_id = synapse_current_user_id()
    ));

-- entity_tag (via tag -> vault)
ALTER TABLE entity_tag ENABLE ROW LEVEL SECURITY;
ALTER TABLE entity_tag FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS user_isolation_entity_tag ON entity_tag;
CREATE POLICY user_isolation_entity_tag ON entity_tag
    USING (EXISTS (
        SELECT 1 FROM tag t
        JOIN vault v ON v.id = t.vault_id
        WHERE t.id = entity_tag.tag_id AND v.user_id = synapse_current_user_id()
    ))
    WITH CHECK (EXISTS (
        SELECT 1 FROM tag t
        JOIN vault v ON v.id = t.vault_id
        WHERE t.id = entity_tag.tag_id AND v.user_id = synapse_current_user_id()
    ));


-- =============================================================================
-- EXEMPT: Tables that do NOT need RLS
-- =============================================================================
-- "user" table:        Identity table, read by auth layer only (JWT-gated).
-- "alembic_version":   Migration tracking, no user data.
