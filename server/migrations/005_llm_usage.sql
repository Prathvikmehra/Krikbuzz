CREATE TABLE llm_usage (
  day DATE NOT NULL,
  lane TEXT NOT NULL,
  purpose TEXT NOT NULL,
  calls INT NOT NULL DEFAULT 0,
  tokens INT NOT NULL DEFAULT 0,
  PRIMARY KEY (day, lane, purpose)
);

ALTER TABLE balls DROP CONSTRAINT IF EXISTS balls_commentary_source_check;
ALTER TABLE balls ADD CONSTRAINT balls_commentary_source_check CHECK (commentary_source IN ('template','llm','bank'));
