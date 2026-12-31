ALTER TABLE core.staff_feedback ADD COLUMN feature_client_id uuid;
--> statement-breakpoint
CREATE UNIQUE INDEX staff_feedback_feature_retry_idx ON core.staff_feedback(author_id, feature_client_id)
  WHERE feature_client_id IS NOT NULL;
--> statement-breakpoint
CREATE TABLE core.feedback_development (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  feedback_id uuid NOT NULL REFERENCES core.staff_feedback(id),
  owner_id uuid NOT NULL REFERENCES core.users(id),
  client_id uuid NOT NULL,
  revision text NOT NULL,
  kind text NOT NULL,
  status text NOT NULL,
  instructions text NOT NULL DEFAULT '',
  snapshot jsonb NOT NULL,
  worker_token_id uuid REFERENCES core.api_tokens(id),
  worker_id uuid,
  lease uuid,
  lease_until timestamptz,
  thread_id uuid,
  summary text NOT NULL DEFAULT '',
  demo_sha text,
  production_sha text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT feedback_development_state CHECK (
    (kind = 'plan' AND status IN ('queued', 'planning', 'planned', 'blocked')) OR
    (kind = 'build' AND status IN ('queued', 'building', 'testing', 'releasing', 'live', 'blocked')) OR
    (kind = 'decline' AND status = 'declined')
  ),
  CONSTRAINT feedback_development_lease CHECK (
    (status IN ('planning', 'building', 'testing', 'releasing')) = (lease_until IS NOT NULL)
    AND (lease_until IS NULL OR (lease IS NOT NULL AND worker_id IS NOT NULL))
  ),
  CONSTRAINT feedback_development_binding CHECK ((kind = 'decline') = (worker_token_id IS NULL)),
  CONSTRAINT feedback_development_release CHECK (status <> 'live' OR
    (demo_sha IS NOT NULL AND production_sha IS NOT NULL AND thread_id IS NOT NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX feedback_development_retry_idx ON core.feedback_development(owner_id, client_id);
--> statement-breakpoint
CREATE UNIQUE INDEX feedback_development_revision_idx ON core.feedback_development(feedback_id, revision);
--> statement-breakpoint
CREATE INDEX feedback_development_history_idx ON core.feedback_development(feedback_id, created_at, id);
--> statement-breakpoint
CREATE INDEX feedback_development_work_idx ON core.feedback_development(owner_id, status, created_at);
--> statement-breakpoint
CREATE UNIQUE INDEX feedback_development_active_idx ON core.feedback_development(owner_id) WHERE lease_until IS NOT NULL;
