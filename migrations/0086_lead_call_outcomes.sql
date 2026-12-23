-- A reminder can be moved or checked off without a conversation. Keep each
-- explicitly recorded outcome and its retry or consultation tied to one lead.
CREATE TABLE core.lead_call_outcomes (
  id uuid PRIMARY KEY,
  lead_id uuid NOT NULL REFERENCES core.leads(id) ON DELETE CASCADE,
  actor_user_id uuid NOT NULL,
  request_fingerprint text NOT NULL,
  outcome text NOT NULL CHECK (outcome IN ('booked', 'no_answer', 'call_later', 'waiting', 'pass')),
  note text,
  retry_on date,
  visit_on date,
  follow_up_id uuid REFERENCES core.follow_ups(id) ON DELETE SET NULL,
  property_id uuid REFERENCES core.properties(id) ON DELETE SET NULL,
  opportunity_id text REFERENCES proposals.opportunities(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((outcome = 'booked') = (opportunity_id IS NOT NULL)),
  CHECK ((outcome IN ('no_answer', 'call_later', 'waiting')) = (retry_on IS NOT NULL)),
  CHECK (visit_on IS NULL OR outcome = 'booked')
);
--> statement-breakpoint
CREATE INDEX lead_call_outcomes_lead_idx ON core.lead_call_outcomes(lead_id, created_at);
--> statement-breakpoint
CREATE INDEX follow_ups_lead_idx ON core.follow_ups(lead_id, due_on);
--> statement-breakpoint
CREATE INDEX lead_call_outcomes_opportunity_idx ON core.lead_call_outcomes(opportunity_id) WHERE opportunity_id IS NOT NULL;
