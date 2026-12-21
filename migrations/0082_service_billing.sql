-- Prior schedules used fuzzy matching (including "final"). Only an explicit new
-- designation can ever start service. No backfill or change to old invoice status.
ALTER TABLE core.invoice_milestones ADD COLUMN is_service_completion boolean NOT NULL DEFAULT false;
--> statement-breakpoint
CREATE TABLE core.service_billing_work (
  contract_id uuid PRIMARY KEY REFERENCES core.service_contracts(id),
  state text NOT NULL DEFAULT 'pending', reason text, checked_at timestamptz,
  activation_key text UNIQUE, attempted_at timestamptz, target_customer text,
  stripe_account text, livemode boolean, authorized_version integer,
  first_due date, first_paid date, last_checked_invoice text,
  CHECK ((activation_key IS NULL) = (attempted_at IS NULL))
);
--> statement-breakpoint
CREATE TABLE core.service_ledger (
  invoice_ref text PRIMARY KEY, subscription_ref text NOT NULL, intent_ref text, charge_ref text,
  contract_id uuid NOT NULL REFERENCES core.service_contracts(id),
  site_id uuid NOT NULL REFERENCES core.service_sites(id), livemode boolean NOT NULL,
  period_start date NOT NULL, period_end date NOT NULL, status text NOT NULL,
  gross_cents integer NOT NULL, discount_cents integer NOT NULL, tax_cents integer NOT NULL,
  due_cents integer NOT NULL, paid_cents integer NOT NULL, refund_cents integer NOT NULL,
  fee_cents integer, net_cents integer, paid_at timestamptz, reconciled_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX service_ledger_contract_idx ON core.service_ledger(contract_id,period_start);
--> statement-breakpoint
CREATE INDEX service_ledger_intent_idx ON core.service_ledger(intent_ref);
--> statement-breakpoint
CREATE TABLE core.service_billing_history (
  id bigserial PRIMARY KEY, contract_id uuid NOT NULL REFERENCES core.service_contracts(id),
  action text NOT NULL, ref text, status text, recorded_at timestamptz NOT NULL DEFAULT now()
);
