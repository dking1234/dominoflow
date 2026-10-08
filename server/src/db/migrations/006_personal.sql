-- Personal productivity: habits (recurring dominoes), reminders, today's picks, focus sessions,
-- notifications and the weekly review.

-- A recurring domino stands back up at the start of each period after it falls.
ALTER TABLE dominoes ADD COLUMN recurrence text CHECK (recurrence IN ('daily', 'weekdays', 'weekly'));
ALTER TABLE dominoes ADD COLUMN remind_at timestamptz;
ALTER TABLE dominoes ADD COLUMN reminded_at timestamptz;
CREATE INDEX dominoes_due_reminders ON dominoes (remind_at)
  WHERE remind_at IS NOT NULL AND reminded_at IS NULL AND archived_at IS NULL;
CREATE INDEX dominoes_recurring ON dominoes (org_id) WHERE recurrence IS NOT NULL AND archived_at IS NULL;

-- One row per period a habit was done (the period's first day in the person's time zone).
CREATE TABLE habit_log (
  domino_id uuid NOT NULL REFERENCES dominoes(id) ON DELETE CASCADE,
  period date NOT NULL,
  user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (domino_id, period)
);

-- "Today": up to three dominoes a person commits to knocking down on a given day.
CREATE TABLE daily_picks (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  day date NOT NULL,
  domino_id uuid NOT NULL REFERENCES dominoes(id) ON DELETE CASCADE,
  position smallint NOT NULL CHECK (position BETWEEN 1 AND 3),
  PRIMARY KEY (user_id, org_id, day, domino_id)
);
CREATE INDEX daily_picks_domino ON daily_picks (domino_id);

-- Focus mode: one row per finished (or stopped) focus block.
CREATE TABLE focus_sessions (
  id bigserial PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  domino_id uuid REFERENCES dominoes(id) ON DELETE SET NULL,
  minutes int NOT NULL CHECK (minutes BETWEEN 1 AND 240),
  completed boolean NOT NULL DEFAULT false,
  ended_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX focus_sessions_user_time ON focus_sessions (user_id, ended_at);

CREATE TABLE notifications (
  id bigserial PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  domino_id uuid REFERENCES dominoes(id) ON DELETE SET NULL,
  kind text NOT NULL,
  title text NOT NULL,
  body text,
  created_at timestamptz NOT NULL DEFAULT now(),
  read_at timestamptz
);
CREATE INDEX notifications_user_time ON notifications (user_id, org_id, created_at DESC);

CREATE TABLE weekly_reviews (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  week_start date NOT NULL,
  wins text,
  blockers text,
  next_focus text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, org_id, week_start)
);
