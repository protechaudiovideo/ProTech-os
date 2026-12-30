-- The journal is separate from the lead's official, work-generating daily report.
-- Preserve one encrypted original per Slack post, even when it covers several stops.
CREATE TABLE projects.field_report_sources (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  channel text NOT NULL,
  slack_ts text NOT NULL,
  sealed_post text NOT NULL,
  UNIQUE (channel, slack_ts)
);
--> statement-breakpoint
CREATE TABLE projects.field_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  report_date date NOT NULL,
  title text NOT NULL,
  sections jsonb NOT NULL CHECK (jsonb_typeof(sections) = 'object'),
  author_name text NOT NULL,
  author_id uuid REFERENCES core.users(id) ON DELETE SET NULL,
  created_by_id uuid REFERENCES core.users(id) ON DELETE SET NULL,
  updated_by_id uuid REFERENCES core.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  request_id uuid,
  request_hash text,
  source_id uuid REFERENCES projects.field_report_sources(id),
  part integer,
  source_date date,
  -- Use the most specific destination. Project and job ancestry is resolved
  -- live. A removed destination returns the entry to private office review.
  project_id varchar REFERENCES projects.projects(id) ON DELETE SET NULL,
  job_id uuid REFERENCES core.projects(id) ON DELETE SET NULL,
  customer_id uuid REFERENCES core.customers(id) ON DELETE SET NULL,
  CHECK (num_nonnulls(project_id, job_id, customer_id) <= 1),
  CHECK ((source_id IS NULL AND part IS NULL AND source_date IS NULL) OR (source_id IS NOT NULL AND source_date IS NOT NULL AND part IS NOT NULL AND part > 0)),
  UNIQUE (source_id, part),
  UNIQUE (created_by_id, request_id)
);
--> statement-breakpoint
CREATE INDEX field_reports_day_idx ON projects.field_reports (report_date DESC, created_at DESC, id DESC);
--> statement-breakpoint
CREATE INDEX field_reports_project_idx ON projects.field_reports (project_id);
--> statement-breakpoint
CREATE INDEX field_reports_job_idx ON projects.field_reports (job_id);
--> statement-breakpoint
CREATE INDEX field_reports_customer_idx ON projects.field_reports (customer_id);
