-- Existing send history remains intact. New provider calls reserve a row
-- before dispatch. Older unresolved attempts are checked under the same lock.
ALTER TABLE core.client_sends
  ADD COLUMN intent text,
  ADD COLUMN retry_of uuid,
  ADD COLUMN checked_at timestamptz;
--> statement-breakpoint
CREATE UNIQUE INDEX client_sends_pending_idx
  ON core.client_sends (document_id, channel, recipient, intent)
  WHERE intent IS NOT NULL AND status IN ('sending', 'queued', 'uncertain');
