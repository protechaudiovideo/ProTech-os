-- Private per-mailbox work list. No message bodies, links, credentials or customers.
CREATE TABLE protrack.mail_intake (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id varchar NOT NULL REFERENCES protrack.users(id) ON DELETE RESTRICT,
  mailbox text NOT NULL,
  message_id text NOT NULL,
  discovered_at timestamptz NOT NULL DEFAULT now(),
  received_at timestamptz,
  attempts integer NOT NULL DEFAULT 0,
  state text NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','done','error','portal','missing','validation','split','linked','dismissed')),
  source text,
  order_ref text,
  shipment_hash text,
  package_id varchar REFERENCES protrack.packages(id) ON DELETE SET NULL,
  UNIQUE(user_id,mailbox,message_id)
);
--> statement-breakpoint
CREATE INDEX mail_intake_work ON protrack.mail_intake(user_id,mailbox,state,discovered_at);
