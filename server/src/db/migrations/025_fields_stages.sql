-- Custom fields per workspace (text, number, choice, date, person, checkbox) and the values on each task.
CREATE TABLE IF NOT EXISTS custom_fields (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  name text NOT NULL,
  type text NOT NULL CHECK (type IN ('text', 'number', 'choice', 'date', 'person', 'checkbox')),
  options text[] NOT NULL DEFAULT '{}',
  position int NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, name)
);
CREATE TABLE IF NOT EXISTS domino_field_values (
  domino_id uuid NOT NULL REFERENCES dominoes(id) ON DELETE CASCADE,
  field_id uuid NOT NULL REFERENCES custom_fields(id) ON DELETE CASCADE,
  value jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (domino_id, field_id)
);
-- Stages a workspace uses while work is in progress (e.g. Design → In review → QA); "Done" is when the task falls.
ALTER TABLE orgs ADD COLUMN IF NOT EXISTS stages text[] NOT NULL DEFAULT '{}';
ALTER TABLE dominoes ADD COLUMN IF NOT EXISTS stage text;
