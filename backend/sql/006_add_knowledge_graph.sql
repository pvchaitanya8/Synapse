-- Phase 7 Step 7.16: Knowledge Graph and Versioning
-- Tables: tag, entity_tag, knowledge_graph_edge, page_version

CREATE TABLE IF NOT EXISTS tag (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    vault_id UUID NOT NULL REFERENCES vault(id),
    name TEXT NOT NULL,
    color TEXT,
    icon_emoji TEXT,
    hlc_timestamp TEXT NOT NULL,
    is_deleted BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMP NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
    UNIQUE(vault_id, name)
);

CREATE TABLE IF NOT EXISTS entity_tag (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tag_id UUID NOT NULL REFERENCES tag(id),
    entity_type TEXT NOT NULL,
    entity_id UUID NOT NULL,
    hlc_timestamp TEXT NOT NULL,
    is_deleted BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMP NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMP NOT NULL DEFAULT NOW()
);

-- Note: source_entity_id and target_entity_id don't have FKs because they
-- are polymorphic (could point to page, quest, calendar_event, etc.)
CREATE TABLE IF NOT EXISTS knowledge_graph_edge (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    vault_id UUID NOT NULL REFERENCES vault(id),
    source_entity_type TEXT NOT NULL,
    source_entity_id UUID NOT NULL,
    target_entity_type TEXT NOT NULL,
    target_entity_id UUID NOT NULL,
    edge_type TEXT NOT NULL DEFAULT 'related_to',
    notes TEXT,
    hlc_timestamp TEXT NOT NULL,
    is_deleted BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMP NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS page_version (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    page_id UUID NOT NULL REFERENCES page(id),
    version_number INTEGER NOT NULL,
    title TEXT NOT NULL,
    content_snapshot TEXT NOT NULL,
    word_count INTEGER NOT NULL DEFAULT 0,
    created_by TEXT NOT NULL DEFAULT 'user',
    hlc_timestamp TEXT NOT NULL,
    is_deleted BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMP NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMP NOT NULL DEFAULT NOW()
);

-- RLS: tag — Tier 2 (via vault ownership)
ALTER TABLE tag ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS user_iso_tag ON tag;
CREATE POLICY user_iso_tag ON tag
    USING (
        EXISTS (
            SELECT 1
            FROM vault v
            WHERE v.id = tag.vault_id
              AND v.user_id = current_setting('app.current_user_id')::uuid
        )
    );

-- RLS: knowledge_graph_edge — Tier 2 (via vault ownership)
ALTER TABLE knowledge_graph_edge ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS user_iso_kge ON knowledge_graph_edge;
CREATE POLICY user_iso_kge ON knowledge_graph_edge
    USING (
        EXISTS (
            SELECT 1
            FROM vault v
            WHERE v.id = knowledge_graph_edge.vault_id
              AND v.user_id = current_setting('app.current_user_id')::uuid
        )
    );

-- RLS: entity_tag — Tier 3 (via tag -> vault)
ALTER TABLE entity_tag ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS user_iso_et ON entity_tag;
CREATE POLICY user_iso_et ON entity_tag
    USING (
        EXISTS (
            SELECT 1
            FROM tag t
            JOIN vault v ON v.id = t.vault_id
            WHERE t.id = entity_tag.tag_id
              AND v.user_id = current_setting('app.current_user_id')::uuid
        )
    );

-- RLS: page_version — Tier 3 (via page -> vault)
ALTER TABLE page_version ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS user_iso_pv ON page_version;
CREATE POLICY user_iso_pv ON page_version
    USING (
        EXISTS (
            SELECT 1
            FROM page p
            JOIN vault v ON v.id = p.vault_id
            WHERE p.id = page_version.page_id
              AND v.user_id = current_setting('app.current_user_id')::uuid
        )
    );

-- Indexes
CREATE INDEX IF NOT EXISTS idx_tag_vault ON tag(vault_id);
CREATE INDEX IF NOT EXISTS idx_et_tag ON entity_tag(tag_id);
CREATE INDEX IF NOT EXISTS idx_et_entity ON entity_tag(entity_type, entity_id);
CREATE INDEX IF NOT EXISTS idx_kge_vault ON knowledge_graph_edge(vault_id);
CREATE INDEX IF NOT EXISTS idx_kge_source ON knowledge_graph_edge(source_entity_type, source_entity_id);
CREATE INDEX IF NOT EXISTS idx_kge_target ON knowledge_graph_edge(target_entity_type, target_entity_id);
CREATE INDEX IF NOT EXISTS idx_pv_page ON page_version(page_id, version_number);
