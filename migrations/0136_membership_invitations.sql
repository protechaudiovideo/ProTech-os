-- Staging is deliberately separate from agreements, the scheduled billing worker
-- and message delivery. Only a signed-in administrator can issue a private link.
CREATE TABLE core.service_invitations (
  id uuid PRIMARY KEY,
  site_id uuid NOT NULL REFERENCES core.service_sites(id),
  plan jsonb NOT NULL,
  recipient text NOT NULL,
  note text NOT NULL,
  billed_through date,
  monthly_request text,
  actor_id uuid NOT NULL REFERENCES core.users(id),
  discarded_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  contract_id uuid UNIQUE REFERENCES core.service_contracts(id),
  CHECK (plan->>'cadence'='annual' OR (plan->>'cadence'='monthly' AND monthly_request IS NOT NULL))
);
CREATE UNIQUE INDEX service_invitations_open ON core.service_invitations(site_id) WHERE contract_id IS NULL AND discarded_at IS NULL;
