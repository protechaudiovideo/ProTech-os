-- Operational proof is independent of payment state and owner-only cost reviews.
-- No existing stage, milestone or invoice is interpreted as a client handover.
CREATE TABLE core.job_handovers (
  job_id uuid PRIMARY KEY REFERENCES core.projects(id) ON DELETE CASCADE,
  revision integer NOT NULL DEFAULT 0 CHECK (revision >= 0),
  trained_on date,
  training_summary text,
  programmed_on date,
  programming_summary text,
  handover_on date,
  demonstration text,
  accepted_by text,
  punch_complete_on date,
  support_owner text,
  support_on date,
  debrief text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((trained_on IS NULL) = (training_summary IS NULL)),
  CHECK ((programmed_on IS NULL) = (programming_summary IS NULL)),
  CHECK ((support_on IS NULL) = (support_owner IS NULL)),
  CHECK ((handover_on IS NULL) = (demonstration IS NULL)),
  CHECK ((handover_on IS NULL) = (accepted_by IS NULL)),
  CHECK (handover_on IS NULL OR (
    trained_on IS NOT NULL AND programmed_on IS NOT NULL AND
    handover_on >= trained_on AND handover_on >= programmed_on)),
  CHECK (punch_complete_on IS NULL OR (handover_on IS NOT NULL AND punch_complete_on >= handover_on))
);
--> statement-breakpoint
CREATE TABLE core.job_punch_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id uuid NOT NULL REFERENCES core.job_handovers(job_id) ON DELETE CASCADE,
  action text NOT NULL,
  owner_id uuid NOT NULL REFERENCES core.users(id),
  due_date date NOT NULL,
  blocking boolean NOT NULL,
  resolved_on date,
  resolution text,
  resolved_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((resolved_on IS NULL) = (resolution IS NULL)),
  CHECK ((resolved_on IS NULL) = (resolved_by IS NULL))
);
--> statement-breakpoint
CREATE INDEX job_punch_open_idx ON core.job_punch_items(owner_id, due_date) WHERE resolved_on IS NULL;
--> statement-breakpoint
CREATE INDEX job_punch_by_job_idx ON core.job_punch_items(job_id, due_date);
--> statement-breakpoint
CREATE TABLE core.job_handover_events (
  job_id uuid NOT NULL REFERENCES core.job_handovers(job_id) ON DELETE CASCADE,
  revision integer NOT NULL CHECK (revision > 0),
  operation_id uuid NOT NULL,
  fingerprint text NOT NULL,
  actor_id uuid NOT NULL,
  actor_name text NOT NULL,
  via text NOT NULL,
  event text NOT NULL,
  detail jsonb NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(job_id, revision),
  UNIQUE(job_id, operation_id)
);
--> statement-breakpoint
-- Preserve earlier reconciliations. Only owner-authorized handlers read inputs
-- and evidence here. Audit records contain identifiers and revision numbers.
CREATE TABLE core.job_profit_reviews (
  job_id uuid NOT NULL REFERENCES core.projects(id) ON DELETE CASCADE,
  revision integer NOT NULL CHECK (revision > 0),
  owner_id uuid NOT NULL,
  inputs jsonb NOT NULL,
  evidence jsonb NOT NULL,
  source_revision text NOT NULL,
  finalized boolean NOT NULL DEFAULT false,
  reviewed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(job_id, revision)
);
