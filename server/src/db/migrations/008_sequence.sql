-- Keep dominoes in the order they were made. created_at can't do this: every domino an AI plan
-- creates is inserted in one transaction, so they all share the same now() and came back shuffled.
CREATE SEQUENCE dominoes_seq;
ALTER TABLE dominoes ADD COLUMN seq bigint;
-- Existing rows: creation time, then physical insertion order as the best guess for ties.
UPDATE dominoes d SET seq = o.n
FROM (SELECT id, row_number() OVER (ORDER BY created_at, ctid) AS n FROM dominoes) o
WHERE o.id = d.id;
SELECT setval('dominoes_seq', coalesce((SELECT max(seq) FROM dominoes), 0) + 1, false);
ALTER TABLE dominoes ALTER COLUMN seq SET DEFAULT nextval('dominoes_seq');
ALTER TABLE dominoes ALTER COLUMN seq SET NOT NULL;
ALTER SEQUENCE dominoes_seq OWNED BY dominoes.seq;
CREATE INDEX dominoes_org_seq ON dominoes (org_id, seq);
