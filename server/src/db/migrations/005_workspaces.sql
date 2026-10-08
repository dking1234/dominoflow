-- Workspaces: every user has a personal workspace and can belong to any number of team workspaces.
-- Roles move from users to memberships (a person can be admin in one workspace, viewer in another).

ALTER TABLE orgs ADD COLUMN kind text NOT NULL DEFAULT 'team' CHECK (kind IN ('personal', 'team'));
ALTER TABLE orgs ADD COLUMN owner_id uuid REFERENCES users(id) ON DELETE CASCADE;

CREATE TABLE memberships (
  org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role text NOT NULL DEFAULT 'member' CHECK (role IN ('admin', 'lead', 'member', 'viewer')),
  joined_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, user_id)
);
CREATE INDEX memberships_user ON memberships (user_id);

INSERT INTO memberships (org_id, user_id, role, joined_at) SELECT org_id, id, role, created_at FROM users;

-- A workspace with exactly one member becomes that person's personal workspace (their data stays put).
UPDATE orgs o SET kind = 'personal', owner_id = solo.user_id
FROM (
  SELECT org_id, (array_agg(user_id))[1] AS user_id FROM memberships GROUP BY org_id HAVING count(*) = 1
) solo
WHERE solo.org_id = o.id;
UPDATE memberships m SET role = 'admin' FROM orgs o WHERE o.id = m.org_id AND o.kind = 'personal';

-- Everyone else (members of shared workspaces) gets a fresh personal workspace.
WITH need AS (
  SELECT u.id FROM users u
  WHERE NOT EXISTS (SELECT 1 FROM orgs o WHERE o.kind = 'personal' AND o.owner_id = u.id)
), made AS (
  INSERT INTO orgs (name, kind, owner_id) SELECT 'Personal', 'personal', id FROM need RETURNING id, owner_id
)
INSERT INTO memberships (org_id, user_id, role) SELECT id, owner_id, 'admin' FROM made;

CREATE UNIQUE INDEX orgs_one_personal ON orgs (owner_id) WHERE kind = 'personal';

-- users.org_id now only remembers the workspace the person last had open.
ALTER TABLE users RENAME COLUMN org_id TO active_org_id;
ALTER TABLE users DROP CONSTRAINT users_org_id_fkey;
ALTER TABLE users ALTER COLUMN active_org_id DROP NOT NULL;
ALTER TABLE users ADD CONSTRAINT users_active_org_fkey FOREIGN KEY (active_org_id) REFERENCES orgs(id) ON DELETE SET NULL;
ALTER TABLE users DROP COLUMN role;
