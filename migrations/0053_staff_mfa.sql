-- NULL dates intentionally force legacy password rotation and invalidate old
-- browser sessions. Old rows can expire normally. No token or user is deleted.
ALTER TABLE core.users ADD COLUMN password_changed_at timestamptz;
--> statement-breakpoint
ALTER TABLE core.sessions ADD COLUMN mfa_verified_at timestamptz,
  ADD COLUMN password_expires_at timestamptz;
--> statement-breakpoint
CREATE TABLE core.mfa_factors (
  user_id uuid PRIMARY KEY REFERENCES core.users(id) ON DELETE CASCADE,
  secret text NOT NULL,
  last_step integer NOT NULL,
  recovery_hashes text[] NOT NULL
);
--> statement-breakpoint
CREATE TABLE core.mfa_challenges (
  id text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES core.users(id) ON DELETE CASCADE,
  method text NOT NULL CHECK (method IN ('password','google')),
  pending_secret text,
  replacing boolean NOT NULL DEFAULT false,
  expires_at timestamptz NOT NULL
);
--> statement-breakpoint
CREATE INDEX mfa_challenges_user_idx ON core.mfa_challenges(user_id);
--> statement-breakpoint
CREATE INDEX mfa_challenges_expiry_idx ON core.mfa_challenges(expires_at);
