CREATE TABLE core.staff_feedback_replies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  feedback_id uuid NOT NULL REFERENCES core.staff_feedback(id) ON DELETE CASCADE,
  author_id uuid REFERENCES core.users(id) ON DELETE SET NULL,
  author_name text NOT NULL,
  message text NOT NULL CHECK (char_length(btrim(message)) BETWEEN 1 AND 2000),
  client_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
--> statement-breakpoint
CREATE UNIQUE INDEX staff_feedback_replies_retry_idx ON core.staff_feedback_replies (feedback_id, author_id, client_id);
--> statement-breakpoint
CREATE INDEX staff_feedback_replies_thread_idx ON core.staff_feedback_replies (feedback_id, created_at, id);
--> statement-breakpoint
CREATE INDEX staff_feedback_author_idx ON core.staff_feedback (author_id);
