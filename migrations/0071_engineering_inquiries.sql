-- A private supplier thread lives only as long as the proposal review.
CREATE TABLE core.engineering_inquiries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  environment text NOT NULL,
  review_id uuid NOT NULL REFERENCES core.engineering_reviews(id) ON DELETE CASCADE,
  finding_id text NOT NULL,
  version integer NOT NULL DEFAULT 1,
  draft jsonb NOT NULL,
  events jsonb NOT NULL DEFAULT '[]'::jsonb,
  state text NOT NULL CHECK (state IN ('draft','sending','uncertain','failed','sent','reply','closed')),
  due_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  poll_at timestamptz,
  poll_error boolean NOT NULL DEFAULT false,
  UNIQUE (environment, review_id, finding_id)
);
--> statement-breakpoint
CREATE INDEX engineering_inquiries_poll ON core.engineering_inquiries(environment, poll_at) WHERE poll_at IS NOT NULL;
