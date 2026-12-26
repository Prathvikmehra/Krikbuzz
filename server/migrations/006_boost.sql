-- Demo commentary boost table: enables temporary 'all' mode across multiple instances via shared Postgres timestamp.
CREATE TABLE commentary_boost (
  match_id TEXT PRIMARY KEY REFERENCES matches(id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
