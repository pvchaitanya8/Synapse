-- Phase 6 Step 6.17: Calendar tables migration (idempotent)

CREATE TABLE IF NOT EXISTS calendar_event (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    vault_id UUID NOT NULL REFERENCES vault(id),
    title TEXT NOT NULL,
    description TEXT,
    start_time TEXT NOT NULL,
    end_time TEXT NOT NULL,
    is_all_day BOOLEAN NOT NULL DEFAULT FALSE,
    location TEXT,
    color TEXT,
    recurrence_rule TEXT,
    source TEXT NOT NULL DEFAULT 'manual',
    external_id TEXT,
    exclude_from_ai BOOLEAN NOT NULL DEFAULT FALSE,
    hlc_timestamp TEXT NOT NULL,
    is_deleted BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMP NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS calendar_event_reminder (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    event_id UUID NOT NULL REFERENCES calendar_event(id),
    remind_at TEXT NOT NULL,
    offset_minutes INTEGER NOT NULL,
    reminder_type TEXT NOT NULL DEFAULT 'notification',
    is_triggered BOOLEAN NOT NULL DEFAULT FALSE,
    hlc_timestamp TEXT NOT NULL,
    is_deleted BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMP NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS time_block (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    vault_id UUID NOT NULL REFERENCES vault(id),
    title TEXT NOT NULL,
    start_time TEXT NOT NULL,
    end_time TEXT NOT NULL,
    color TEXT,
    quest_id UUID REFERENCES quest(id),
    page_id UUID REFERENCES page(id),
    is_completed BOOLEAN NOT NULL DEFAULT FALSE,
    notes TEXT,
    hlc_timestamp TEXT NOT NULL,
    is_deleted BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMP NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMP NOT NULL DEFAULT NOW()
);

-- RLS: calendar_event — Tier 2 (via vault ownership)
ALTER TABLE calendar_event ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS user_iso_cal_event ON calendar_event;
CREATE POLICY user_iso_cal_event ON calendar_event
    USING (
        EXISTS (
            SELECT 1
            FROM vault v
            WHERE v.id = calendar_event.vault_id
              AND v.user_id = current_setting('app.current_user_id')::uuid
        )
    );

-- RLS: calendar_event_reminder — Tier 3 (via event → vault → user)
ALTER TABLE calendar_event_reminder ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS user_iso_cal_reminder ON calendar_event_reminder;
CREATE POLICY user_iso_cal_reminder ON calendar_event_reminder
    USING (
        EXISTS (
            SELECT 1
            FROM calendar_event ce
            JOIN vault v ON v.id = ce.vault_id
            WHERE ce.id = calendar_event_reminder.event_id
              AND v.user_id = current_setting('app.current_user_id')::uuid
        )
    );

-- RLS: time_block — Tier 2 (via vault ownership)
ALTER TABLE time_block ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS user_iso_tb ON time_block;
CREATE POLICY user_iso_tb ON time_block
    USING (
        EXISTS (
            SELECT 1
            FROM vault v
            WHERE v.id = time_block.vault_id
              AND v.user_id = current_setting('app.current_user_id')::uuid
        )
    );

-- Indexes
CREATE INDEX IF NOT EXISTS idx_cal_event_vault ON calendar_event(vault_id);
CREATE INDEX IF NOT EXISTS idx_cal_event_start ON calendar_event(start_time);
CREATE INDEX IF NOT EXISTS idx_cal_event_ext ON calendar_event(external_id);
CREATE INDEX IF NOT EXISTS idx_cal_reminder_event ON calendar_event_reminder(event_id);
CREATE INDEX IF NOT EXISTS idx_tb_vault ON time_block(vault_id);
CREATE INDEX IF NOT EXISTS idx_tb_start ON time_block(start_time);
CREATE INDEX IF NOT EXISTS idx_tb_quest ON time_block(quest_id);
CREATE INDEX IF NOT EXISTS idx_tb_page ON time_block(page_id);
