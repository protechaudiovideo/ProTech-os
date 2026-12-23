-- Preserve signed documents, historic approvals and all existing delivery switches.
ALTER TABLE core.change_orders ADD COLUMN field_costs jsonb, ADD COLUMN reviewed_site jsonb;
ALTER TABLE core.change_order_items ADD COLUMN review jsonb;
ALTER TABLE core.client_documents ADD COLUMN signing_total_cents bigint;
ALTER TABLE core.client_comms
  ADD COLUMN audience text NOT NULL DEFAULT 'client',
  ADD COLUMN contact_id uuid,
  ADD COLUMN context_version text,
  ADD COLUMN reviewed_version text,
  ADD COLUMN reviewed_by_id uuid,
  ADD COLUMN reviewed_at timestamptz,
  ADD COLUMN provider_id text,
  ADD COLUMN delivered_at timestamptz;
-- Only a token digest is retained. One form can create at most one sealed job login.
CREATE TABLE core.job_access_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id uuid NOT NULL REFERENCES core.projects(id) ON DELETE CASCADE,
  customer_id uuid NOT NULL REFERENCES core.customers(id) ON DELETE CASCADE,
  property_id uuid,
  kind text NOT NULL CHECK (kind IN ('app', 'wifi', 'device')),
  token_hash text UNIQUE NOT NULL,
  created_by_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  submitted_at timestamptz,
  login_id uuid UNIQUE REFERENCES core.job_logins(id) ON DELETE SET NULL
);
CREATE INDEX job_access_requests_job_idx ON core.job_access_requests (job_id);
ALTER TABLE core.job_logins ADD COLUMN expires_at timestamptz;
