-- Additive only. Existing checks, time entries, leave, and Wise records stay in place.
CREATE TABLE timeclock.pay_profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id varchar NOT NULL REFERENCES timeclock.users(id),
  effective text NOT NULL,
  terms jsonb NOT NULL,
  actor text NOT NULL,
  revision bigserial NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX pay_profiles_employee ON timeclock.pay_profiles(user_id, effective);
--> statement-breakpoint
CREATE TABLE timeclock.pay_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id varchar NOT NULL REFERENCES timeclock.users(id),
  start_day text NOT NULL,
  end_day text NOT NULL,
  snapshot jsonb NOT NULL,
  approved_at timestamptz,
  approved_by text,
  CONSTRAINT pay_run_dates CHECK (end_day >= start_day),
  CONSTRAINT pay_run_approval CHECK ((approved_at IS NULL) = (approved_by IS NULL)),
  CONSTRAINT pay_run_period UNIQUE(user_id,start_day)
);
--> statement-breakpoint
-- Append-only receipts. A submitted payment may later be confirmed by the same reference.
CREATE TABLE timeclock.pay_evidence (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  record_id text NOT NULL,
  provider text NOT NULL CHECK (provider IN ('quickbooks','wise')),
  reference text NOT NULL,
  status text NOT NULL CHECK (status IN ('paid','submitted','failed','adjustment')),
  details jsonb NOT NULL,
  actor text NOT NULL,
  revision bigserial NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT pay_evidence_identity UNIQUE(provider,reference,status)
);
--> statement-breakpoint
CREATE INDEX pay_evidence_record ON timeclock.pay_evidence(record_id);
