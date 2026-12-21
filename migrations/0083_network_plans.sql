-- Internal engineering only. No portal payloads or backfill of historical proposals.
CREATE TABLE core.network_plans (
  quote_id text NOT NULL REFERENCES proposals.quotes(id) ON DELETE CASCADE,
  revision bigint NOT NULL,
  generation bigint NOT NULL DEFAULT 0,
  basis text NOT NULL,
  plan jsonb NOT NULL,
  result jsonb NOT NULL,
  applied boolean NOT NULL DEFAULT false,
  stale boolean NOT NULL DEFAULT false,
  saved_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (quote_id, revision)
);
