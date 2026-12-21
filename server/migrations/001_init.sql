CREATE TABLE users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT NOT NULL,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'fan' CHECK (role IN ('fan','admin')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX users_email_uniq ON users (lower(email));

CREATE TABLE matches (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  team_a TEXT NOT NULL,
  team_b TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('upcoming','live','completed')),
  overs_limit INT NOT NULL DEFAULT 10,
  is_simulated BOOLEAN NOT NULL DEFAULT false,
  sim_running BOOLEAN NOT NULL DEFAULT true,
  current_game_no INT NOT NULL DEFAULT 1,
  last_seq BIGINT NOT NULL DEFAULT 0,   -- seq counter: never reused, even after old balls are pruned
  starts_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE balls (
  match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  seq BIGINT NOT NULL,
  game_no INT NOT NULL,                  -- the demo match loops forever; each loop is a new game
  innings SMALLINT NOT NULL CHECK (innings IN (1,2)),
  over_no SMALLINT NOT NULL CHECK (over_no >= 1),       -- 1-based
  delivery SMALLINT NOT NULL CHECK (delivery >= 1),      -- counts every delivery in the over incl. wides/no-balls
  legal BOOLEAN NOT NULL,
  batter TEXT NOT NULL, non_striker TEXT NOT NULL, bowler TEXT NOT NULL,
  runs_bat SMALLINT NOT NULL CHECK (runs_bat BETWEEN 0 AND 7),
  extra_type TEXT CHECK (extra_type IN ('wide','noball','bye','legbye')),
  extra_runs SMALLINT NOT NULL DEFAULT 0,
  total_runs SMALLINT NOT NULL,
  wicket BOOLEAN NOT NULL DEFAULT false,
  wicket_kind TEXT CHECK (wicket_kind IN ('bowled','caught','lbw','runout','stumped')),
  player_out TEXT,
  inn_runs INT NOT NULL, inn_wickets SMALLINT NOT NULL, inn_legal INT NOT NULL,  -- innings totals AFTER this ball
  commentary TEXT,                       -- filled later by AI (Day 4)
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (match_id, seq),
  CONSTRAINT balls_total_ok CHECK (total_runs = runs_bat + extra_runs),
  CONSTRAINT balls_legal_ok CHECK (legal = (extra_type IS NULL OR extra_type IN ('bye','legbye'))),
  CONSTRAINT balls_wicket_ok CHECK (wicket = (wicket_kind IS NOT NULL AND player_out IS NOT NULL))
);
CREATE INDEX balls_game_idx ON balls (match_id, game_no, innings, over_no);
