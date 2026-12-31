-- Future signups only. Never seed this from the invoice or contract history.
-- One durable claim per agreement. An interrupted send needs provider review.
CREATE TABLE core.service_membership_confirmations (
  contract_id uuid PRIMARY KEY REFERENCES core.service_contracts(id),
  version integer NOT NULL,
  recipient text NOT NULL,
  livemode boolean NOT NULL,
  state text NOT NULL DEFAULT 'waiting' CHECK (state IN ('waiting','sending','held','uncertain','sent')),
  invoice_ref text UNIQUE REFERENCES core.service_ledger(invoice_ref),
  provider_ref text UNIQUE,
  detail text,
  signed_at timestamptz NOT NULL DEFAULT now(),
  attempted_at timestamptz,
  finished_at timestamptz,
  CHECK (state <> 'sent' OR (provider_ref IS NOT NULL AND finished_at IS NOT NULL)),
  CHECK (state NOT IN ('sending','sent','uncertain') OR (attempted_at IS NOT NULL AND invoice_ref IS NOT NULL))
);
