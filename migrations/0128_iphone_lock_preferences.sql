-- One native iPhone return-lock preference per person. No biometric or device data.
-- People without a row keep the original immediate lock.
CREATE TABLE core.iphone_lock_preferences (
  user_id uuid PRIMARY KEY REFERENCES core.users(id) ON DELETE CASCADE,
  iphone_lock text NOT NULL DEFAULT 'immediate',
  CONSTRAINT iphone_lock_choice CHECK (iphone_lock IN ('off', 'immediate', 'fiveMinutes'))
);
