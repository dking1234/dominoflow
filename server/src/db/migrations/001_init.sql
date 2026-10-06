-- DominoFlow Phase 1 schema (see spec section 7)
CREATE EXTENSION IF NOT EXISTS citext;

CREATE TABLE orgs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  settings jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  name text NOT NULL,
  email citext NOT NULL UNIQUE,
  password_hash text NOT NULL,
  role text NOT NULL DEFAULT 'member' CHECK (role IN ('admin','lead','member','viewer')),
  timezone text NOT NULL DEFAULT 'Africa/Dar_es_Salaam',
  skills text[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE dominoes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  parent_id uuid REFERENCES dominoes(id) ON DELETE CASCADE,
  level text NOT NULL CHECK (level IN ('objective','project','task','action')),
  title text NOT NULL,
  description text,
  exec_required int NOT NULL DEFAULT 1 CHECK (exec_required >= 1),
  exec_done int NOT NULL DEFAULT 0 CHECK (exec_done >= 0),
  impact smallint NOT NULL DEFAULT 3 CHECK (impact BETWEEN 1 AND 6),
  effort_est_min int CHECK (effort_est_min IS NULL OR effort_est_min > 0),
  state text NOT NULL DEFAULT 'standing'
    CHECK (state IN ('locked','standing','tipping','fallen','blocked','stalled')),
  progress numeric(5,4) NOT NULL DEFAULT 0,
  owner_id uuid REFERENCES users(id) ON DELETE SET NULL,
  due_at timestamptz,
  verification text NOT NULL DEFAULT 'self' CHECK (verification IN ('none','self','peer','lead','evidence')),
  version int NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  fell_at timestamptz,
  archived_at timestamptz
);

CREATE TABLE domino_closure (
  ancestor uuid NOT NULL REFERENCES dominoes(id) ON DELETE CASCADE,
  descendant uuid NOT NULL REFERENCES dominoes(id) ON DELETE CASCADE,
  depth int NOT NULL,
  PRIMARY KEY (ancestor, descendant)
);

CREATE TABLE edges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  from_id uuid NOT NULL REFERENCES dominoes(id) ON DELETE CASCADE,
  to_id uuid NOT NULL REFERENCES dominoes(id) ON DELETE CASCADE,
  type text NOT NULL DEFAULT 'full' CHECK (type IN ('full','partial','join_all','join_any','soft')),
  threshold numeric(5,4) CHECK (threshold IS NULL OR (threshold > 0 AND threshold <= 1)),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (from_id, to_id),
  CHECK (from_id <> to_id)
);

CREATE TABLE executions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  domino_id uuid NOT NULL REFERENCES dominoes(id) ON DELETE CASCADE,
  user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  minutes_spent int,
  evidence_url text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE events (
  id bigserial PRIMARY KEY,
  org_id uuid NOT NULL,
  domino_id uuid,
  actor_id uuid,
  type text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE reward_ledger (
  id bigserial PRIMARY KEY,
  org_id uuid NOT NULL,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  domino_id uuid REFERENCES dominoes(id) ON DELETE SET NULL,
  kind text NOT NULL,
  points int NOT NULL,
  impact smallint,
  status text NOT NULL DEFAULT 'settled' CHECK (status IN ('settled','pending','reversed')),
  reverses bigint REFERENCES reward_ledger(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX dominoes_org_state ON dominoes (org_id, state) WHERE archived_at IS NULL;
CREATE INDEX dominoes_owner_state ON dominoes (owner_id, state);
CREATE INDEX dominoes_parent ON dominoes (parent_id);
CREATE INDEX edges_to ON edges (to_id);
CREATE INDEX edges_from ON edges (from_id);
CREATE INDEX events_org_time ON events (org_id, created_at DESC);
CREATE INDEX events_domino_time ON events (domino_id, created_at);
CREATE INDEX ledger_user_time ON reward_ledger (user_id, created_at);
