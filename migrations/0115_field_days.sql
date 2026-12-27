-- Explicit, confirmed pilot submissions only. No link to payroll or writes to time_entries.
CREATE TABLE timeclock.field_days (
  id uuid PRIMARY KEY,
  worker_id varchar NOT NULL REFERENCES timeclock.users(id),
  work_date date NOT NULL,
  timeline jsonb NOT NULL,
  submitted_at timestamptz NOT NULL DEFAULT now(),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','reviewed','flagged')),
  reviewed_at timestamptz,
  reviewed_by uuid,
  CHECK ((status = 'pending' AND reviewed_by IS NULL AND reviewed_at IS NULL) OR
         (status <> 'pending' AND reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL))
);
--> statement-breakpoint
CREATE INDEX field_day_inbox ON timeclock.field_days (submitted_at DESC, id);
--> statement-breakpoint
CREATE INDEX field_day_work_date ON timeclock.field_days (work_date, submitted_at DESC, id);
