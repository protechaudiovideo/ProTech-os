-- Hide retired products from new proposals without affecting existing line snapshots.
ALTER TABLE proposals.products ADD COLUMN is_active boolean NOT NULL DEFAULT true;
--> statement-breakpoint
-- The three-foot cable had a ten-foot ordering code. Use its existing model as
-- the quote catalog key until an exact part is confirmed. Preserve historical lines.
UPDATE proposals.products AS p
SET sku = model, sku_norm = lower(model),
    supplier_sku = CASE WHEN supplier_sku = sku THEN '' ELSE supplier_sku END,
    search_text = replace(search_text, lower(sku), lower(model)),
    updated_at = to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
WHERE manufacturer = 'Binary' AND model = '3P XLR Female to Male Cable (3ft)'
  AND sku = 'B6-XLR-3FM-10FT' AND name = 'Binary 3-Pin XLR Cable (3 ft)'
  AND NOT EXISTS (
    SELECT 1 FROM proposals.products other WHERE other.tenant_id = p.tenant_id
    AND other.manufacturer_norm = p.manufacturer_norm AND other.sku_norm = lower(p.model)
  );
--> statement-breakpoint
-- The customer orders this box directly. Do not change existing jobs or prices.
UPDATE core.products SET is_client_supplied = true, updated_at = now()
WHERE brand = 'Xfinity' AND model = 'X1 TV Box' AND name = 'Xfinity X1 TV Box'
  AND supplier IN ('Xfinity', 'Client supplied') AND is_client_supplied IS NOT TRUE;
