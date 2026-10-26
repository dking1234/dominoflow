-- Sign in with Google / Microsoft: which outside account belongs to which person.
CREATE TABLE IF NOT EXISTS user_identities (
  provider text NOT NULL CHECK (provider IN ('google', 'microsoft')),
  subject text NOT NULL,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  email text,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz,
  PRIMARY KEY (provider, subject)
);
CREATE UNIQUE INDEX IF NOT EXISTS user_identities_one_per_provider ON user_identities (user_id, provider);
