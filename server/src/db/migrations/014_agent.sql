-- Chief of staff: a background agent that watches each workspace and proposes actions
-- (nudge someone, rebalance work, move a deadline, chase a sign-off). Nothing changes until
-- an admin or lead approves a proposal.

CREATE TABLE agent_runs (
  id bigserial PRIMARY KEY,
  org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  mode text NOT NULL DEFAULT 'rules' CHECK (mode IN ('rules', 'llm')),
  briefing text,
  counts jsonb NOT NULL DEFAULT '{}',
  error text
);
CREATE INDEX agent_runs_org_time ON agent_runs (org_id, started_at DESC);

CREATE TABLE agent_proposals (
  id bigserial PRIMARY KEY,
  org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  run_id bigint REFERENCES agent_runs(id) ON DELETE SET NULL,
  kind text NOT NULL CHECK (kind IN ('nudge', 'reassign', 'reschedule', 'chase_signoff', 'unblock', 'assign_owner')),
  domino_id uuid REFERENCES dominoes(id) ON DELETE CASCADE,
  target_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  payload jsonb NOT NULL DEFAULT '{}',
  title text NOT NULL,
  reason text NOT NULL,
  message text,
  evidence jsonb NOT NULL DEFAULT '[]',
  priority smallint NOT NULL DEFAULT 2 CHECK (priority BETWEEN 1 AND 3),
  dedupe_key text NOT NULL,
  status text NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed', 'applied', 'dismissed', 'expired')),
  created_at timestamptz NOT NULL DEFAULT now(),
  decided_at timestamptz,
  decided_by uuid REFERENCES users(id) ON DELETE SET NULL,
  result jsonb
);
CREATE UNIQUE INDEX agent_proposals_one_open ON agent_proposals (org_id, dedupe_key) WHERE status = 'proposed';
CREATE INDEX agent_proposals_org_status ON agent_proposals (org_id, status, priority, created_at DESC);
