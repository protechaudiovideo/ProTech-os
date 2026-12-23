-- Keep the original identifiers even if the CRM job or property is removed.
-- They are evidence, not foreign keys that can move or clear with the job.
ALTER TABLE intake.intakes
  ADD COLUMN site_job_id uuid,
  ADD COLUMN property_id uuid,
  ADD COLUMN property_key text,
  ADD COLUMN property_confirmed_at timestamptz,
  ADD COLUMN property_confirmed_by uuid;
--> statement-breakpoint
CREATE INDEX intakes_job_site_idx ON intake.intakes(core_project_id, property_id);
--> statement-breakpoint
CREATE FUNCTION intake.address_key(value text) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
    SELECT nullif(trim(regexp_replace(lower(value),'[.,[:space:]]+',' ','g')), '')
  $$;
--> statement-breakpoint
-- Neither the normalized address nor any questionnaire answers are copied to
-- the record or audit log. A correction to the same property ID also matters.
CREATE VIEW intake.property_keys AS
  SELECT p.id, p.customer_id, p.is_billing,
    concat_ws(', ', nullif(trim(p.address1),''), nullif(trim(p.address2),''), nullif(trim(p.city),''),
      nullif(concat_ws(' ',nullif(trim(p.state),''),nullif(trim(p.postal_code),'')),'')) AS address,
    encode(sha256(convert_to(jsonb_build_array(p.id, p.customer_id,
      intake.address_key(p.address1), intake.address_key(p.address2), intake.address_key(p.city),
      intake.address_key(p.state), intake.address_key(p.postal_code), intake.address_key(p.country))::text, 'UTF8')), 'hex') AS property_key
  FROM core.properties p WHERE trim(p.address1)<>'';
--> statement-breakpoint
-- Never guess between properties, default to billing or bypass a signed
-- handoff. Older jobs with one unambiguous installation site remain usable.
CREATE VIEW intake.job_sites AS
  SELECT j.id AS job_id, j.customer_id, j.property_id AS assigned_id, signed.has_contract,
    p.id AS property_id, p.property_key, p.address
  FROM core.projects j
  CROSS JOIN LATERAL (SELECT EXISTS (SELECT 1 FROM proposals.job_handoffs h WHERE h.core_project_id=j.id)
    OR EXISTS (SELECT 1 FROM proposals.projects pp WHERE pp.core_project_id=j.id) AS has_contract) signed
  LEFT JOIN intake.property_keys p ON p.customer_id=j.customer_id
    AND (p.id=j.property_id OR (j.property_id IS NULL AND NOT signed.has_contract AND NOT p.is_billing
      AND NOT EXISTS (SELECT 1 FROM core.properties extra WHERE extra.customer_id=j.customer_id AND extra.id<>p.id)));
--> statement-breakpoint
-- Only recover a historic binding from the intake's own full address plus
-- the same customer's unique, matching CRM property. No name-only matches.
UPDATE intake.intakes i SET site_job_id=i.core_project_id WHERE i.core_project_id IS NOT NULL;
--> statement-breakpoint
UPDATE intake.intakes i SET property_id=p.id, property_key=p.property_key
  FROM intake.property_keys p, intake.job_sites j
  WHERE j.job_id=i.core_project_id AND i.customer_id=j.customer_id AND i.customer_id=p.customer_id
    AND p.id=j.property_id AND intake.address_key(i.answers #>> '{site_address,value}')=intake.address_key(p.address)
    AND NOT EXISTS (SELECT 1 FROM intake.property_keys other WHERE other.customer_id=p.customer_id
      AND other.id<>p.id AND intake.address_key(other.address)=intake.address_key(p.address));
--> statement-breakpoint
-- Project documents, Engineering, lifecycle gates and private links must
-- agree on exactly which site a form covers.
CREATE VIEW intake.site_status AS
  SELECT i.id, i.core_project_id AS job_id, i.customer_id, i.property_id,
    s.property_id AS current_id, s.property_key AS current_key, s.address AS current_address,
    s.has_contract, s.assigned_id,
    CASE
      WHEN i.core_project_id IS NULL OR s.customer_id IS NULL OR i.customer_id IS DISTINCT FROM s.customer_id
        OR (i.site_job_id IS NOT NULL AND i.site_job_id<>i.core_project_id) THEN 'previous'
      WHEN s.property_id IS NULL THEN 'unresolved'
      WHEN i.property_id IS NOT NULL AND
        (i.property_id<>s.property_id OR i.property_key IS DISTINCT FROM s.property_key) THEN 'previous'
      WHEN EXISTS (SELECT 1 FROM intake.property_keys other WHERE other.customer_id=i.customer_id
        AND other.id<>s.property_id AND intake.address_key(i.answers #>> '{site_address,value}')=intake.address_key(other.address)
        AND intake.address_key(other.address)<>intake.address_key(s.address)) THEN 'previous'
      WHEN i.property_id IS NULL THEN 'review'
      ELSE 'current'
    END AS state
  FROM intake.intakes i
  LEFT JOIN intake.job_sites s ON s.job_id=i.core_project_id
  WHERE i.core_project_id IS NOT NULL OR i.site_job_id IS NOT NULL;
--> statement-breakpoint
-- Switching the job to another property retires its private links permanently.
-- Even a later switch back cannot revive a token with access to credentials.
CREATE FUNCTION intake.retire_site_links() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE intake.intake_links l SET revoked_at=now()
  FROM intake.intakes i WHERE l.intake_id=i.id AND l.revoked_at IS NULL
    AND ((TG_TABLE_NAME='projects' AND i.site_job_id=OLD.id)
      OR (TG_TABLE_NAME='properties' AND i.property_id=OLD.id))
    -- Cosmetic address edits and explicitly selecting the same sole property
    -- retain a proven link.
    AND NOT EXISTS (SELECT 1 FROM intake.site_status s WHERE s.id=i.id AND s.state='current');
  RETURN OLD;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER intake_job_site_changed AFTER UPDATE OF customer_id,property_id ON core.projects
  FOR EACH ROW WHEN (OLD.customer_id IS DISTINCT FROM NEW.customer_id OR OLD.property_id IS DISTINCT FROM NEW.property_id)
  EXECUTE FUNCTION intake.retire_site_links();
--> statement-breakpoint
CREATE TRIGGER intake_property_changed AFTER UPDATE OF customer_id,address1,address2,city,state,postal_code,country ON core.properties
  FOR EACH ROW WHEN ((OLD.customer_id,OLD.address1,OLD.address2,OLD.city,OLD.state,OLD.postal_code,OLD.country)
    IS DISTINCT FROM (NEW.customer_id,NEW.address1,NEW.address2,NEW.city,NEW.state,NEW.postal_code,NEW.country))
  EXECUTE FUNCTION intake.retire_site_links();
