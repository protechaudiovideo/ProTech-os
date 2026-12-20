-- Internal evidence and the minimal line snapshots needed for exact-version undo.
CREATE TABLE core.engineering_decisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  quote_id text NOT NULL REFERENCES proposals.quotes(id) ON DELETE CASCADE,
  quote_rev bigint NOT NULL,
  visibility text NOT NULL,
  actor_id uuid REFERENCES core.users(id) ON DELETE SET NULL,
  action text NOT NULL CHECK (action IN ('presented','apply','undo','request','decline','dismiss','manual-test')),
  token text NOT NULL,
  design text NOT NULL,
  summary text NOT NULL,
  preview jsonb,
  test jsonb,
  restore jsonb,
  result_rev bigint,
  reverses uuid REFERENCES core.engineering_decisions(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(quote_id, token)
);
--> statement-breakpoint
CREATE INDEX engineering_decisions_quote_history ON core.engineering_decisions(quote_id, created_at DESC);
