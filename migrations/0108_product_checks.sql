-- Equipment review belongs to a single materials line, including an imported line
-- which has no native PO or custody record. Never reinterpret prior orders.
CREATE TABLE purchasing.product_checks (
  id uuid PRIMARY KEY,
  sequence bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  project_id text NOT NULL,
  item_id text NOT NULL,
  scope text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('finish','model','fit')),
  expected text,
  observed text,
  proof text NOT NULL,
  due_on date NOT NULL,
  actor_id uuid NOT NULL,
  input_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  resolution_id uuid UNIQUE,
  resolution_hash text,
  resolution text CHECK (resolution IN ('verify','dismiss')),
  confirmed text,
  evidence text,
  resolved_by uuid,
  resolved_at timestamptz,
  CHECK (id IS DISTINCT FROM resolution_id),
  CHECK (
    (resolution_id IS NULL AND resolution_hash IS NULL AND resolution IS NULL AND confirmed IS NULL
      AND evidence IS NULL AND resolved_by IS NULL AND resolved_at IS NULL) OR
    (resolution_id IS NOT NULL AND resolution_hash IS NOT NULL AND resolution IS NOT NULL
      AND (resolution = 'verify') = (confirmed IS NOT NULL)
      AND evidence IS NOT NULL AND resolved_by IS NOT NULL AND resolved_at IS NOT NULL)
  )
);
--> statement-breakpoint
CREATE UNIQUE INDEX product_checks_pending ON purchasing.product_checks (item_id) WHERE resolved_at IS NULL;
--> statement-breakpoint
CREATE INDEX product_checks_history ON purchasing.product_checks (item_id, sequence DESC);
