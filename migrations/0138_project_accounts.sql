-- Keep account data separate from project reads, duplication and exports.
CREATE TABLE projects.project_accounts (
  id uuid PRIMARY KEY,
  project_id varchar NOT NULL REFERENCES projects.projects(id) ON DELETE CASCADE,
  version integer NOT NULL DEFAULT 1,
  sealed_details text NOT NULL,
  sealed_password text
);
--> statement-breakpoint
CREATE INDEX project_accounts_project_idx ON projects.project_accounts(project_id);
