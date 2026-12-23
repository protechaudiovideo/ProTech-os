-- Reviews keep a field-safe snapshot. An acceptance refers to that exact review.
-- The legacy checklist stays intact for jobs without a native proposal handoff.
CREATE TABLE core.job_kickoff_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_no bigint GENERATED ALWAYS AS IDENTITY,
  job_id uuid NOT NULL REFERENCES core.projects(id) ON DELETE CASCADE,
  operation_id uuid NOT NULL,
  actor_id uuid NOT NULL REFERENCES core.users(id),
  actor_name text NOT NULL,
  version text NOT NULL,
  data jsonb NOT NULL CHECK ((data->>'action') IN ('assign','site','return','resolve','instruction','review','meeting','accept')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (job_id, operation_id)
);
--> statement-breakpoint
CREATE INDEX job_kickoff_history ON core.job_kickoff_events(job_id, event_no DESC);
--> statement-breakpoint
-- Engineering and tests on sold jobs need the latest applied, approved
-- change. Never replace the original publication or use an unapproved draft.
CREATE FUNCTION core.engineering_quote_content(qid text) RETURNS jsonb
LANGUAGE SQL STABLE AS $$
  SELECT coalesce((
    SELECT p.contract_quote::jsonb
    FROM proposals.projects p
    JOIN proposals.job_handoffs h ON h.tenant_id=p.tenant_id AND h.project_id=p.id
      AND h.quote_id=p.quote_id AND h.core_project_id=p.core_project_id
    JOIN proposals.change_orders co ON co.project_id=p.id AND co.tenant_id=p.tenant_id
      AND co.base_revision=p.change_order_revision-1 AND co.status='accepted' AND co.applied_at IS NOT NULL
    WHERE q.status='accepted' AND p.quote_id=q.id AND p.tenant_id=q.tenant_id AND p.opportunity_id=q.opportunity_id
      AND p.accepted::jsonb->>'publicationId'=q.accepted_publication_id
      AND p.accepted::jsonb->>'fingerprint'=q.acceptance_snapshot::jsonb->>'fingerprint'
      AND p.applied_change_order_ids::jsonb ->> -1=co.id AND p.contract_quote::jsonb=co.proposed::jsonb
  ), q.content::jsonb)
  FROM proposals.quotes q WHERE q.id=qid
$$;
--> statement-breakpoint
-- Identical projection for unchanged quotes. A changed configuration reopens
-- only tests of that equipment or the changed intent.
CREATE OR REPLACE FUNCTION core.bench_basis(qid text, equipment jsonb) RETURNS text
LANGUAGE SQL STABLE AS $$
  SELECT md5(jsonb_build_array(c.content->'scope',
    (SELECT jsonb_agg(l - ARRAY['priceCents','costCents','laborHours','taxable','discountBps','notes'] ORDER BY l->>'id')
     FROM jsonb_array_elements(c.content->'lines') l
     WHERE EXISTS (SELECT FROM jsonb_array_elements(equipment) e WHERE e->>'id'=l->>'id'))
  )::text) FROM (SELECT core.engineering_quote_content(qid) AS content) c
  WHERE c.content IS NOT NULL
$$;
