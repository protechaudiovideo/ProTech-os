-- Older catalog photo copies put the original image address into source_url.
-- Keep it separately. Never replace a curated web page, photo asset or supplier.
ALTER TABLE proposals.products ADD COLUMN IF NOT EXISTS image_origin_url text NOT NULL DEFAULT '';
--> statement-breakpoint
WITH old_photos AS (
  SELECT id, manufacturer, model, sku FROM proposals.products
  WHERE tenant_id = 'protech'
    AND image_origin_url = ''
    AND (source_url LIKE 'https://files.d-tools.com/Visualizations/%'
      OR source_url LIKE 'https://dtcloudprodstorage.blob.core.windows.net/tenants/%')
), shared_pages AS (
  SELECT q.id, min(p.product_url) AS page
  FROM old_photos q JOIN core.products p
    ON p.brand = q.manufacturer AND p.model = q.model
    AND (nullif(p.part_number, '') IS NULL OR p.part_number = q.sku)
  WHERE p.is_client_supplied IS NOT TRUE
  GROUP BY q.id HAVING count(*) = 1
), variants (manufacturer, model, sku, page) AS (
  -- Exact reviewed matches whose identifiers differ across the two catalogs.
  VALUES
  ('Denon', 'HEOS Link HS2', 'DEN-HEOS-LINK', 'https://www.snapav.com/shop/en/snapav/den-heos-link'),
  ('Elite Screens', 'VMAX150UWH3-E24', 'VMAX150UWH3-E24', 'https://www.adiglobaldistribution.us/product/E8-VMA150UH3'),
  ('Halex', '23222', '23222', 'https://www.homedepot.com/p/202328185'),
  ('JBL', 'CSMA2120', 'CSMA2120', 'https://www.adiglobaldistribution.us/product/JF-CSMA2120'),
  ('Radio Design Labs (RDL)', 'DDS-BTN44', 'DDS-BTN44', 'https://www.adiglobaldistribution.us/product/rl-ddsbtn44'),
  ('Samsung', '83 Inch Class OLED S85H 4K 4K Vision AI Smart TV (2026)', 'QN83S85HAEXZA', 'https://www.samsung.com/us/tvs/oled-tv/83-inch-oled-4k-tv-s85h-sku-qn83s85haexza/'),
  ('UniFi', 'UP-Siren-PoE', 'UP-Siren-PoE', 'https://store.ui.com/us/en/products/up-siren-poe'),
  ('UniFi', 'UA-Hub-Door', 'UA-Hub-Door', 'https://store.ui.com/us/en/products/ua-hub-door'),
  ('UniFi', 'UVC-G6-180-B', '208358', 'https://store.ui.com/us/en/products/uvc-g6-180?variant=uvc-g6-180-b'),
  ('UniFi', 'UACC-GB-PLATE-W', 'Gang Box Mounting Plate', 'https://store.ui.com/us/en/products/uacc-gb-plate?variant=uacc-gb-plate-w'),
  ('UniFi', 'U-CABLE-C6-CMR', 'U-CABLE-C6-CMR', 'https://store.ui.com/us/en/products/u-cable-c6-cmr'),
  ('UniFi', 'U7-Pro-Wall-US', 'U7-PRO-WALL', 'https://store.ui.com/us/en/products/u7-pro-wall'),
  ('WattBox', 'WB-250-IPW-2', 'WB-250-IPW-2', 'https://www.snapav.com/shop/en/snapav/wb-250-ipw-2')
)
UPDATE proposals.products p
SET image_origin_url = p.source_url, source_url = coalesce(v.page, s.page, ''),
  updated_at = to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
FROM old_photos q
LEFT JOIN shared_pages s ON s.id = q.id
LEFT JOIN variants v ON v.manufacturer = q.manufacturer AND v.sku = q.sku AND v.model = q.model
WHERE p.tenant_id = 'protech' AND p.id = q.id;
