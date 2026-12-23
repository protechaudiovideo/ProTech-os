-- Existing reports may have several authors on one day. Keep that evidence
-- intact. Only new, reviewed reports participate in the one-lead constraint.
ALTER TABLE core.daily_reports ADD COLUMN review jsonb, ADD COLUMN submission_key text;
--> statement-breakpoint
CREATE UNIQUE INDEX daily_reports_lead_idx ON core.daily_reports(job_id, report_date) WHERE review IS NOT NULL;
--> statement-breakpoint
CREATE TABLE core.daily_report_days (
  job_id uuid NOT NULL REFERENCES core.projects(id) ON DELETE CASCADE,
  report_date date NOT NULL,
  lead_id uuid REFERENCES core.users(id),
  attendee_ids uuid[] NOT NULL DEFAULT '{}',
  assigned_by uuid REFERENCES core.users(id),
  assigned_at timestamptz,
  revision integer NOT NULL DEFAULT 0,
  PRIMARY KEY(job_id, report_date),
  CHECK (lead_id IS NULL OR lead_id = ANY(attendee_ids))
);
--> statement-breakpoint
CREATE INDEX report_days_date_idx ON core.daily_report_days(report_date);
--> statement-breakpoint
CREATE TABLE core.daily_report_notes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id uuid NOT NULL REFERENCES core.projects(id) ON DELETE CASCADE,
  report_date date NOT NULL,
  author_id uuid NOT NULL REFERENCES core.users(id),
  author_name text NOT NULL,
  request_id uuid NOT NULL,
  text text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE UNIQUE INDEX report_note_replay_idx ON core.daily_report_notes(author_id, request_id);
--> statement-breakpoint
CREATE INDEX report_notes_day_idx ON core.daily_report_notes(job_id, report_date);
--> statement-breakpoint
CREATE TABLE core.daily_report_issues (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id uuid NOT NULL REFERENCES core.projects(id) ON DELETE CASCADE,
  report_id uuid NOT NULL REFERENCES core.daily_reports(id) ON DELETE CASCADE,
  kind text NOT NULL,
  description text NOT NULL,
  quantity integer NOT NULL DEFAULT 1 CHECK (quantity > 0),
  note text,
  owner_id uuid NOT NULL REFERENCES core.users(id),
  due_date date NOT NULL,
  request_id uuid REFERENCES core.lifecycle_purchase_requests(id),
  change_item_id uuid REFERENCES core.change_order_items(id),
  revision integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  resolved_by uuid REFERENCES core.users(id),
  withdrawn_at timestamptz
);
--> statement-breakpoint
CREATE INDEX report_issues_job_idx ON core.daily_report_issues(job_id, report_id);
--> statement-breakpoint
CREATE INDEX report_issues_owner_idx ON core.daily_report_issues(owner_id, due_date)
  WHERE resolved_at IS NULL AND withdrawn_at IS NULL;
--> statement-breakpoint
-- One stand-alone meter for field formatting. No raw transcript, audio or credentials.
CREATE TABLE core.daily_report_dictations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  author_id uuid NOT NULL REFERENCES core.users(id),
  report_date date NOT NULL,
  fingerprint text NOT NULL,
  job_ids uuid[] NOT NULL,
  model text NOT NULL,
  status text NOT NULL DEFAULT 'reserved',
  reserved_micros integer NOT NULL,
  cost_micros integer,
  input_tokens integer,
  output_tokens integer,
  cached_tokens integer,
  drafts jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE UNIQUE INDEX report_dictation_replay_idx ON core.daily_report_dictations(author_id, fingerprint);
--> statement-breakpoint
CREATE INDEX report_dictation_date_idx ON core.daily_report_dictations(created_at);
