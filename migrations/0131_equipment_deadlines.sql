CREATE TABLE projects.equipment_deadlines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id uuid UNIQUE REFERENCES core.projects(id) ON DELETE CASCADE,
  project_id varchar UNIQUE REFERENCES projects.projects(id) ON DELETE CASCADE,
  accounted date,
  ordered date,
  processed date,
  staged date,
  revision integer NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT equipment_deadlines_target CHECK (num_nonnulls(job_id, project_id) = 1),
  CONSTRAINT equipment_deadlines_revision CHECK (revision > 0)
);
