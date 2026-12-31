-- A handoff is a review flag on one saved plan, never an order or a stock reservation.
-- Retain the original job key even if a job link is removed, so the old review cannot
-- appear under a different client. The materials list owns the plan.
CREATE TABLE projects.conduit_plans (
  project_id varchar PRIMARY KEY REFERENCES projects.projects(id) ON DELETE CASCADE,
  version integer NOT NULL CHECK (version > 0),
  runs jsonb NOT NULL CHECK (jsonb_typeof(runs) = 'array' AND jsonb_array_length(runs) <= 50),
  job_id uuid,
  calculation_key text NOT NULL,
  updated_by uuid REFERENCES core.users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  queued_at timestamptz
);
--> statement-breakpoint
CREATE INDEX conduit_review_idx ON projects.conduit_plans(queued_at, project_id) WHERE queued_at IS NOT NULL;
