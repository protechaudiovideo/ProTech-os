-- Legacy drawings remain independent, editable current plans. Only a
-- deliberate copy joins a series. Folder changes never change issue status.
ALTER TABLE layout.plans
  ADD COLUMN series_id uuid,
  ADD COLUMN status text NOT NULL DEFAULT 'current' CHECK (status IN ('current','draft','previous')),
  ADD COLUMN issued boolean NOT NULL DEFAULT false,
  ADD COLUMN folder text NOT NULL DEFAULT '',
  ADD COLUMN copy_fingerprint text,
  ADD CONSTRAINT plan_issue_status CHECK ((status <> 'previous' OR issued) AND (status <> 'draft' OR NOT issued));
--> statement-breakpoint
CREATE UNIQUE INDEX layout_current_series_idx ON layout.plans (core_project_id, (coalesce(series_id, id)))
  WHERE deleted_at IS NULL AND status = 'current';
--> statement-breakpoint
CREATE TABLE layout.plan_revisions (
  plan_id uuid NOT NULL REFERENCES layout.plans(id) ON DELETE CASCADE,
  version integer NOT NULL,
  doc jsonb NOT NULL,
  updated_at timestamptz NOT NULL,
  updated_by_name text,
  PRIMARY KEY (plan_id, version)
);
