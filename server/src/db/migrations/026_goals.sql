-- Goals (Asana-style): an outcome with an owner and a date, measured by the plans linked to it.
CREATE TABLE IF NOT EXISTS goals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  title text NOT NULL,
  description text,
  owner_id uuid REFERENCES users(id) ON DELETE SET NULL,
  due_at date,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz
);
CREATE TABLE IF NOT EXISTS goal_plans (
  goal_id uuid NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
  domino_id uuid NOT NULL REFERENCES dominoes(id) ON DELETE CASCADE,
  PRIMARY KEY (goal_id, domino_id)
);
CREATE INDEX IF NOT EXISTS goals_org ON goals (org_id) WHERE archived_at IS NULL;
