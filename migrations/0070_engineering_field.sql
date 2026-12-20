CREATE TABLE IF NOT EXISTS core.engineering_field (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id uuid NOT NULL REFERENCES core.projects(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES core.users(id) ON DELETE CASCADE,
  request_id uuid NOT NULL,
  parent_id uuid REFERENCES core.engineering_field(id) ON DELETE SET NULL,
  question text NOT NULL,
  model_names text[] NOT NULL DEFAULT '{}',
  photo_ids uuid[] NOT NULL DEFAULT '{}',
  guides jsonb NOT NULL DEFAULT '[]',
  answer text,
  error text,
  outcome text CHECK (outcome IN ('worked', 'stuck', 'different')),
  fix text,
  resolved_at timestamptz,
  report_date date,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, job_id, request_id)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS engineering_field_history ON core.engineering_field(user_id, job_id, created_at);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS engineering_field_resolutions ON core.engineering_field(resolved_at) WHERE resolved_at IS NOT NULL;
