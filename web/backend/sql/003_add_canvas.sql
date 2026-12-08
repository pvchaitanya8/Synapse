-- Phase 3 Step 3.17: Canvas table migration (idempotent)

CREATE TABLE IF NOT EXISTS canvas (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    vault_id UUID NOT NULL REFERENCES vault(id),
    folder_id UUID REFERENCES folder(id),
    title TEXT NOT NULL,
    icon_emoji TEXT,
    exclude_from_ai BOOLEAN NOT NULL DEFAULT FALSE,
    viewport_state TEXT,
    hlc_timestamp TEXT NOT NULL,
    is_deleted BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMP NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMP NOT NULL DEFAULT NOW()
);

DO $$
BEGIN
    IF to_regclass('public.canvas_node') IS NOT NULL
       AND NOT EXISTS (
            SELECT 1
            FROM pg_constraint
            WHERE conname = 'fk_canvas_node_canvas'
       ) THEN
        ALTER TABLE canvas_node
            ADD CONSTRAINT fk_canvas_node_canvas
            FOREIGN KEY (canvas_id) REFERENCES canvas(id);
    END IF;
END
$$;

DO $$
BEGIN
    IF to_regclass('public.canvas_edge') IS NOT NULL
       AND NOT EXISTS (
            SELECT 1
            FROM pg_constraint
            WHERE conname = 'fk_canvas_edge_canvas'
       ) THEN
        ALTER TABLE canvas_edge
            ADD CONSTRAINT fk_canvas_edge_canvas
            FOREIGN KEY (canvas_id) REFERENCES canvas(id);
    END IF;
END
$$;

ALTER TABLE canvas ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS user_isolation_canvas ON canvas;
CREATE POLICY user_isolation_canvas ON canvas
    USING (
        EXISTS (
            SELECT 1
            FROM vault v
            WHERE v.id = canvas.vault_id
              AND v.user_id = current_setting('app.current_user_id')::uuid
        )
    );

CREATE INDEX IF NOT EXISTS idx_canvas_vault_id ON canvas(vault_id);
