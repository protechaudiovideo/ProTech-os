-- Historical stops remain intact. A null original_event_digest identifies a
-- manual action or a pre-versioning connector record and cannot seed a new edit.
ALTER TABLE timeclock.dispatch_revisions
  DROP CONSTRAINT dispatch_revisions_check,
  ADD CONSTRAINT dispatch_author CHECK (
    (source = 'manual' AND changed_by IN ('admin','project_manager')) OR
    (source IN ('sms','call','slack','email') AND changed_by IN ('ben','mike'))),
  ADD COLUMN original_event_digest text,
  ADD COLUMN original_at timestamptz,
  ADD COLUMN source_version integer,
  ADD COLUMN time_kind text,
  ADD COLUMN planned_end text,
  ADD COLUMN travel_minutes integer,
  ADD COLUMN cancellation_reason text,
  ADD CONSTRAINT dispatch_original CHECK (
    (original_event_digest IS NULL AND original_at IS NULL AND source_version IS NULL AND time_kind IS NULL)
    OR (source <> 'manual' AND original_event_digest IS NOT NULL AND original_at IS NOT NULL
      AND original_at <= issued_at AND source_version IS NOT NULL AND source_version > 0
      AND time_kind IS NOT NULL AND time_kind IN ('arrival','unqualified'))),
  ADD CONSTRAINT dispatch_end CHECK (planned_end ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' AND planned_end > arrival),
  ADD CONSTRAINT dispatch_travel CHECK (travel_minutes BETWEEN 0 AND 1440),
  ADD CONSTRAINT dispatch_reason CHECK (cancellation_reason IS NULL OR (status = 'cancelled' AND
    cancellation_reason IN ('crew_cancelled','rescheduled','reassigned','site_unavailable')));
--> statement-breakpoint
-- Each original reference identifies one visit slot in a message. The same
-- instruction may affect several workers, each of whom needs an independent receipt.
CREATE UNIQUE INDEX dispatch_source_versions ON timeclock.dispatch_revisions
  (worker_id, original_event_digest, source_version) WHERE original_event_digest IS NOT NULL;
