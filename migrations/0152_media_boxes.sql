-- Media boxes use physical dimensions, independent of a rack's RU grid.
-- The job is immutable and a floor-plan marker can pin any historical version.
CREATE TABLE rackbuilder.media_boxes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id uuid NOT NULL REFERENCES core.projects(id),
  version integer NOT NULL CHECK (version > 0) DEFAULT 1,
  locked_by uuid REFERENCES core.users(id),
  updated_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX media_boxes_job ON rackbuilder.media_boxes(job_id, updated_at);
--> statement-breakpoint
CREATE TABLE rackbuilder.media_box_versions (
  box_id uuid NOT NULL REFERENCES rackbuilder.media_boxes(id),
  version integer NOT NULL CHECK (version > 0),
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 120),
  doc jsonb NOT NULL,
  action text NOT NULL CHECK (action IN ('create','save','duplicate','restore','lock','unlock')),
  created_by uuid NOT NULL REFERENCES core.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (box_id,version)
);
