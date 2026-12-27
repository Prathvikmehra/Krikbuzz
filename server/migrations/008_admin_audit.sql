CREATE TABLE admin_audit (
  id BIGSERIAL PRIMARY KEY,
  admin_id UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  admin_name TEXT NOT NULL,
  action TEXT NOT NULL,
  params JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX admin_audit_created_idx ON admin_audit (created_at DESC);

ALTER TABLE matches ADD COLUMN IF NOT EXISTS sim_paused_at TIMESTAMPTZ;
