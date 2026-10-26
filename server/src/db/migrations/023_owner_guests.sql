-- Team workspaces get one owner (only they delete or transfer the workspace). Existing ones: the earliest admin.
UPDATE orgs o SET owner_id = (
  SELECT m.user_id FROM memberships m WHERE m.org_id = o.id AND m.role = 'admin' AND NOT m.via_system ORDER BY m.joined_at LIMIT 1
) WHERE o.kind = 'team' AND o.owner_id IS NULL;
-- A deleted (anonymized) user must never take a workspace with them.
ALTER TABLE orgs DROP CONSTRAINT IF EXISTS orgs_owner_id_fkey;
ALTER TABLE orgs ADD CONSTRAINT orgs_owner_id_fkey FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE SET NULL;

-- Guests: people outside the team who see only the plans shared with them.
ALTER TABLE memberships DROP CONSTRAINT IF EXISTS memberships_role_check;
ALTER TABLE memberships ADD CONSTRAINT memberships_role_check CHECK (role IN ('admin', 'lead', 'member', 'viewer', 'guest'));
ALTER TABLE invites DROP CONSTRAINT IF EXISTS invites_role_check;
ALTER TABLE invites ADD CONSTRAINT invites_role_check CHECK (role IN ('admin', 'lead', 'member', 'viewer', 'guest'));
ALTER TABLE invites ADD COLUMN IF NOT EXISTS domino_ids uuid[] NOT NULL DEFAULT '{}';
CREATE TABLE IF NOT EXISTS guest_access (
  org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  domino_id uuid NOT NULL REFERENCES dominoes(id) ON DELETE CASCADE,
  granted_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, domino_id)
);
CREATE INDEX IF NOT EXISTS guest_access_org ON guest_access (org_id, user_id);
