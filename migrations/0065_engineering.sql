-- Advisory only. Separate from quotes and published customer records. No backfill.
CREATE TABLE core.engineering_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id text NOT NULL,
  quote_id text NOT NULL REFERENCES proposals.quotes(id) ON DELETE CASCADE,
  visibility text NOT NULL,
  author_id uuid NOT NULL,
  fingerprint text NOT NULL,
  revision uuid NOT NULL DEFAULT gen_random_uuid(),
  quote_rev bigint NOT NULL,
  notes text NOT NULL DEFAULT '',
  answers jsonb NOT NULL DEFAULT '{}',
  result jsonb NOT NULL,
  status text NOT NULL CHECK (status IN ('local','queued','researching','completed','failed')),
  checked_at timestamptz NOT NULL DEFAULT now(),
  next_check timestamptz NOT NULL DEFAULT now(),
  UNIQUE(tenant_id, quote_id, visibility)
);
--> statement-breakpoint
CREATE INDEX engineering_pending ON core.engineering_reviews(status,next_check);
--> statement-breakpoint
CREATE TABLE core.engineering_settings (
  environment text PRIMARY KEY,
  sealed_key text,
  enabled boolean NOT NULL DEFAULT false,
  auto boolean NOT NULL DEFAULT false,
  monthly_limit integer NOT NULL DEFAULT 0 CHECK (monthly_limit BETWEEN 0 AND 500)
);
--> statement-breakpoint
-- Count reservations even after cancellation or removal of a quote. No prompt or response bodies.
CREATE TABLE core.engineering_runs (
  id uuid PRIMARY KEY,
  environment text NOT NULL,
  model text NOT NULL,
  started_at timestamptz NOT NULL DEFAULT now(),
  outcome text NOT NULL DEFAULT 'started',
  input_tokens integer,
  output_tokens integer,
  searches integer
);
--> statement-breakpoint
CREATE INDEX engineering_budget ON core.engineering_runs(environment,started_at);
--> statement-breakpoint
CREATE TABLE core.engineering_lessons (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  review_id uuid NOT NULL REFERENCES core.engineering_reviews(id) ON DELETE CASCADE,
  product_id text NOT NULL,
  identity text NOT NULL,
  lesson jsonb NOT NULL
);
--> statement-breakpoint
CREATE INDEX engineering_products ON core.engineering_lessons(product_id,identity);
--> statement-breakpoint
CREATE INDEX engineering_by_review ON core.engineering_lessons(review_id);
