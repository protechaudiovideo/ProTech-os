-- Ongoing source refresh, separate from frozen transfer evidence and accounting.
CREATE TABLE core.dt_sync_control (
  id boolean PRIMARY KEY DEFAULT true CHECK(id),
  automatic boolean NOT NULL DEFAULT false,
  next_run timestamptz,
  lease_owner uuid,
  lease_until timestamptz
);
--> statement-breakpoint
CREATE TABLE core.dt_sync_runs (
  id serial PRIMARY KEY, actor text NOT NULL,
  status text NOT NULL DEFAULT 'running' CHECK(status in ('running','complete','partial','failed')),
  phase text NOT NULL DEFAULT 'Directories',
  message text NOT NULL DEFAULT '',
  issues jsonb NOT NULL DEFAULT '[]',
  counts jsonb NOT NULL DEFAULT '{}',
  started_at timestamptz NOT NULL DEFAULT now(), finished_at timestamptz
);
--> statement-breakpoint
CREATE UNIQUE INDEX dt_sync_single ON core.dt_sync_runs (status) WHERE status='running';
--> statement-breakpoint
CREATE TABLE core.dt_sync_queue (
  run_id integer NOT NULL REFERENCES core.dt_sync_runs(id),
  kind text NOT NULL, source_id text NOT NULL, parent_id text,
  item_no serial NOT NULL, sealed text NOT NULL, attempts int NOT NULL DEFAULT 0,
  PRIMARY KEY(run_id,kind,source_id)
);
--> statement-breakpoint
CREATE INDEX dt_sync_seq ON core.dt_sync_queue(run_id,item_no);
--> statement-breakpoint
CREATE TABLE core.dt_sync_records (
  kind text NOT NULL, source_id text NOT NULL, parent_id text,
  run_id integer NOT NULL REFERENCES core.dt_sync_runs(id), sealed text NOT NULL,
  summary_sealed text, digest text NOT NULL DEFAULT '', outcome text NOT NULL DEFAULT 'unchanged', synced_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(run_id,kind,source_id)
);
--> statement-breakpoint
CREATE INDEX dt_sync_current ON core.dt_sync_records(run_id,kind);
