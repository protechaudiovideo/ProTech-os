-- Forward-only. Draft snapshots contain selected rows, never prices, contact data, notes or transcripts.
CREATE TABLE proposals.estimating_baselines (
  quote_id text PRIMARY KEY REFERENCES proposals.quotes(id) ON DELETE CASCADE,
  origin_id text NOT NULL,
  lines jsonb NOT NULL,
  corrections jsonb NOT NULL DEFAULT '[]'::jsonb,
  revision bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE proposals.estimating_edits (
  quote_id text NOT NULL REFERENCES proposals.estimating_baselines(quote_id) ON DELETE CASCADE,
  revision bigint NOT NULL,
  actor_id text NOT NULL,
  changes jsonb NOT NULL,
  saved_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (quote_id, revision)
);
--> statement-breakpoint
CREATE TABLE proposals.estimating_decisions (
  tenant_id text NOT NULL REFERENCES proposals.tenants(id),
  pattern_key text NOT NULL,
  decision text NOT NULL CHECK (decision IN ('approved','rejected')),
  revision bigint NOT NULL,
  summary text NOT NULL,
  PRIMARY KEY (tenant_id, pattern_key)
);
