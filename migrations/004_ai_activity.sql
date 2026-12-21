CREATE TABLE IF NOT EXISTS ai_activity_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  actor_name TEXT NOT NULL DEFAULT '',
  actor_role TEXT NOT NULL DEFAULT '',
  feature TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'success',
  model TEXT NOT NULL DEFAULT '',
  prompt_tokens INTEGER,
  output_tokens INTEGER,
  total_tokens INTEGER,
  details TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ai_activity_user ON ai_activity_logs(user_id, id);
CREATE INDEX IF NOT EXISTS idx_ai_activity_created ON ai_activity_logs(created_at);