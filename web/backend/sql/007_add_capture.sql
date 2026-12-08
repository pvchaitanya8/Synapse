-- Phase 8: Quick Capture

CREATE TABLE IF NOT EXISTS capture_item (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
    vault_id UUID REFERENCES vault(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    body TEXT NOT NULL DEFAULT '',
    source TEXT NOT NULL DEFAULT 'manual',
    is_triaged BOOLEAN NOT NULL DEFAULT FALSE,
    triaged_to_type TEXT,
    triaged_to_id UUID,
    hlc_timestamp TEXT NOT NULL,
    is_deleted BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now()
);

-- Tier 1 RLS: User Scoped (Direct Match)
ALTER TABLE capture_item ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS user_isolation_capture_item ON capture_item;

CREATE POLICY user_isolation_capture_item ON capture_item
    USING (user_id = (current_setting('app.current_user_id', true)::UUID));

-- Indexes for fast triage/sync lookup
CREATE INDEX IF NOT EXISTS idx_capture_item_user_id ON capture_item(user_id);
CREATE INDEX IF NOT EXISTS idx_capture_item_vault_id ON capture_item(vault_id);
CREATE INDEX IF NOT EXISTS idx_capture_item_un_triaged ON capture_item(user_id) WHERE is_triaged = FALSE AND is_deleted = FALSE;
CREATE INDEX IF NOT EXISTS idx_capture_item_hlc ON capture_item(hlc_timestamp);
