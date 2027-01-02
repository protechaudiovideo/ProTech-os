-- One immutable report per feedback conversation, separate from development approvals.
CREATE TABLE core.feedback_bugs (
  feedback_id uuid PRIMARY KEY REFERENCES core.staff_feedback(id) ON DELETE CASCADE,
  retry_key text NOT NULL UNIQUE,
  fingerprint text NOT NULL,
  page text NOT NULL,
  revision text,
  width integer NOT NULL,
  height integer NOT NULL,
  sealed_image text,
  status text NOT NULL CHECK (status IN ('held','queued','assessing','assessed','blocked')),
  assessment text,
  worker_token_id uuid REFERENCES core.api_tokens(id),
  lease uuid,
  lease_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT feedback_bugs_active CHECK (
    (status='assessing') = (lease_until IS NOT NULL) AND
    (status='assessing') = (lease IS NOT NULL) AND
    (status NOT IN ('queued','assessing') OR worker_token_id IS NOT NULL) AND
    (status <> 'assessed' OR assessment IS NOT NULL)
  )
);
--> statement-breakpoint
CREATE INDEX feedback_bugs_status_idx ON core.feedback_bugs(status, created_at);
