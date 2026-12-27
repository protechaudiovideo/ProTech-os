-- An explicit response applies only to the assigned revision. No backfill or
-- inherited value when a stop is changed, reinstated or cancelled.
ALTER TABLE timeclock.dispatch_revisions ADD COLUMN acknowledged_at timestamptz;
