-- Google verifies the identity. Only a ProTech authenticator writes mfa_verified_at.
-- Leave legacy sessions unverified. Never promote an in-flight challenge.
ALTER TABLE core.sessions ADD COLUMN google_verified_at timestamptz;
