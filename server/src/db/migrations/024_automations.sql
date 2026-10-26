-- "When … then …" rules a workspace sets up (Asana-style), run after each change.
CREATE TABLE IF NOT EXISTS automation_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  plan_id uuid REFERENCES dominoes(id) ON DELETE CASCADE,       -- only inside this plan; NULL = anywhere
  name text NOT NULL,
  trigger text NOT NULL CHECK (trigger IN ('created', 'started', 'fell', 'blocked', 'ready', 'signoff')),
  conditions jsonb NOT NULL DEFAULT '{}',                       -- { levels: [], priorities: [], titleContains: '' }
  actions jsonb NOT NULL DEFAULT '[]',                          -- [{ type, ... }]
  enabled boolean NOT NULL DEFAULT true,
  run_count int NOT NULL DEFAULT 0,
  last_run_at timestamptz,
  last_error text,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS automation_rules_org ON automation_rules (org_id, trigger) WHERE enabled;
