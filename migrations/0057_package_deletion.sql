-- Package Track is shared. Keep only matching keys for permanent deletions,
-- never the photo, title, shipping address or email. No historical backfill.
CREATE TABLE protrack.deleted_packages (
  package_id varchar PRIMARY KEY,
  tracking_key text,
  order_key text,
  shipment_hash text,
  box_key text,
  is_return boolean NOT NULL
);
--> statement-breakpoint
CREATE INDEX deleted_parcel_tracking ON protrack.deleted_packages(tracking_key);
--> statement-breakpoint
CREATE INDEX deleted_parcel_order ON protrack.deleted_packages(order_key);
--> statement-breakpoint
ALTER TABLE protrack.mail_intake ADD COLUMN tracking_key text, ADD COLUMN box_key text;
--> statement-breakpoint
CREATE FUNCTION protrack.tracking_key(id text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT AS $$
  SELECT encode(sha256(convert_to(nullif(upper(regexp_replace(id,'[[:space:]-]','','g')),''),'UTF8')),'hex')
$$;
--> statement-breakpoint
-- Amazon mail indices and API box IDs are separate namespaces.
CREATE FUNCTION protrack.box_key(id text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT AS $$
  SELECT (CASE WHEN id LIKE 'email:%' THEN 'm' ELSE 'a' END) || encode(sha256(convert_to(id,'UTF8')),'hex')
$$;
--> statement-breakpoint
-- Match physical numbers directly. Amazon may instead provide just an order,
-- then a shipment and finally a box. Preserve distinct shipments and boxes.
CREATE FUNCTION protrack.was_deleted(tracking text, amazon_order text, shipment text, box text, outbound boolean)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (
    SELECT 1 FROM protrack.deleted_packages d
    WHERE d.tracking_key=tracking OR (amazon_order IS NULL AND d.order_key=tracking AND d.is_return=outbound)
      OR (d.order_key=amazon_order AND d.is_return=outbound
          AND (d.shipment_hash IS NULL OR shipment IS NULL OR d.shipment_hash=shipment)
          AND (d.box_key IS NULL OR box IS NULL OR d.box_key=box OR left(d.box_key,1)<>left(box,1))
          AND (d.tracking_key IS NULL OR tracking IS NULL))
  )
$$;
--> statement-breakpoint
-- The same barrier applies to all package writers (mail, reports, purchasing,
-- returns, REST and MCP). A rejected write returns no row, like ON CONFLICT
-- DO NOTHING. Lock the relevant keys so a concurrent insert waits for delete.
CREATE FUNCTION protrack.guard_deleted_package() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  parcel protrack.packages;
  order_ref text;
  tracking text;
  amazon_order text;
BEGIN
  IF TG_OP='DELETE' THEN parcel := OLD; ELSE parcel := NEW; END IF;
  order_ref := coalesce(parcel.amazon_order_ref,
    substring(parcel.tracking_number from '^([0-9]{3}-[0-9]{7}-[0-9]{7})(?:$| · )'));
  amazon_order := protrack.tracking_key(order_ref);
  IF order_ref IS NULL OR (parcel.tracking_number<>order_ref AND parcel.tracking_number NOT LIKE order_ref || ' · %') THEN
    tracking := protrack.tracking_key(parcel.tracking_number);
  END IF;
  IF tracking IS NULL AND amazon_order IS NULL THEN RETURN parcel; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(k, 57))
    FROM unnest(ARRAY[tracking,amazon_order]) k WHERE k IS NOT NULL ORDER BY k;
  IF TG_OP='DELETE' THEN
    IF current_setting('protrack.remember_delete',true)='on' THEN
      INSERT INTO protrack.deleted_packages(package_id,tracking_key,order_key,shipment_hash,box_key,is_return)
        VALUES (parcel.id,tracking,amazon_order,parcel.amazon_shipment_hash,protrack.box_key(parcel.amazon_package_ref),parcel.is_return);
    END IF;
    RETURN OLD;
  END IF;
  IF protrack.was_deleted(tracking,amazon_order,parcel.amazon_shipment_hash,protrack.box_key(parcel.amazon_package_ref),parcel.is_return) THEN
    RETURN NULL;
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER guard_deleted_package
BEFORE INSERT OR DELETE OR UPDATE OF tracking_number,amazon_order_ref,amazon_shipment_hash,amazon_package_ref
ON protrack.packages FOR EACH ROW EXECUTE FUNCTION protrack.guard_deleted_package();
