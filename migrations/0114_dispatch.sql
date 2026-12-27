-- Planning only. Keep prior revisions for reliable retries after moves and cancellations.
-- Preserve the historical project ID if a project is later removed from the directory.
CREATE TABLE timeclock.dispatch_revisions (
  stop_id uuid NOT NULL,
  worker_id varchar NOT NULL REFERENCES timeclock.users(id),
  stop_key text NOT NULL,
  project_id varchar NOT NULL,
  arrival_date date NOT NULL,
  arrival text NOT NULL CHECK (arrival ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  status text NOT NULL CHECK (status IN ('scheduled','cancelled')),
  revision integer NOT NULL CHECK (revision > 0),
  current_revision boolean NOT NULL DEFAULT true,
  source text NOT NULL,
  changed_by text NOT NULL,
  CHECK ((source = 'manual' AND changed_by = 'admin') OR
         (source IN ('sms','call','slack','email') AND changed_by IN ('ben','mike'))),
  issued_at timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  actor_user_id uuid NOT NULL,
  event_digest text NOT NULL,
  payload_digest text NOT NULL,
  PRIMARY KEY (worker_id, stop_key, revision),
  UNIQUE (stop_id, revision),
  UNIQUE (worker_id, stop_key, event_digest)
);
--> statement-breakpoint
CREATE UNIQUE INDEX dispatch_current ON timeclock.dispatch_revisions (worker_id, stop_key)
  WHERE current_revision;
--> statement-breakpoint
CREATE UNIQUE INDEX dispatch_arrivals ON timeclock.dispatch_revisions (arrival_date, worker_id, arrival)
  WHERE current_revision AND status = 'scheduled';
