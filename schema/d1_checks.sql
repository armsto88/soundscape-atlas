-- Listener checks of BirdNET detections (functions/api/checks/*). The functions also
-- create these tables on first use, so running this file is optional.
--   wrangler d1 execute soundscape-comments --remote --file schema/d1_checks.sql

-- One answer per listener per clip. verdict: right | wrong | unsure; what: for a
-- wrong one, what it was instead (bird, frog, insect, weather, people, unknown).
CREATE TABLE IF NOT EXISTS check_votes (
  user_name  TEXT NOT NULL,
  item_id    TEXT NOT NULL,
  verdict    TEXT NOT NULL,
  what       TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_name, item_id)
);

CREATE INDEX IF NOT EXISTS idx_check_votes_item ON check_votes (item_id);
CREATE INDEX IF NOT EXISTS idx_check_votes_user_time ON check_votes (user_name, created_at);

-- Tom's answer key: loaded with scripts/listener_checks.py key. Never sent to
-- browsers before a listener has answered that clip.
CREATE TABLE IF NOT EXISTS check_key (
  item_id TEXT PRIMARY KEY,
  verdict TEXT NOT NULL
);
