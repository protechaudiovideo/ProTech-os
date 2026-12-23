-- Presentation checks follow the equipment configuration, including option
-- choices. Saving a price, recording a presentation and accepting a proposal
-- all advance quote.rev without changing what the equipment has to do.
CREATE FUNCTION core.engineering_design_basis(qid text) RETURNS jsonb
LANGUAGE SQL STABLE AS $$
  SELECT jsonb_build_object(
    'intent', md5(jsonb_build_array(q.content->'scope',q.content->'summary')::text),
    'equipment', coalesce((
      SELECT jsonb_object_agg(l->>'id',md5(jsonb_build_array(l->'manufacturer',l->'model',
        l->'sku',l->'productId',l->'location',l->'system',l->'quantity',l->'description')::text))
      FROM jsonb_array_elements(q.content->'lines') l
      WHERE l->>'kind'='equipment' AND l->>'id' IS NOT NULL
        AND (l->>'optional' IS DISTINCT FROM 'true' OR l->>'selected'='true')
    ),'{}'::jsonb))
  FROM (SELECT core.engineering_quote_content(qid) AS content) q WHERE q.content IS NOT NULL
$$;
--> statement-breakpoint
ALTER TABLE core.engineering_reviews ADD COLUMN design_basis jsonb;
--> statement-breakpoint
UPDATE core.engineering_reviews r SET design_basis=core.engineering_design_basis(q.id)
FROM proposals.quotes q WHERE q.id=r.quote_id AND q.tenant_id=r.tenant_id AND r.quote_rev=q.rev
  AND q.content::jsonb=core.engineering_quote_content(q.id);
--> statement-breakpoint
-- Keep physical tests independent. Never release them from a design decision.
-- An unresolved technical incompatibility follows copies of the same design
-- within an opportunity. Only the reason category crosses permission boundaries.
CREATE VIEW core.engineering_presentation_holds AS
  SELECT quote_id, 'test'::text AS reason FROM core.engineering_pending_tests WHERE critical
  UNION ALL
  SELECT q.id, 'incompatible'::text FROM proposals.quotes q
  JOIN proposals.quotes related ON related.tenant_id=q.tenant_id
    AND related.opportunity_id=q.opportunity_id AND related.version <= q.version
  JOIN core.engineering_reviews r ON r.tenant_id=related.tenant_id AND r.quote_id=related.id
  WHERE r.result->'findings' @> '[{"status":"incompatible"}]'::jsonb
    AND (r.design_basis=core.engineering_design_basis(q.id)
      OR (r.design_basis IS NULL AND r.quote_id=q.id AND r.quote_rev=q.rev)
      -- Related lines can have new IDs. An unrelated edit cannot erase a
      -- measured conflict while every affected part is still in this design.
      OR EXISTS (
        SELECT FROM jsonb_array_elements(r.result->'findings') f
        WHERE f->>'status'='incompatible' AND jsonb_array_length(f->'lineIds')>0
          AND NOT EXISTS (
            SELECT FROM jsonb_array_elements_text(f->'lineIds') line(id)
            WHERE NOT EXISTS (
              SELECT FROM jsonb_each_text(core.engineering_design_basis(q.id)->'equipment') part
              WHERE part.value=r.design_basis->'equipment'->>line.id
            )
          )
      ));
--> statement-breakpoint
ALTER TABLE core.engineering_decisions
  DROP CONSTRAINT engineering_decisions_action_check,
  ADD CONSTRAINT engineering_decisions_action_check
    CHECK (action IN ('presented','apply','undo','request','decline','dismiss','manual-test','accept-risk')),
  ADD COLUMN risk jsonb,
  ADD CONSTRAINT engineering_decisions_risk_check CHECK ((action='accept-risk')=(risk IS NOT NULL));
--> statement-breakpoint
-- Keep review attribution and the exact observed test event private. Old
-- observations stay intact and are never promoted to company standards.
ALTER TABLE core.engineering_observations ADD COLUMN review jsonb;
