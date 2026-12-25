ALTER TABLE balls ADD COLUMN commentary_source TEXT CHECK (commentary_source IN ('template','llm'));
CREATE TABLE innings_summaries (
  match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  game_no INT NOT NULL,
  innings SMALLINT NOT NULL CHECK (innings IN (1,2)),
  headline TEXT NOT NULL,
  highlights JSONB NOT NULL,          -- exactly 3 strings
  facts JSONB NOT NULL,               -- the computed facts the text is based on
  source TEXT NOT NULL CHECK (source IN ('template','llm')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (match_id, game_no, innings)
);
