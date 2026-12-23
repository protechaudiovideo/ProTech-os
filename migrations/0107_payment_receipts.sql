-- The processing notice and settled receipt are distinct emails. Nothing
-- here changes or queues an existing payment, and no message content is saved.
CREATE TABLE core.payment_receipts (
  payment_id uuid NOT NULL REFERENCES core.payments(id),
  phase text NOT NULL CHECK (phase IN ('processing','paid')),
  state text NOT NULL CHECK (state IN ('sending','sent','held','uncertain','recorded')),
  started_at timestamptz,
  finished_at timestamptz,
  provider_id text,
  detail text,
  PRIMARY KEY (payment_id, phase),
  CHECK (state <> 'sent' OR (provider_id IS NOT NULL AND btrim(provider_id) <> '')),
  CHECK (state <> 'sending' OR started_at IS NOT NULL)
);
