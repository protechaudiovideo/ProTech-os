-- Photos classification only. No customer, invoice or project ownership changes.
CREATE TABLE core.photo_work_confirmations (
  customer_id uuid PRIMARY KEY REFERENCES core.customers(id) ON DELETE CASCADE,
  basis text NOT NULL CHECK (basis IN ('confirmed', 'invoice_review')),
  confirmed_by uuid REFERENCES core.users(id) ON DELETE SET NULL,
  confirmed_at timestamptz NOT NULL DEFAULT now()
);
