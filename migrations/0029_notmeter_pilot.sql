CREATE TABLE notmeter_pilot_settings (
  owner_name TEXT PRIMARY KEY,
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  fields INTEGER NOT NULL DEFAULT 15 CHECK (fields BETWEEN 0 AND 15),
  token_hash TEXT,
  last_received_at INTEGER
);

CREATE TABLE notmeter_pilot_observations (
  owner_name TEXT NOT NULL,
  character_id INTEGER NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  server_id INTEGER NOT NULL,
  character_name TEXT NOT NULL,
  field TEXT NOT NULL CHECK (field IN ('od', 'nightmare', 'itemLevel', 'sanctuary')),
  ticket_id INTEGER NOT NULL,
  week_start TEXT NOT NULL,
  amount INTEGER NOT NULL,
  bonus INTEGER,
  observed_at INTEGER NOT NULL,
  PRIMARY KEY (owner_name, character_id, server_id, character_name, field, ticket_id)
);

CREATE INDEX notmeter_pilot_character_idx ON notmeter_pilot_observations(character_id);
