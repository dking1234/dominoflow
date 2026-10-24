-- Plans can be drafted by hand, revised by instruction (in the planner or the chat), and saved while being edited.
ALTER TABLE ai_drafts ADD COLUMN revisions int NOT NULL DEFAULT 0;
ALTER TABLE ai_drafts ADD COLUMN instructions jsonb NOT NULL DEFAULT '[]';
ALTER TABLE ai_drafts ADD COLUMN due_at timestamptz;
ALTER TABLE ai_drafts ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now();
