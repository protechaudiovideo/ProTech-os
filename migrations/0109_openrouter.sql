-- Store credentials separately from review history. No model or scheduled research is enabled by migration.
CREATE TABLE core.openrouter_settings (
  environment text PRIMARY KEY,
  settings jsonb NOT NULL,
  sealed_key text,
  remaining_cents bigint,
  credits_cents bigint
);
--> statement-breakpoint
CREATE TABLE core.openrouter_runs (
  id uuid PRIMARY KEY,
  environment text NOT NULL,
  task text NOT NULL CHECK (task IN ('products', 'tests')),
  request_key text NOT NULL,
  estimate_id text,
  query text NOT NULL,
  model text NOT NULL,
  status text NOT NULL CHECK (status IN ('running','completed','failed')),
  reserved_micros int NOT NULL CHECK (reserved_micros >= 0),
  cost_micros bigint CHECK (cost_micros >= 0),
  started_at timestamptz NOT NULL DEFAULT now(),
  result jsonb,
  error text,
  UNIQUE (environment, request_key)
);
--> statement-breakpoint
CREATE INDEX openrouter_usage ON core.openrouter_runs(environment, started_at DESC);
--> statement-breakpoint
CREATE INDEX openrouter_products ON core.openrouter_runs(environment, lower(query), started_at DESC) WHERE task = 'products';
