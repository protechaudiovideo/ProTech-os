-- Preserve completed field lists separately. Only the planning list has a live
-- job link, so legacy downstream consumers cannot sum both sets of equipment.
ALTER TABLE projects.projects
  ADD COLUMN history_of_id varchar,
  ADD COLUMN history_job_id uuid,
  ADD CONSTRAINT projects_history_pair CHECK (
    (history_of_id IS NULL AND history_job_id IS NULL) OR
    (history_of_id IS NOT NULL AND history_job_id IS NOT NULL AND
     history_of_id <> id AND core_project_id IS NULL AND
     status IS NOT NULL AND status IN ('Complete','Completed','Archived'))
  ),
  ADD CONSTRAINT projects_id_job_unique UNIQUE (id, core_project_id);
--> statement-breakpoint
ALTER TABLE projects.projects ADD CONSTRAINT projects_history_target
  FOREIGN KEY (history_of_id, history_job_id) REFERENCES projects.projects(id, core_project_id)
  ON DELETE RESTRICT ON UPDATE RESTRICT;
--> statement-breakpoint
CREATE INDEX projects_history_job_idx ON projects.projects(history_job_id) WHERE history_job_id IS NOT NULL;
--> statement-breakpoint
-- Protect the completed field evidence even in workers that write items directly.
CREATE FUNCTION projects.guard_field_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'INSERT' AND EXISTS(
    SELECT 1 FROM projects.projects WHERE id=OLD.project_id AND history_of_id IS NOT NULL
  ) THEN RAISE EXCEPTION 'Cannot edit field history'; END IF;
  IF TG_OP <> 'DELETE' AND EXISTS(
    SELECT 1 FROM projects.projects WHERE id=NEW.project_id AND history_of_id IS NOT NULL
  ) THEN RAISE EXCEPTION 'Cannot add to field history'; END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER guard_field_history BEFORE INSERT OR UPDATE OR DELETE ON projects.items
FOR EACH ROW EXECUTE FUNCTION projects.guard_field_history();
