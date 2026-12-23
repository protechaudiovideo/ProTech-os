-- Discussion state belongs to one presentation. Contact, signature and invoice records stay separate.
CREATE TABLE core.proposal_conversations (
  quote_id text PRIMARY KEY REFERENCES proposals.quotes(id) ON DELETE CASCADE,
  quote_rev bigint NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  action text NOT NULL CHECK (action IN ('reviewed','booked','missed','contacted','replied','stop')),
  next_on date,
  silent_since date,
  actor_id uuid NOT NULL REFERENCES core.users(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((action IN ('booked','reviewed','missed','contacted')) = (next_on IS NOT NULL))
);
--> statement-breakpoint
-- PM examples are drafts for the handbook. No job data or automatic publication.
CREATE TABLE core.field_standard_examples (
  topic text PRIMARY KEY,
  example text NOT NULL,
  check_for text NOT NULL,
  rework text NOT NULL,
  actor_id uuid NOT NULL REFERENCES core.users(id),
  recorded_on date NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);
