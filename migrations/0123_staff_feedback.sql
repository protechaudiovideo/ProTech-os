CREATE TABLE core.staff_feedback (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  author_id uuid REFERENCES core.users(id) ON DELETE SET NULL,
  author_name text NOT NULL,
  app text NOT NULL CHECK (char_length(btrim(app)) BETWEEN 1 AND 80),
  message text NOT NULL CHECK (char_length(btrim(message)) BETWEEN 1 AND 2000),
  created_at timestamptz NOT NULL DEFAULT now(),
  reviewed boolean NOT NULL DEFAULT false
);
--> statement-breakpoint
CREATE INDEX staff_feedback_created_idx ON core.staff_feedback (created_at, id);
