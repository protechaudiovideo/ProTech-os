-- Only newly imported or explicitly reviewed projects get a transfer record.
-- An allowance can carry labor without becoming a procurement item.
CREATE TABLE projects.labor_transfers (
  project_id varchar PRIMARY KEY REFERENCES projects.projects(id) ON DELETE CASCADE,
  source_id varchar NOT NULL,
  run_id integer,
  allowance_install_hours double precision NOT NULL DEFAULT 0 CHECK (allowance_install_hours >= 0),
  allowance_programming_hours double precision NOT NULL DEFAULT 0 CHECK (allowance_programming_hours >= 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);
