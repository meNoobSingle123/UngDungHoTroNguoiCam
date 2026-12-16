ALTER TABLE users
  ADD COLUMN IF NOT EXISTS email TEXT,
  ADD COLUMN IF NOT EXISTS display_name TEXT,
  ADD COLUMN IF NOT EXISTS auth_provider TEXT,
  ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now();

CREATE INDEX IF NOT EXISTS users_email_idx ON users(email);

CREATE TABLE IF NOT EXISTS conversation_history (
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  entry_id VARCHAR(120) NOT NULL,
  speaker VARCHAR(16) NOT NULL CHECK (speaker IN ('me', 'other')),
  text VARCHAR(500) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (user_id, entry_id)
);

CREATE INDEX IF NOT EXISTS conversation_history_user_time
  ON conversation_history(user_id, created_at DESC);
