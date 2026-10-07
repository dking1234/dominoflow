-- Phase 4: forecast snapshots (to measure accuracy) and the at-risk alert kind

CREATE TABLE forecast_snapshots (
  id bigserial PRIMARY KEY,
  org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  root_id uuid NOT NULL REFERENCES dominoes(id) ON DELETE CASCADE,
  made_at timestamptz NOT NULL DEFAULT now(),
  made_on date NOT NULL DEFAULT current_date,
  p50_at timestamptz NOT NULL,
  p90_at timestamptz NOT NULL,
  due_at timestamptz,
  on_time numeric(5,4),
  UNIQUE (root_id, made_on)          -- at most one snapshot per plan per day
);
CREATE INDEX forecast_snapshots_org ON forecast_snapshots (org_id, made_at);

ALTER TABLE alerts DROP CONSTRAINT alerts_kind_check;
ALTER TABLE alerts ADD CONSTRAINT alerts_kind_check CHECK (kind IN ('stalled', 'drifting', 'overdue', 'at_risk'));
