-- Keep evidence separate from editable fields. NULL on existing rows deliberately
-- avoids historical imports. A new identity, link or reactivation starts a lookup.
ALTER TABLE core.products ADD COLUMN manufacturer_specs jsonb;
--> statement-breakpoint
ALTER TABLE proposals.products ADD COLUMN manufacturer_specs jsonb;
--> statement-breakpoint
ALTER TABLE rackbuilder.devices ADD COLUMN manufacturer_specs jsonb;
--> statement-breakpoint
CREATE FUNCTION core.queue_product_specs() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE
  current_row jsonb := to_jsonb(NEW);
  key_name text;
  changed boolean := TG_OP = 'INSERT';
BEGIN
  IF TG_OP = 'UPDATE' THEN
    FOREACH key_name IN ARRAY TG_ARGV LOOP
      IF (current_row -> key_name) IS DISTINCT FROM (to_jsonb(OLD) -> key_name) THEN
        changed := true;
        EXIT;
      END IF;
    END LOOP;
  END IF;
  IF NOT changed THEN RETURN NEW; END IF;
  IF (current_row ->> 'is_active') = 'false' OR (current_row ->> 'is_discontinued') = 'true'
    OR (current_row ->> 'archived') = 'true' OR (current_row ->> 'pricing_status') = 'sample' THEN
    NEW.manufacturer_specs := NULL;
  ELSE
    NEW.manufacturer_specs := jsonb_build_object('status','pending','url',null,'checkedAt',null,'fields','{}'::jsonb,
      'generation',gen_random_uuid(),'due',clock_timestamp(),'attempt',0);
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER queue_product_specs BEFORE INSERT OR UPDATE OF brand, model, part_number, product_url, is_active, is_discontinued
ON core.products FOR EACH ROW EXECUTE FUNCTION core.queue_product_specs('brand','model','part_number','product_url','is_active','is_discontinued');
--> statement-breakpoint
CREATE TRIGGER queue_product_specs BEFORE INSERT OR UPDATE OF manufacturer, model, sku, source_url, is_active, pricing_status
ON proposals.products FOR EACH ROW EXECUTE FUNCTION core.queue_product_specs('manufacturer','model','sku','source_url','is_active','pricing_status');
--> statement-breakpoint
CREATE TRIGGER queue_product_specs BEFORE INSERT OR UPDATE OF manufacturer, model, product_url, archived
ON rackbuilder.devices FOR EACH ROW EXECUTE FUNCTION core.queue_product_specs('manufacturer','model','product_url','archived');
--> statement-breakpoint
CREATE INDEX core_product_specs_pending ON core.products(id) WHERE manufacturer_specs->>'status' = 'pending';
--> statement-breakpoint
CREATE INDEX proposal_specs_pending ON proposals.products(id) WHERE manufacturer_specs->>'status' = 'pending';
--> statement-breakpoint
CREATE INDEX rack_specs_pending ON rackbuilder.devices(id) WHERE manufacturer_specs->>'status' = 'pending';
