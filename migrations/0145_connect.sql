-- Private staff collaboration. Never publish these tables to activity, search or the portal.
-- Bind to the original site key as well as the IDs. Moving a job cannot move its private history.
CREATE TABLE core.connect_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id uuid NOT NULL,
  customer_id uuid NOT NULL,
  property_id uuid NOT NULL,
  property_key text NOT NULL,
  owner_id uuid NOT NULL REFERENCES core.users(id),
  owner_email text NOT NULL,
  request_id uuid NOT NULL,
  request_hash text NOT NULL,
  purpose text NOT NULL,
  sources jsonb NOT NULL DEFAULT '[]',
  provider text NOT NULL DEFAULT 'zoom',
  existing boolean NOT NULL DEFAULT false,
  room_id text UNIQUE,
  occurrence_id text,
  sealed_join text,
  call text NOT NULL DEFAULT 'creating',
  scope text NOT NULL DEFAULT 'off',
  method text NOT NULL DEFAULT 'fireflies',
  capture text NOT NULL DEFAULT 'off',
  recap text NOT NULL DEFAULT 'none',
  retention_days integer,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '24 hours',
  bot_at timestamptz,
  recording_at timestamptz,
  stopped_at timestamptz,
  ended_at timestamptz,
  UNIQUE(owner_id, request_id),
  CHECK (scope IN ('off','audio','screen','camera')),
  CHECK (method IN ('fireflies','zoom_computer','zoom_cloud')),
  CHECK (scope <> 'off' OR recording_at IS NULL),
  CHECK (retention_days IS NULL OR retention_days BETWEEN 1 AND 3650)
);
--> statement-breakpoint
CREATE INDEX connect_session_job ON core.connect_sessions(job_id,created_at);
--> statement-breakpoint
CREATE UNIQUE INDEX connect_session_occurrence ON core.connect_sessions(owner_id,occurrence_id) WHERE occurrence_id IS NOT NULL;
--> statement-breakpoint
CREATE TABLE core.connect_members (
  session_id uuid NOT NULL REFERENCES core.connect_sessions(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES core.users(id),
  email text NOT NULL,
  role text NOT NULL CHECK (role IN ('owner','participant')),
  consent text,
  invited_at timestamptz NOT NULL DEFAULT now(),
  consent_at timestamptz,
  launched_at timestamptz,
  joined_at timestamptz,
  revoked_at timestamptz,
  PRIMARY KEY(session_id,user_id)
);
--> statement-breakpoint
CREATE INDEX connect_member_user ON core.connect_members(user_id,session_id) WHERE revoked_at IS NULL;
--> statement-breakpoint
CREATE TABLE core.connect_audit (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid NOT NULL REFERENCES core.connect_sessions(id),
  user_id uuid REFERENCES core.users(id),
  action text NOT NULL,
  evidence jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX connect_audit_history ON core.connect_audit(session_id,created_at);
--> statement-breakpoint
CREATE TABLE core.connect_provider_limits (
  bucket text PRIMARY KEY,
  attempts timestamptz[] NOT NULL DEFAULT '{}',
  blocked_until timestamptz
);
--> statement-breakpoint
CREATE TABLE core.connect_reviews (
  candidate_id text PRIMARY KEY,
  session_id uuid NOT NULL REFERENCES core.connect_sessions(id),
  inbox_id uuid UNIQUE REFERENCES core.inbox_items(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE core.connect_recaps (
  meeting_id text PRIMARY KEY,
  session_id uuid REFERENCES core.connect_sessions(id),
  owner_email text,
  status text NOT NULL,
  basis text NOT NULL,
  confirmed_by_id uuid REFERENCES core.users(id),
  sealed_recap text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT connect_recap_status CHECK (status IN ('pending','review','failed','ready','detached')),
  CONSTRAINT connect_recap_content CHECK ((status = 'ready') = (sealed_recap IS NOT NULL)
    AND (status <> 'ready' OR (session_id IS NOT NULL AND owner_email IS NOT NULL)))
);
--> statement-breakpoint
CREATE UNIQUE INDEX connect_one_ready_recap ON core.connect_recaps(session_id) WHERE status = 'ready';
--> statement-breakpoint
CREATE INDEX connect_recap_review ON core.connect_recaps(session_id, status, updated_at);
--> statement-breakpoint
-- One replaceable cursor per member. Never add this table or either
-- private drawing table to the shared activity feed or attachment index.
CREATE TABLE core.connect_presence (
  session_id uuid NOT NULL REFERENCES core.connect_sessions(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES core.users(id) ON DELETE CASCADE,
  viewport jsonb NOT NULL,
  pointer jsonb,
  following_id uuid,
  show_id uuid,
  show_view jsonb,
  shown_at timestamptz,
  seen_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (session_id, user_id)
);
--> statement-breakpoint
-- The page key includes source kind, document ID, saved revision and sheet.
-- Keep an undo tombstone so a delayed retry cannot resurrect a stroke.
CREATE TABLE core.connect_strokes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid NOT NULL REFERENCES core.connect_sessions(id) ON DELETE CASCADE,
  page_key jsonb NOT NULL,
  user_id uuid NOT NULL REFERENCES core.users(id),
  request_id uuid NOT NULL,
  points jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  undone_at timestamptz,
  UNIQUE (session_id, user_id, request_id)
);
--> statement-breakpoint
CREATE INDEX connect_strokes_page ON core.connect_strokes (session_id, page_key, created_at);
--> statement-breakpoint
CREATE TABLE core.connect_review_copies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid NOT NULL REFERENCES core.connect_sessions(id) ON DELETE CASCADE,
  page_key jsonb NOT NULL,
  user_id uuid NOT NULL REFERENCES core.users(id),
  request_id uuid NOT NULL,
  version integer NOT NULL,
  source_page jsonb NOT NULL,
  strokes jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (session_id, user_id, request_id)
);
--> statement-breakpoint
CREATE INDEX connect_review_copies_page ON core.connect_review_copies (session_id, page_key, created_at);
