-- Keep the existing reference as the only current copy. A pre-existing profile
-- starts at revision 1. Its original importer and capture time are unknown.
ALTER TABLE core.client_archive
  ADD COLUMN profile_revision integer CHECK (profile_revision IS NULL OR (profile_revision > 0 AND kind = 'profile')),
  ADD COLUMN profile_recorded_at timestamptz,
  ADD COLUMN profile_recorded_by uuid;
--> statement-breakpoint
-- No second client assignment. Link, merge, visibility and removal follow the
-- original archive record. A permitted purge also purges its superseded copies.
CREATE TABLE core.client_profile_history (
  source_key text NOT NULL REFERENCES core.client_archive(source_key) ON DELETE CASCADE,
  revision integer NOT NULL CHECK (revision > 0),
  as_of date NOT NULL,
  sealed_data text NOT NULL,
  recorded_at timestamptz,
  recorded_by uuid,
  PRIMARY KEY (source_key, revision)
);
