-- Account center: profile details, signed-in devices, backup codes, trusted devices, email change, deactivate / delete.
ALTER TABLE users ADD COLUMN IF NOT EXISTS phone text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS work_start smallint;           -- minutes after midnight, local time
ALTER TABLE users ADD COLUMN IF NOT EXISTS work_end smallint;
ALTER TABLE users ADD COLUMN IF NOT EXISTS work_days smallint[];          -- 1 = Monday … 7 = Sunday
ALTER TABLE users ADD COLUMN IF NOT EXISTS deactivated_at timestamptz;    -- hidden and quiet until they sign in again
ALTER TABLE users ADD COLUMN IF NOT EXISTS delete_requested_at timestamptz; -- deleted for good 30 days later unless they sign in
ALTER TABLE users ADD COLUMN IF NOT EXISTS deleted_at timestamptz;

-- Each sign-in is a session (one device / browser); tokens carry its id so it can be signed out on its own.
CREATE TABLE IF NOT EXISTS sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device text,
  ip text,
  user_agent text,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions (user_id, last_seen_at DESC);

-- One-time backup codes for when the sign-in code email can't be reached (only hashes are kept).
CREATE TABLE IF NOT EXISTS backup_codes (
  id bigserial PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash text NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS backup_codes_user ON backup_codes (user_id);

-- "Don't ask for a code on this device for 30 days".
CREATE TABLE IF NOT EXISTS trusted_devices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  device text,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz,
  expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS trusted_devices_user ON trusted_devices (user_id);

-- Codes can carry data (the new address for an email change).
ALTER TABLE otp_challenges ADD COLUMN IF NOT EXISTS data jsonb;
ALTER TABLE otp_challenges DROP CONSTRAINT IF EXISTS otp_challenges_purpose_check;
ALTER TABLE otp_challenges ADD CONSTRAINT otp_challenges_purpose_check CHECK (purpose IN ('login', 'enable', 'verify', 'email'));
