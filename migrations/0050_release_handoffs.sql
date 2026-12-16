-- One transition log per reviewed handoff and environment. Never replay old bot jobs.
CREATE TABLE core.release_handoffs (
  release_key text NOT NULL,
  step text NOT NULL CHECK (step IN ('verified','publishing','documented','dispatching','delivered','acknowledged')),
  build_sha text NOT NULL,
  actor uuid NOT NULL REFERENCES core.users(id),
  recorded_at timestamptz NOT NULL DEFAULT now(),
  evidence text,
  PRIMARY KEY (release_key, step)
);
