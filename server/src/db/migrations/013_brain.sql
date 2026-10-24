-- Domino Brain: a searchable memory of everything written in a workspace (tasks, comments,
-- execution notes, history, text files). Each source is split into chunks; each chunk gets a
-- full-text vector (always) and an embedding (when an embedding model is configured).

CREATE TABLE brain_chunks (
  id bigserial PRIMARY KEY,
  org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  source_type text NOT NULL CHECK (source_type IN ('domino', 'history', 'comment', 'execution', 'file')),
  source_id text NOT NULL,
  chunk int NOT NULL DEFAULT 0,
  domino_id uuid REFERENCES dominoes(id) ON DELETE CASCADE,
  author_id uuid REFERENCES users(id) ON DELETE SET NULL,
  source_at timestamptz,
  content text NOT NULL,
  content_hash text NOT NULL,
  tsv tsvector GENERATED ALWAYS AS (to_tsvector('simple', content)) STORED,
  embedding bytea,
  embed_model text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, source_type, source_id, chunk)
);
CREATE INDEX brain_chunks_tsv ON brain_chunks USING gin (tsv);
CREATE INDEX brain_chunks_pending ON brain_chunks (org_id) WHERE embedding IS NULL;
CREATE INDEX brain_chunks_domino ON brain_chunks (domino_id);
