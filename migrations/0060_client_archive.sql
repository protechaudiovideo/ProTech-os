-- Reference copies only. No accounting records, payment links, or sync queue entries.
CREATE TABLE core.client_archive (
  source_key text PRIMARY KEY,
  group_key text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('profile', 'invoice')),
  customer_id uuid REFERENCES core.customers(id),
  as_of date NOT NULL,
  sealed_data text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX client_archive_customer ON core.client_archive(customer_id, kind);
--> statement-breakpoint
CREATE INDEX client_archive_group ON core.client_archive(group_key);
