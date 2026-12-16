-- Keep Amazon's order, shipment and box identifiers separate from carrier tracking.
-- Existing Amazon order rows keep their IDs, labels, photos and manual history.
ALTER TABLE protrack.packages
  ADD COLUMN amazon_order_ref text,
  ADD COLUMN amazon_shipment_hash text,
  ADD COLUMN amazon_package_ref text;
--> statement-breakpoint
CREATE UNIQUE INDEX packages_amazon_box_unique ON protrack.packages
  (amazon_order_ref, amazon_shipment_hash, coalesce(amazon_package_ref, ''))
  WHERE amazon_shipment_hash IS NOT NULL;
--> statement-breakpoint
-- Bind only previously reconciled Amazon shipments. Mail flagged for review
-- cannot establish a package identity. No mail content or link is copied.
UPDATE protrack.packages p SET amazon_order_ref = p.tracking_number,
  amazon_shipment_hash = (
    SELECT min(m.shipment_hash) FROM protrack.mail_intake m
    WHERE m.order_ref=p.tracking_number AND m.source='Amazon' AND m.state='done'
    HAVING count(DISTINCT m.shipment_hash)=1
  )
WHERE p.carrier='amazon' AND p.tracking_number ~ '^[0-9]{3}-[0-9]{7}-[0-9]{7}$' AND NOT p.is_return;
--> statement-breakpoint
CREATE TABLE protrack.carrier_checks (
  package_id text PRIMARY KEY,
  carrier text NOT NULL,
  checked_at timestamptz NOT NULL,
  success_at timestamptz,
  failure text,
  failures integer NOT NULL DEFAULT 0,
  next_check timestamptz NOT NULL
);
