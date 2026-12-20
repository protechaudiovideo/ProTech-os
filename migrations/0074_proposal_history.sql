-- One company, like the existing D-Tools ledger. A single reviewed snapshot.
-- Payloads are sealed, including contact information and temporary file URLs.
CREATE TABLE proposals.dt_history (
  kind text NOT NULL CHECK (kind IN ('client','opportunity','quote','project','change','service')),
  source_id text NOT NULL,
  parent_id text,
  number text NOT NULL DEFAULT '',
  title text NOT NULL DEFAULT '',
  payload text,
  local_id text,
  note text,
  published boolean NOT NULL DEFAULT false,
  PRIMARY KEY (kind, source_id),
  CHECK (NOT published OR payload IS NOT NULL)
);
--> statement-breakpoint
CREATE INDEX dt_history_parent ON proposals.dt_history(parent_id);
--> statement-breakpoint
CREATE TABLE proposals.dt_history_files (
  source_id text PRIMARY KEY,
  name text NOT NULL,
  file_id uuid REFERENCES core.files(id) ON DELETE RESTRICT,
  note text,
  attempted boolean NOT NULL DEFAULT false
);
--> statement-breakpoint
CREATE TABLE proposals.dt_history_links (
  kind text NOT NULL,
  source_id text NOT NULL,
  attachment_id text NOT NULL REFERENCES proposals.dt_history_files(source_id),
  PRIMARY KEY (kind, source_id, attachment_id),
  FOREIGN KEY (kind, source_id) REFERENCES proposals.dt_history(kind, source_id)
);
--> statement-breakpoint
CREATE TABLE proposals.dt_history_run (
  id integer PRIMARY KEY CHECK (id = 1),
  started_by uuid NOT NULL REFERENCES core.users(id),
  started_at timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz,
  published_by uuid REFERENCES core.users(id),
  summary jsonb,
  lease_until timestamptz
);
