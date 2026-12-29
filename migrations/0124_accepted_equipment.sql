-- Start at deployment. Existing acceptances require an explicit, job-scoped preview and confirmation.
ALTER TABLE core.dt_sync_control ADD COLUMN equipment_since timestamptz NOT NULL DEFAULT now();
--> statement-breakpoint
-- Preserve successful source receipts even if a list is later removed.
CREATE TABLE projects.accepted_equipment (
  source_id text PRIMARY KEY,
  quote_id text NOT NULL UNIQUE,
  job_id uuid NOT NULL UNIQUE,
  project_id varchar NOT NULL UNIQUE,
  run_id integer NOT NULL,
  review_orders boolean NOT NULL,
  source_sealed text NOT NULL,
  quote_sealed text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
