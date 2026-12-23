-- One stable provider message can have one routing decision. Keep the evidence
-- if a related customer, callback or ticket is removed.
CREATE TABLE core.sales_inquiries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  channel text NOT NULL CHECK (channel IN ('website','email','missed_call','text')),
  origin text NOT NULL CHECK (origin IN ('staff','gmail','justcall')),
  source_id text NOT NULL,
  source_key text NOT NULL UNIQUE,
  received_at timestamptz NOT NULL,
  facts jsonb NOT NULL,
  state text NOT NULL CHECK (state IN ('review','lead','project','service','dismissed')),
  reason text NOT NULL,
  customer_id uuid REFERENCES core.customers(id) ON DELETE SET NULL,
  lead_id uuid REFERENCES core.leads(id) ON DELETE SET NULL,
  project_id uuid REFERENCES core.projects(id) ON DELETE SET NULL,
  ticket_id uuid REFERENCES core.service_tickets(id) ON DELETE SET NULL,
  resolved_by uuid REFERENCES core.users(id) ON DELETE SET NULL,
  resolved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (lead_id IS NULL OR state='lead'),
  CHECK (project_id IS NULL OR state='project'),
  CHECK (ticket_id IS NULL OR state='service')
);
--> statement-breakpoint
CREATE INDEX sales_inquiries_state_idx ON core.sales_inquiries(state, received_at, id);
--> statement-breakpoint
CREATE INDEX sales_inquiries_lead_idx ON core.sales_inquiries(lead_id, received_at);
--> statement-breakpoint
CREATE INDEX sales_inquiries_project_idx ON core.sales_inquiries(project_id, received_at);
--> statement-breakpoint
CREATE INDEX sales_inquiries_source_idx ON core.sales_inquiries(origin, source_id);
--> statement-breakpoint
CREATE INDEX sales_inquiries_customer_idx ON core.sales_inquiries(customer_id, received_at);
--> statement-breakpoint
CREATE TABLE core.inquiry_feeds (
  environment text NOT NULL,
  channel text NOT NULL CHECK (channel IN ('website','email','missed_call','text')),
  enabled boolean NOT NULL DEFAULT false,
  configured_by uuid REFERENCES core.users(id) ON DELETE SET NULL,
  configured_at timestamptz NOT NULL DEFAULT now(),
  label text,
  label_id text,
  checked_through timestamptz,
  last_success_at timestamptz,
  last_received_at timestamptz,
  last_failure_at timestamptz,
  failure text,
  PRIMARY KEY(environment, channel)
);
