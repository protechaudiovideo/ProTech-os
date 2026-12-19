-- One-time live filing correction. Preserve the import ledger, files and markup.
DO $$
DECLARE
  target_job constant uuid := 'b6349470-c8a8-40e9-a122-4d9d48eab6a0';
  job_owner constant uuid := 'e0cf9e33-fca7-4fce-8377-76e38153e59c';
  direct_customer constant uuid := '94d33524-52b4-44b4-8a26-6fb26af71911';
  discard constant uuid := '4abf0d3d-24a9-4542-96dc-544b2efdd7b4';
  total integer;
  may04 uuid[];
  may06 uuid[];
  june18 uuid[];
  batch record;
BEGIN
  IF to_regclass('drizzle.live_snapshot') IS NULL THEN RETURN; END IF;
  IF NOT EXISTS (SELECT 1 FROM drizzle.live_snapshot WHERE id = 1 AND files_verified_at IS NOT NULL)
    THEN RETURN; END IF;

  -- Lock only the unfiled, visible originals. Fingerprint each reviewed group
  -- by sorted photo IDs so a replacement with the same date/count cannot slip in.
  SELECT count(*),
         array_agg(id ORDER BY id) FILTER (WHERE taken_day = DATE '2026-05-04'),
         array_agg(id ORDER BY id) FILTER (WHERE taken_day = DATE '2026-05-06'),
         array_agg(id) FILTER (WHERE taken_day = DATE '2026-06-18')
    INTO total, may04, may06, june18
    FROM (
      SELECT id, (taken_at AT TIME ZONE 'America/New_York')::date AS taken_day
      FROM core.photos
      WHERE deleted_at IS NULL AND job_id IS NULL AND customer_id IS NULL
        AND source = 'companycam' AND extra->'companycam'->>'projectId' = '106312872'
      FOR UPDATE
    ) AS original;

  IF total <> 201 OR june18 IS DISTINCT FROM ARRAY[discard]
     OR cardinality(may04) IS DISTINCT FROM 96 OR cardinality(may06) IS DISTINCT FROM 104
     OR encode(sha256(convert_to(array_to_string(may04, ','), 'UTF8')), 'hex')
        <> '757be099f8b7c48c30960436472d23318921ae41255d6100caa1f7ca20889e42'
     OR encode(sha256(convert_to(array_to_string(may06, ','), 'UTF8')), 'hex')
        <> '1fa714d18e18f4ff539193a288ad26304d392c9c1b19eb2fef551767d1082541'
  THEN RETURN; END IF;

  PERFORM 1 FROM core.projects
    WHERE id = target_job AND number = 'P-16' AND customer_id = job_owner FOR SHARE;
  IF NOT FOUND THEN RETURN; END IF;
  PERFORM 1 FROM core.customers
    WHERE id = direct_customer AND is_active AND merged_into_id IS NULL AND removed_at IS NULL FOR SHARE;
  IF NOT FOUND THEN RETURN; END IF;

  -- Match Photos move and recoverable delete semantics, attributed to the system.
  FOR batch IN SELECT * FROM (VALUES
    (may04, NULL::uuid, direct_customer),
    (may06, target_job, job_owner)
  ) AS groups(ids, job, customer)
  LOOP
    UPDATE core.photos SET job_id = batch.job, customer_id = batch.customer,
      updated_at = now(), updated_by_id = NULL WHERE id = ANY(batch.ids);
    INSERT INTO core.audit_log (actor_kind, actor_label, module, action, before, after)
    SELECT 'system', 'Promotional Photos cleanup', 'photos', 'photo.moved',
      jsonb_agg(jsonb_build_object('id', photo_id, 'jobId', NULL, 'customerId', NULL)),
      jsonb_build_object('ids', batch.ids, 'jobId', batch.job, 'customerId', batch.customer)
    FROM unnest(batch.ids) AS items(photo_id);
  END LOOP;

  UPDATE core.photos SET deleted_at = now(), deleted_by_id = NULL, updated_at = now() WHERE id = discard;
  INSERT INTO core.audit_log (actor_kind, actor_label, module, action, after)
  VALUES ('system', 'Promotional Photos cleanup', 'photos', 'photo.deleted', jsonb_build_object('ids', june18));
END $$;
