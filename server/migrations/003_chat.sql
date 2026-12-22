CREATE TABLE chat_messages (
  id BIGSERIAL PRIMARY KEY,
  match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  user_name TEXT NOT NULL,
  text TEXT NOT NULL CHECK (char_length(text) BETWEEN 1 AND 280),
  moderation TEXT NOT NULL DEFAULT 'passed' CHECK (moderation IN ('passed','rules_only')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX chat_match_idx ON chat_messages (match_id, id DESC);

CREATE TABLE moderation_log (
  id BIGSERIAL PRIMARY KEY,
  match_id TEXT,
  user_id UUID,
  layer TEXT NOT NULL CHECK (layer IN ('rules','llm')),
  category TEXT,
  excerpt TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
