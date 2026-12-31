-- A missing row permits automatic matching. A NULL product is an explicit opt-out.
-- Removing a catalog entry must never remove stock or silently pick a replacement.
CREATE TABLE inventory.catalog_links (
  item_id varchar PRIMARY KEY REFERENCES inventory.items(id) ON DELETE CASCADE,
  product_id uuid REFERENCES core.products(id) ON DELETE SET NULL
);
--> statement-breakpoint
CREATE INDEX inventory_catalog_links_product_idx ON inventory.catalog_links(product_id);
