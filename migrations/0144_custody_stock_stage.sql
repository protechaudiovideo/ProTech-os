-- Existing warehouse lots were charged when pulled, including split lots.
-- Preserve that fact without changing any shelf counts or supplier receipts.
ALTER TABLE purchasing.custody ADD COLUMN stock_deducted boolean NOT NULL DEFAULT false;
--> statement-breakpoint
UPDATE purchasing.custody SET stock_deducted = true
  WHERE inventory_id IS NOT NULL AND state NOT IN ('reserved','released');
--> statement-breakpoint
CREATE INDEX custody_held_stock ON purchasing.custody(inventory_id)
  WHERE inventory_id IS NOT NULL AND NOT stock_deducted AND state IN ('reserved','received','usable','damaged');
--> statement-breakpoint
-- A pull or inspection continues to protect the same physical units. Stage
-- marks that lot deducted before reducing the shelf in the same transaction.
CREATE OR REPLACE FUNCTION inventory.protect_room_reservations() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE held integer;
BEGIN
  SELECT coalesce(sum(c.quantity),0) INTO held FROM purchasing.custody c
    JOIN purchasing.room_requirements r ON r.id=c.requirement_id
    JOIN projects.items i ON i.id=r.item_id AND i.project_id=r.project_id
    WHERE c.inventory_id=OLD.id AND NOT c.stock_deducted AND c.state IN ('reserved','received','usable','damaged')
      AND lower(trim(i.last_updated_status_1))='inventory'
      AND lower(trim(coalesce(i."group",''))) NOT IN ('return','returns')
      AND lower(coalesce(i.who_supplies_item,'')) !~ '(client|customer)';
  IF held > 0 AND (TG_OP='DELETE' OR coalesce(NEW.quantity,0) < held OR
     (OLD.folder_id, OLD.name, OLD.barcode, OLD.source_item_id, OLD.project_status, OLD.is_ordered, OLD.category, OLD.wire_length_ft, OLD.low_stock_length_ft, OLD.sundry_tracking_mode)
       IS DISTINCT FROM
     (NEW.folder_id, NEW.name, NEW.barcode, NEW.source_item_id, NEW.project_status, NEW.is_ordered, NEW.category, NEW.wire_length_ft, NEW.low_stock_length_ft, NEW.sundry_tracking_mode)) THEN
    RAISE EXCEPTION 'Release room reservations before changing this stock.' USING ERRCODE='23514';
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
-- An older server can still be finishing requests during deployment. Reject
-- its new inventory-backed events (and roll back their movements) until it
-- can record the marker. Keep all old history and supplier events readable.
ALTER TABLE purchasing.custody_events ADD CONSTRAINT custody_stock_event_marker
  CHECK (snapshot #>> '{unit,inventoryId}' IS NULL
    OR jsonb_typeof(snapshot #> '{unit,stockDeducted}') IS NOT DISTINCT FROM 'boolean') NOT VALID;
