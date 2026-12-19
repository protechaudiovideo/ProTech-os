-- Keep existing documents and their front-only layouts intact. Freeze wiring with each version.
ALTER TABLE rackbuilder.rack_versions ADD COLUMN wiring jsonb;
--> statement-breakpoint
ALTER TABLE rackbuilder.rack_versions ALTER COLUMN actor_id DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE rackbuilder.rack_versions ADD CONSTRAINT rack_actor_required CHECK (actor_id IS NOT NULL OR source = 'ai');
--> statement-breakpoint
ALTER TABLE rackbuilder.rack_standards ADD COLUMN placement_rules jsonb NOT NULL DEFAULT '{}'::jsonb;
--> statement-breakpoint
-- Only new acceptance events enqueue a draft. No backfill of project history.
CREATE TABLE rackbuilder.draft_requests (
  list_id text PRIMARY KEY,
  job_id uuid REFERENCES core.projects(id) ON DELETE CASCADE,
  queued_at timestamptz NOT NULL DEFAULT now(),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  attempts integer NOT NULL DEFAULT 0,
  finished_at timestamptz,
  result text
);
--> statement-breakpoint
CREATE INDEX draft_requests_pending ON rackbuilder.draft_requests(next_attempt_at) WHERE finished_at IS NULL;
--> statement-breakpoint
-- Capture a manual acceptance in the same transaction as the flag. The proposal
-- listener handles immediate setup, the regular automation job drains the queue.
CREATE FUNCTION rackbuilder.on_job_accepted() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.accepted_at IS NOT NULL AND (TG_OP = 'INSERT' OR OLD.accepted_at IS NULL) THEN
    INSERT INTO rackbuilder.draft_requests(list_id, job_id)
    VALUES (NEW.project_id, NEW.core_project_id) ON CONFLICT DO NOTHING;
  ELSIF NEW.accepted_at IS NULL AND TG_OP = 'UPDATE' AND OLD.accepted_at IS NOT NULL THEN
    DELETE FROM rackbuilder.draft_requests WHERE list_id = NEW.project_id AND finished_at IS NULL;
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER rack_acceptance AFTER INSERT OR UPDATE OF accepted_at ON purchasing.job_flags
FOR EACH ROW EXECUTE FUNCTION rackbuilder.on_job_accepted();
