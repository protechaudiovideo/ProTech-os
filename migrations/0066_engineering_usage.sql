-- No review backfill or paid activation. Settings are bound to the administrator
-- who saves the allowance, separate in each deployment environment.
ALTER TABLE core.engineering_settings ADD COLUMN approver_id uuid REFERENCES core.users(id);
--> statement-breakpoint
ALTER TABLE core.engineering_reviews
  ADD COLUMN force_research boolean NOT NULL DEFAULT false,
  ADD COLUMN automatic_run boolean NOT NULL DEFAULT false,
  ADD COLUMN allowance_status text CHECK (allowance_status IN ('pending','approved','declined')),
  ADD COLUMN allowance_month text,
  ADD COLUMN allowance_requested_at timestamptz,
  ADD COLUMN allowance_environment text;
--> statement-breakpoint
CREATE INDEX engineering_waiting ON core.engineering_reviews(allowance_environment, allowance_month)
  WHERE allowance_status = 'pending';
--> statement-breakpoint
-- Totals must survive quote removal. No raw prompts, private excerpts or provider responses.
ALTER TABLE core.engineering_runs
  ADD COLUMN quote_id text,
  ADD COLUMN cost_micros bigint,
  ADD COLUMN cached_tokens integer,
  ADD COLUMN reused integer NOT NULL DEFAULT 0,
  ADD COLUMN extra boolean NOT NULL DEFAULT false,
  ADD COLUMN incomplete boolean NOT NULL DEFAULT true;
--> statement-breakpoint
CREATE TABLE core.engineering_evidence_cache (
  environment text NOT NULL,
  tenant_id text NOT NULL,
  fingerprint text NOT NULL,
  evidence jsonb NOT NULL,
  checked_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(environment,tenant_id,fingerprint)
);
--> statement-breakpoint
CREATE INDEX engineering_cache_age ON core.engineering_evidence_cache(checked_at);
--> statement-breakpoint
UPDATE core.engineering_runs SET incomplete = false
  WHERE outcome IN ('completed','superseded')
    AND input_tokens IS NOT NULL AND output_tokens IS NOT NULL AND searches IS NOT NULL;
