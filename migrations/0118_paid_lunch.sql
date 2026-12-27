-- Employee annotations only. Paid lunch is already within the existing punches.
-- No backfill: a missing answer and an explicit "no lunch" are different.
CREATE TABLE timeclock.paid_lunches (
  worker_id varchar NOT NULL REFERENCES timeclock.users(id),
  work_date date NOT NULL,
  start_time time(0),
  minutes integer NOT NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (work_date, worker_id),
  CHECK ((start_time IS NULL AND minutes = 0) OR
    (start_time IS NOT NULL AND start_time < TIME '24:00' AND
     EXTRACT(SECOND FROM start_time) = 0 AND minutes BETWEEN 1 AND 1440))
);
