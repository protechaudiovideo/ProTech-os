-- Drafts have no pathway to automated vendor claims or carrier purchases.
CREATE TABLE purchasing.native_returns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  requested_by uuid NOT NULL REFERENCES core.users(id),
  source text NOT NULL CHECK (source IN ('app','slack')),
  source_key text UNIQUE,
  ledger_id uuid,
  order_line_id uuid,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','approved','label_ready','shipped','closed','cancelled')),
  details jsonb NOT NULL,
  label_file_id uuid REFERENCES core.files(id),
  label_sha text UNIQUE,
  package_id text UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE UNIQUE INDEX native_return_open_line ON purchasing.native_returns (ledger_id)
  WHERE ledger_id IS NOT NULL AND status NOT IN ('closed','cancelled');
--> statement-breakpoint
CREATE UNIQUE INDEX native_return_open_order_line ON purchasing.native_returns (order_line_id)
  WHERE order_line_id IS NOT NULL AND status NOT IN ('closed','cancelled');
--> statement-breakpoint
CREATE INDEX native_return_owner_idx ON purchasing.native_returns(requested_by, created_at DESC);
--> statement-breakpoint
-- Persist only qualifying messages and their thread updates. Event retries are idempotent.
CREATE TABLE purchasing.return_slack_events (
  event_id text PRIMARY KEY,
  draft_id uuid NOT NULL REFERENCES purchasing.native_returns(id),
  message_ts text NOT NULL,
  event_ts text NOT NULL,
  actor_id uuid NOT NULL REFERENCES core.users(id),
  body text NOT NULL
);
--> statement-breakpoint
CREATE INDEX return_slack_message_idx ON purchasing.return_slack_events(draft_id, message_ts, event_ts DESC);
