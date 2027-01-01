-- Legacy tables for the removed daily habit submission / token / gacha features.
-- Re-add these to src/database/db.ts if restoring code from archive/.

CREATE TABLE IF NOT EXISTS habit_submissions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL,
  guild_id TEXT NOT NULL,
  submission_time DATETIME NOT NULL,
  image_url TEXT NOT NULL,
  tokens_earned INTEGER DEFAULT 0,
  is_late BOOLEAN DEFAULT 0,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS user_tokens (
  user_id TEXT NOT NULL,
  guild_id TEXT NOT NULL,
  tokens INTEGER DEFAULT 0,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (user_id, guild_id)
);

CREATE TABLE IF NOT EXISTS habit_settings (
  user_id TEXT NOT NULL,
  guild_id TEXT NOT NULL,
  early_time_minutes INTEGER,
  late_time_minutes INTEGER,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (user_id, guild_id)
);

CREATE TABLE IF NOT EXISTS token_spending (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL,
  guild_id TEXT NOT NULL,
  amount INTEGER NOT NULL,
  reason TEXT,
  spent_at DATETIME NOT NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_habit_submissions_user ON habit_submissions(user_id, guild_id, submission_time);
