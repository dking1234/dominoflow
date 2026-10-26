-- Delegated admin roles: people who run one part of System settings without being super admin.
ALTER TABLE users ADD COLUMN IF NOT EXISTS admin_roles text[] NOT NULL DEFAULT '{}';
