-- What each execution of a multi-execution domino is (e.g. "Call farmer 1", "Call farmer 2").
ALTER TABLE dominoes ADD COLUMN exec_steps text[];
-- What was done when an execution was logged (defaults to that step's name).
ALTER TABLE executions ADD COLUMN note text;
