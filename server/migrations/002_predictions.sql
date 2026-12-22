CREATE TABLE predictions (
  id BIGSERIAL PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  game_no INT NOT NULL,
  innings SMALLINT NOT NULL CHECK (innings IN (1,2)),
  over_no SMALLINT NOT NULL CHECK (over_no >= 1),
  bucket TEXT NOT NULL CHECK (bucket IN ('0-5','6-10','11+')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','scored','expired')),
  actual_runs SMALLINT,
  points SMALLINT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  scored_at TIMESTAMPTZ,
  CONSTRAINT predictions_one_per_over UNIQUE (user_id, match_id, game_no, innings, over_no)
);
CREATE INDEX predictions_pending_idx ON predictions (match_id, game_no, innings, over_no) WHERE status = 'pending';
CREATE INDEX predictions_board_idx ON predictions (match_id, user_id) WHERE status = 'scored';
