-- Room plans are independent of calendar holds. A date change expires dispatch
-- confirmations without erasing field work. A technical revision requires new proof.
CREATE TABLE core.field_visits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id uuid NOT NULL REFERENCES core.projects(id) ON DELETE CASCADE,
  property_id uuid REFERENCES core.properties(id) ON DELETE SET NULL,
  room_key text NOT NULL,
  room text NOT NULL,
  phase text NOT NULL CHECK (phase IN ('initial','prewire','pre_drywall','trim','install','programming','commissioning','service')),
  visit_date date NOT NULL,
  crew_user_ids uuid[] NOT NULL DEFAULT '{}',
  manager_id uuid REFERENCES core.users(id) ON DELETE SET NULL,
  plan jsonb NOT NULL,
  fingerprint text NOT NULL,
  revision uuid NOT NULL DEFAULT gen_random_uuid(),
  schedule_revision uuid NOT NULL DEFAULT gen_random_uuid(),
  version uuid NOT NULL DEFAULT gen_random_uuid(),
  cancelled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX field_visits_job ON core.field_visits(job_id,visit_date);
--> statement-breakpoint
CREATE INDEX field_visits_day ON core.field_visits(visit_date) WHERE cancelled_at IS NULL;
--> statement-breakpoint
CREATE TABLE core.field_evidence (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sequence bigserial NOT NULL,
  visit_id uuid NOT NULL REFERENCES core.field_visits(id) ON DELETE CASCADE,
  revision uuid NOT NULL,
  basis text NOT NULL,
  check_id text NOT NULL,
  label text NOT NULL,
  outcome text NOT NULL CHECK (outcome IN ('planned','cancelled','passed','failed','pending')),
  note text NOT NULL,
  photos uuid[] NOT NULL DEFAULT '{}',
  signer text,
  owner_id uuid REFERENCES core.users(id) ON DELETE SET NULL,
  due_date date,
  snapshot jsonb,
  author_id uuid NOT NULL,
  author text NOT NULL,
  via text NOT NULL,
  request_id uuid NOT NULL,
  request_digest text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT field_evidence_assignment CHECK (outcome NOT IN ('pending','failed') OR due_date IS NOT NULL)
);
--> statement-breakpoint
CREATE UNIQUE INDEX field_evidence_replay ON core.field_evidence(author_id,request_id);
--> statement-breakpoint
CREATE INDEX field_evidence_history ON core.field_evidence(visit_id,sequence);
