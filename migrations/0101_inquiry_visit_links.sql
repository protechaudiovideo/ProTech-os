-- Minimal local pointers to consultation attendees seen during a complete
-- calendar refresh. No guest list or calendar content is copied into CRM.
CREATE TABLE core.inquiry_visit_links (
  environment text NOT NULL,
  event_id varchar NOT NULL REFERENCES autosms.events(id) ON DELETE CASCADE,
  customer_id uuid REFERENCES core.customers(id) ON DELETE CASCADE,
  inquiry_id uuid REFERENCES core.sales_inquiries(id) ON DELETE CASCADE,
  observed_at timestamptz NOT NULL DEFAULT now(),
  CHECK (num_nonnulls(customer_id, inquiry_id) = 1)
);
--> statement-breakpoint
CREATE UNIQUE INDEX inquiry_visit_customer_idx ON core.inquiry_visit_links(environment, customer_id, event_id);
--> statement-breakpoint
CREATE UNIQUE INDEX inquiry_visit_inquiry_idx ON core.inquiry_visit_links(environment, inquiry_id, event_id);
--> statement-breakpoint
CREATE INDEX inquiry_visit_event_idx ON core.inquiry_visit_links(event_id);
