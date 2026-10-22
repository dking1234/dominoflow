-- Team collaboration: comments with @mentions, file attachments, and sign-off (approval) before a domino falls.

CREATE TABLE comments (
  id bigserial PRIMARY KEY,
  org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  domino_id uuid NOT NULL REFERENCES dominoes(id) ON DELETE CASCADE,
  author_id uuid REFERENCES users(id) ON DELETE SET NULL,
  body text NOT NULL,
  mentions uuid[] NOT NULL DEFAULT '{}',
  kind text NOT NULL DEFAULT 'comment' CHECK (kind IN ('comment', 'rejection')),
  created_at timestamptz NOT NULL DEFAULT now(),
  edited_at timestamptz,
  deleted_at timestamptz
);
CREATE INDEX comments_domino_time ON comments (domino_id, created_at);

CREATE TABLE attachments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  domino_id uuid NOT NULL REFERENCES dominoes(id) ON DELETE CASCADE,
  comment_id bigint REFERENCES comments(id) ON DELETE SET NULL,
  uploader_id uuid REFERENCES users(id) ON DELETE SET NULL,
  filename text NOT NULL,
  mime text NOT NULL,
  size_bytes int NOT NULL,
  storage_key text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);
CREATE INDEX attachments_domino ON attachments (domino_id) WHERE deleted_at IS NULL;

-- Sign-off: when the last execution is logged the domino waits for a lead instead of falling.
ALTER TABLE dominoes ADD COLUMN requires_approval boolean NOT NULL DEFAULT false;
ALTER TABLE dominoes ADD COLUMN approval_requested_at timestamptz;
ALTER TABLE dominoes ADD COLUMN approval_requested_by uuid REFERENCES users(id) ON DELETE SET NULL;
CREATE INDEX dominoes_awaiting_approval ON dominoes (org_id) WHERE approval_requested_at IS NOT NULL;
