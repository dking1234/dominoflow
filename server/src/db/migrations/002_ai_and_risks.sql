-- Phase 2: AI drafts (decomposer) and risk alerts (stall / drift / overdue)

ALTER TABLE dominoes ADD COLUMN source text NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'ai'));

CREATE TABLE ai_drafts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  objective text NOT NULL,
  provider text NOT NULL,
  model text,
  draft jsonb NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'accepted', 'discarded')),
  kept_ratio numeric(5,4),          -- share of drafted dominoes kept unchanged on accept
  root_id uuid REFERENCES dominoes(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  decided_at timestamptz
);
CREATE INDEX ai_drafts_org_time ON ai_drafts (org_id, created_at DESC);

CREATE TABLE alerts (
  id bigserial PRIMARY KEY,
  org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  domino_id uuid NOT NULL REFERENCES dominoes(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('stalled', 'drifting', 'overdue')),
  severity text NOT NULL CHECK (severity IN ('low', 'medium', 'high')),
  message text NOT NULL,
  affected jsonb NOT NULL DEFAULT '[]',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz
);
CREATE UNIQUE INDEX alerts_one_open ON alerts (domino_id, kind) WHERE resolved_at IS NULL;
CREATE INDEX alerts_org_open ON alerts (org_id) WHERE resolved_at IS NULL;
