-- A null start may just mean someone edited another part of the lifecycle.
-- Keep using the legacy list date unless a manager actually removed the date.
ALTER TABLE core.job_lifecycle
  ADD COLUMN install_date_cleared boolean NOT NULL DEFAULT false;
--> statement-breakpoint
UPDATE core.job_lifecycle AS jl
SET install_date_cleared = true
WHERE jl.install_start IS NULL
  AND EXISTS (
    SELECT 1 FROM core.audit_log a
    WHERE a.entity = 'job' AND a.entity_id = jl.job_id::text
      AND a.module = 'crm' AND a.action = 'job.schedule_updated'
      AND a.before->>'installStart' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      AND a.after->'installStart' = 'null'::jsonb
  );
--> statement-breakpoint
-- The legacy watcher compares a materials list with its last observed LIST
-- date. Once a manager owns timing, an edit to that list is no longer a move
-- of every room's delivery. Keep only that checkpoint in step. The job
-- schedule and per-room order windows are handled by the scheduling service.
UPDATE purchasing.job_flags f
SET last_install_date = p.project_date
FROM projects.projects p JOIN core.job_lifecycle jl ON jl.job_id = p.core_project_id
WHERE f.project_id = p.id AND (jl.install_start IS NOT NULL OR jl.install_date_cleared)
  AND f.last_install_date IS DISTINCT FROM p.project_date;
--> statement-breakpoint
CREATE FUNCTION purchasing.initialize_list_checkpoint() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE observed date;
BEGIN
  SELECT p.project_date INTO observed
  FROM projects.projects p JOIN core.job_lifecycle jl ON jl.job_id = p.core_project_id
  WHERE p.id = NEW.project_id AND (jl.install_start IS NOT NULL OR jl.install_date_cleared);
  IF FOUND THEN NEW.last_install_date := observed; END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER initialize_list_checkpoint
BEFORE INSERT ON purchasing.job_flags
FOR EACH ROW EXECUTE FUNCTION purchasing.initialize_list_checkpoint();
--> statement-breakpoint
CREATE FUNCTION purchasing.observe_managed_list_date() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM core.job_lifecycle jl WHERE jl.job_id = NEW.core_project_id
             AND (jl.install_start IS NOT NULL OR jl.install_date_cleared)) THEN
    UPDATE purchasing.job_flags SET last_install_date = NEW.project_date
    WHERE project_id = NEW.id AND last_install_date IS DISTINCT FROM NEW.project_date;
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER observe_managed_list_date
AFTER UPDATE OF project_date, core_project_id ON projects.projects
FOR EACH ROW WHEN (NEW.core_project_id IS NOT NULL AND
  (OLD.project_date IS DISTINCT FROM NEW.project_date OR OLD.core_project_id IS DISTINCT FROM NEW.core_project_id))
EXECUTE FUNCTION purchasing.observe_managed_list_date();
