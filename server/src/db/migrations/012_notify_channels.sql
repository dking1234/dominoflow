-- Phase 5: notifications beyond the app (email, browser push, phone push, WhatsApp).

-- What reaches each person where. `channels` = { "<event kind>": { "email": true, "whatsapp": false, ... } };
-- missing entries fall back to the defaults in code.
CREATE TABLE notification_prefs (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  channels jsonb NOT NULL DEFAULT '{}',
  quiet_start time NOT NULL DEFAULT '21:00',
  quiet_end time NOT NULL DEFAULT '07:00',
  quiet_enabled boolean NOT NULL DEFAULT true,
  digest_email boolean NOT NULL DEFAULT true,
  digest_whatsapp boolean NOT NULL DEFAULT false,
  digest_last_sent date,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Where to reach them outside the app. A WhatsApp number is used only once verified.
CREATE TABLE contact_points (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  channel text NOT NULL CHECK (channel IN ('email', 'whatsapp')),
  address text NOT NULL,
  verified_at timestamptz,
  code_hash text,
  code_expires_at timestamptz,
  code_attempts int NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, channel)
);

-- Browser push subscriptions and phone (Expo) tokens, one row per device.
CREATE TABLE push_subscriptions (
  id bigserial PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('web', 'expo')),
  endpoint text NOT NULL UNIQUE,         -- web push endpoint URL, or the Expo push token
  keys jsonb,                            -- web push p256dh/auth
  label text,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz
);
CREATE INDEX push_subscriptions_user ON push_subscriptions (user_id);

-- Every message sent (or skipped) on a channel. No foreign key to notifications: a delivery can be
-- logged by a worker before or after the notification's transaction, and outlives cleanup.
CREATE TABLE deliveries (
  id bigserial PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  org_id uuid,
  notification_ids bigint[] NOT NULL DEFAULT '{}',
  channel text NOT NULL,
  status text NOT NULL CHECK (status IN ('sent', 'failed', 'skipped')),
  detail text,
  provider_id text,
  attempts int NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX deliveries_user_time ON deliveries (user_id, created_at DESC);
CREATE INDEX deliveries_status_time ON deliveries (status, created_at DESC);
