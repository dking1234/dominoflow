-- Priority you set yourself (separate from impact, which weighs a domino inside its parent).
ALTER TABLE dominoes ADD COLUMN IF NOT EXISTS priority text NOT NULL DEFAULT 'normal'
  CHECK (priority IN ('urgent', 'high', 'normal', 'low'));
CREATE INDEX IF NOT EXISTS dominoes_org_priority ON dominoes (org_id, priority) WHERE archived_at IS NULL;
