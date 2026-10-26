-- Sign out everywhere (tokens carry the version they were issued under) and a log of sign-in events.
ALTER TABLE users ADD COLUMN IF NOT EXISTS token_version int NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS auth_events (
  id bigserial PRIMARY KEY,
  user_id uuid REFERENCES users(id) ON DELETE CASCADE,
  email text,
  kind text NOT NULL, -- login_ok, login_failed, login_locked, otp_sent, otp_failed, password_changed, password_reset, signed_out_everywhere, otp_on, otp_off
  ip text,
  user_agent text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS auth_events_user ON auth_events (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS auth_events_email ON auth_events (lower(email), created_at DESC);
