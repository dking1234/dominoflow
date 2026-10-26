-- Plan templates (saved from a plan, or built in) and a doc page on every plan.
CREATE TABLE IF NOT EXISTS plan_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  name text NOT NULL,
  description text,
  tree jsonb NOT NULL,          -- { nodes: [{ key, parentKey, title, level, ... }], edges: [{ from, to, type, threshold }] }
  task_count int NOT NULL DEFAULT 0,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS plan_templates_org ON plan_templates (org_id);
ALTER TABLE dominoes ADD COLUMN IF NOT EXISTS doc text;
ALTER TABLE dominoes ADD COLUMN IF NOT EXISTS doc_updated_at timestamptz;
ALTER TABLE dominoes ADD COLUMN IF NOT EXISTS doc_updated_by uuid REFERENCES users(id) ON DELETE SET NULL;
