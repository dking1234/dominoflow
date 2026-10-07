-- Phase 3: teams, invites, assignment inputs

CREATE TABLE teams (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, name)
);

CREATE TABLE team_members (
  team_id uuid NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role text NOT NULL DEFAULT 'member' CHECK (role IN ('lead', 'member', 'viewer')),
  joined_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (team_id, user_id)
);
CREATE INDEX team_members_user ON team_members (user_id);

CREATE TABLE invites (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  email citext NOT NULL,
  role text NOT NULL DEFAULT 'member' CHECK (role IN ('admin', 'lead', 'member', 'viewer')),
  team_id uuid REFERENCES teams(id) ON DELETE SET NULL,
  token text NOT NULL UNIQUE,
  invited_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '14 days',
  accepted_at timestamptz
);
CREATE INDEX invites_org ON invites (org_id) WHERE accepted_at IS NULL;

ALTER TABLE dominoes ADD COLUMN team_id uuid REFERENCES teams(id) ON DELETE SET NULL;
ALTER TABLE dominoes ADD COLUMN skills text[] NOT NULL DEFAULT '{}';
CREATE INDEX dominoes_team ON dominoes (team_id);

ALTER TABLE users ADD COLUMN capacity_hours_week int NOT NULL DEFAULT 30 CHECK (capacity_hours_week BETWEEN 1 AND 100);

CREATE TABLE assignments (
  domino_id uuid NOT NULL REFERENCES dominoes(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  assigned_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (domino_id, user_id)
);
CREATE INDEX assignments_user ON assignments (user_id);
