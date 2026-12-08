-- Phase 5 Step 5.15: Quest tables migration (idempotent)

CREATE TABLE IF NOT EXISTS quest_collection (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    vault_id UUID NOT NULL REFERENCES vault(id),
    name TEXT NOT NULL,
    icon_emoji TEXT,
    color TEXT,
    ordering_index TEXT NOT NULL,
    hlc_timestamp TEXT NOT NULL,
    is_deleted BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMP NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS quest (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    vault_id UUID NOT NULL REFERENCES vault(id),
    collection_id UUID REFERENCES quest_collection(id),
    title TEXT NOT NULL,
    description TEXT,
    status TEXT NOT NULL DEFAULT 'todo',
    priority TEXT NOT NULL DEFAULT 'none',
    due_date TEXT,
    completed_at TEXT,
    ordering_index TEXT NOT NULL,
    is_pinned BOOLEAN NOT NULL DEFAULT FALSE,
    exclude_from_ai BOOLEAN NOT NULL DEFAULT FALSE,
    hlc_timestamp TEXT NOT NULL,
    is_deleted BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMP NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS quest_subtask (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    quest_id UUID NOT NULL REFERENCES quest(id),
    title TEXT NOT NULL,
    is_completed BOOLEAN NOT NULL DEFAULT FALSE,
    ordering_index TEXT NOT NULL,
    hlc_timestamp TEXT NOT NULL,
    is_deleted BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMP NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS quest_reminder (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    quest_id UUID NOT NULL REFERENCES quest(id),
    remind_at TEXT NOT NULL,
    reminder_type TEXT NOT NULL DEFAULT 'notification',
    is_triggered BOOLEAN NOT NULL DEFAULT FALSE,
    hlc_timestamp TEXT NOT NULL,
    is_deleted BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMP NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMP NOT NULL DEFAULT NOW()
);

ALTER TABLE quest_collection ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS user_iso_qc ON quest_collection;
CREATE POLICY user_iso_qc ON quest_collection
    USING (
        EXISTS (
            SELECT 1
            FROM vault v
            WHERE v.id = quest_collection.vault_id
              AND v.user_id = current_setting('app.current_user_id')::uuid
        )
    );

ALTER TABLE quest ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS user_iso_quest ON quest;
CREATE POLICY user_iso_quest ON quest
    USING (
        EXISTS (
            SELECT 1
            FROM vault v
            WHERE v.id = quest.vault_id
              AND v.user_id = current_setting('app.current_user_id')::uuid
        )
    );

ALTER TABLE quest_subtask ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS user_iso_qs ON quest_subtask;
CREATE POLICY user_iso_qs ON quest_subtask
    USING (
        EXISTS (
            SELECT 1
            FROM quest q
            JOIN vault v ON v.id = q.vault_id
            WHERE q.id = quest_subtask.quest_id
              AND v.user_id = current_setting('app.current_user_id')::uuid
        )
    );

ALTER TABLE quest_reminder ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS user_iso_qr ON quest_reminder;
CREATE POLICY user_iso_qr ON quest_reminder
    USING (
        EXISTS (
            SELECT 1
            FROM quest q
            JOIN vault v ON v.id = q.vault_id
            WHERE q.id = quest_reminder.quest_id
              AND v.user_id = current_setting('app.current_user_id')::uuid
        )
    );

CREATE INDEX IF NOT EXISTS idx_qc_vault ON quest_collection(vault_id);
CREATE INDEX IF NOT EXISTS idx_quest_vault ON quest(vault_id);
CREATE INDEX IF NOT EXISTS idx_quest_coll ON quest(collection_id);
CREATE INDEX IF NOT EXISTS idx_quest_status ON quest(status);
CREATE INDEX IF NOT EXISTS idx_qsub_quest ON quest_subtask(quest_id);
CREATE INDEX IF NOT EXISTS idx_qrem_quest ON quest_reminder(quest_id);
