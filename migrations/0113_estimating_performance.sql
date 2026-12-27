-- Prospective only. Compare against a fully priced native consultation, never
-- a historical quote whose original scope and prices cannot be recovered.
CREATE TABLE proposals.estimating_performance (
  quote_id text PRIMARY KEY REFERENCES proposals.quotes(id) ON DELETE CASCADE,
  basis jsonb NOT NULL,
  outcome jsonb NOT NULL,
  reviewed_at timestamptz
);
--> statement-breakpoint
-- Signed-in edits only. No free text, individual prices or customer details.
CREATE TABLE proposals.estimating_adjustments (
  quote_id text NOT NULL REFERENCES proposals.estimating_performance(quote_id) ON DELETE CASCADE,
  revision bigint NOT NULL,
  categories text[] NOT NULL,
  delta_cents bigint NOT NULL,
  scope_edits jsonb,
  saved_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (quote_id, revision)
);
