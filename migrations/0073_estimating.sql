-- Isolated, internal estimate receipts. No contact info, credentials, sales quotes
-- or provider responses are copied here beyond the editor-visible report.
CREATE TABLE proposals.estimate_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id text NOT NULL REFERENCES proposals.tenants(id),
  kind text NOT NULL CHECK (kind IN ('native','studio')),
  source_id text NOT NULL,
  request_id uuid NOT NULL,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  status text NOT NULL DEFAULT 'running' CHECK (status IN ('running','failed','completed')),
  input_tokens integer NOT NULL DEFAULT 0,
  output_tokens integer NOT NULL DEFAULT 0,
  cost_micros bigint,
  report jsonb,
  error text,
  UNIQUE(tenant_id,kind,source_id,request_id)
);
--> statement-breakpoint
CREATE UNIQUE INDEX estimate_one_running ON proposals.estimate_runs (tenant_id,kind,source_id) WHERE status = 'running';
--> statement-breakpoint
CREATE INDEX estimate_latest ON proposals.estimate_runs (tenant_id,kind,source_id,started_at DESC);
