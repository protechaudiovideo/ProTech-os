CREATE TABLE projects.daily_checklists (
  project_id varchar NOT NULL REFERENCES projects.projects(id) ON DELETE CASCADE,
  work_date date NOT NULL,
  revision integer NOT NULL DEFAULT 1,
  critical text NOT NULL,
  intent text NOT NULL,
  crew jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, work_date)
);
