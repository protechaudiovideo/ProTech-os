-- NULL method preserves pre-existing sign-in options. No user data is rewritten.
ALTER TABLE core.users
  ADD COLUMN auth_method text CHECK (auth_method IN ('google', 'password')),
  ADD COLUMN invite_accepted_at timestamptz;
--> statement-breakpoint
ALTER TABLE core.oauth_states
  ADD COLUMN invite_link_id uuid REFERENCES core.account_links(id) ON DELETE CASCADE;
