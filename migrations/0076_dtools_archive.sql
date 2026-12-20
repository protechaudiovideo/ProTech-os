-- Read-only source evidence. No connection to invoicing, receipts, or the job pipeline.
CREATE TABLE core.dtools_archive (
  kind text NOT NULL CHECK (kind IN ('account','call','order','invoice','transaction','deposit','settlement')),
  source_key text NOT NULL,
  customer_id uuid REFERENCES core.customers(id) ON DELETE SET NULL,
  sealed text NOT NULL,
  imported_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (kind, source_key)
);
