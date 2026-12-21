ALTER TABLE ai_activity_logs ADD COLUMN activity_key TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_ai_activity_user_key
  ON ai_activity_logs(user_id, activity_key)
  WHERE activity_key IS NOT NULL;
