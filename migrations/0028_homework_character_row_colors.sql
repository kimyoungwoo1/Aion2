CREATE TABLE IF NOT EXISTS homework_character_row_colors (
  character_id INTEGER PRIMARY KEY REFERENCES characters(id) ON DELETE CASCADE,
  color TEXT NOT NULL CHECK (length(color)=7),
  updated_at INTEGER NOT NULL
);
