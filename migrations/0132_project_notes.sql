-- Internal updates belong to one materials project. A deleted list leaves its
-- history unlinked and inaccessible, even if its old ID is reused.
CREATE TABLE projects.project_notes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id varchar REFERENCES projects.projects(id) ON DELETE SET NULL,
  author_id uuid REFERENCES core.users(id) ON DELETE SET NULL,
  author_name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  body text NOT NULL CHECK (char_length(body) <= 16000),
  voice_id uuid UNIQUE REFERENCES core.files(id),
  request_id uuid NOT NULL,
  request_hash text NOT NULL,
  UNIQUE (author_id, request_id)
);
--> statement-breakpoint
CREATE INDEX project_notes_feed_idx ON projects.project_notes (project_id, created_at DESC, id DESC);
--> statement-breakpoint
-- Link to the original photo, including its current markup. Reads recheck
-- that the job at publication is still the job of both the photo and list.
CREATE TABLE projects.project_note_photos (
  note_id uuid NOT NULL REFERENCES projects.project_notes(id) ON DELETE CASCADE,
  photo_id uuid NOT NULL REFERENCES core.photos(id) ON DELETE CASCADE,
  job_id uuid NOT NULL REFERENCES core.projects(id) ON DELETE CASCADE,
  position smallint NOT NULL CHECK (position BETWEEN 0 AND 11),
  PRIMARY KEY (note_id, photo_id),
  UNIQUE (note_id, position)
);
--> statement-breakpoint
CREATE INDEX project_note_photo_idx ON projects.project_note_photos(photo_id);
--> statement-breakpoint
CREATE INDEX project_note_job_idx ON projects.project_note_photos(job_id);
