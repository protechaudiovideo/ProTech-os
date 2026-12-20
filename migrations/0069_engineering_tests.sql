-- A private bench task exists before a project or an order does. Test purchases
-- deliberately never enter purchasing.orders or any automation's vendor queue.
CREATE TABLE core.engineering_tests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  quote_id text NOT NULL REFERENCES proposals.quotes(id),
  quote_rev bigint NOT NULL,
  test_key text NOT NULL,
  basis text NOT NULL,
  finding_id text,
  critical boolean NOT NULL,
  title text NOT NULL,
  steps jsonb NOT NULL,
  equipment jsonb NOT NULL,
  alternatives jsonb NOT NULL DEFAULT '[]',
  assignee uuid REFERENCES core.users(id) ON DELETE SET NULL,
  active_at timestamptz,
  outcome text CHECK (outcome IN ('passed','failed','partial','unable','redesigned')),
  resolution_basis text,
  orders jsonb NOT NULL DEFAULT '[]',
  units jsonb NOT NULL DEFAULT '[]',
  history jsonb NOT NULL DEFAULT '[]',
  revision uuid NOT NULL DEFAULT gen_random_uuid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(quote_id,test_key)
);
--> statement-breakpoint
CREATE INDEX engineering_tests_assigned ON core.engineering_tests(assignee,updated_at);
--> statement-breakpoint
CREATE TABLE core.engineering_material_links (
  quote_id text NOT NULL REFERENCES proposals.quotes(id) ON DELETE CASCADE,
  line_id text NOT NULL,
  item_id varchar NOT NULL REFERENCES projects.items(id) ON DELETE CASCADE,
  PRIMARY KEY(quote_id,line_id),
  UNIQUE(item_id)
);
--> statement-breakpoint
-- Compare behavior and the equipment under test, ignoring prices, unrelated
-- line edits, presentation status and other bookkeeping revisions.
CREATE FUNCTION core.bench_basis(qid text, equipment jsonb) RETURNS text
LANGUAGE SQL STABLE AS $$
  SELECT md5(jsonb_build_array(q.content::jsonb->'scope',
    (select jsonb_agg(l - ARRAY['priceCents','costCents','laborHours','taxable','discountBps','notes'] order by l->>'id')
     from jsonb_array_elements(q.content::jsonb->'lines') l
     where exists (select from jsonb_array_elements(equipment) e where e->>'id'=l->>'id'))
  )::text) FROM proposals.quotes q WHERE q.id=qid
$$;
--> statement-breakpoint
CREATE VIEW core.engineering_pending_tests AS
  SELECT t.* FROM core.engineering_tests t
  WHERE t.outcome IS NULL OR t.outcome NOT IN ('passed','redesigned')
    OR t.resolution_basis IS DISTINCT FROM core.bench_basis(t.quote_id,t.equipment);
--> statement-breakpoint
CREATE VIEW core.engineering_job_tests AS
  SELECT t.id, h.core_project_id AS job_id, h.materials_project_id AS materials_id
  FROM core.engineering_tests t JOIN proposals.job_handoffs h ON h.quote_id=t.quote_id
  UNION
  SELECT t.id, c.core_project_id, null::text
  FROM core.engineering_tests t JOIN proposals.change_order_links c ON c.kind='quote' AND c.ref_id=t.quote_id
  UNION
  SELECT t.id, o.core_project_id, null::text
  FROM core.engineering_tests t JOIN proposals.quotes q ON q.id=t.quote_id
  JOIN proposals.opportunities o ON o.id=q.opportunity_id
  WHERE o.core_project_id IS NOT NULL AND (q.status='accepted' OR
    (q.status <> 'declined' AND NOT EXISTS (SELECT FROM proposals.quotes q2 WHERE q2.opportunity_id=q.opportunity_id AND (q2.status='accepted' OR q2.version>q.version))));
