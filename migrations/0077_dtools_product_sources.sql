-- Preserve another source ID for an existing product without duplicating the SKU
-- or replacing its price, labor, history or local edits.
CREATE TABLE core.dtools_product_sources (
  source_id text PRIMARY KEY,
  product_id uuid NOT NULL REFERENCES core.products(id) ON DELETE CASCADE,
  sealed text NOT NULL,
  linked_at timestamptz NOT NULL DEFAULT now()
);
