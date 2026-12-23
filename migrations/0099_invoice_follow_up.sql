-- Preserve prior reminders and their unique milestone/invoice levels. One morning can
-- have an email and a text draft. It can never produce two independent sender claims.
ALTER TABLE core.invoice_reminders
  ADD COLUMN planned_on date,
  ADD COLUMN action text NOT NULL DEFAULT 'legacy_email',
  ADD COLUMN sms_status text,
  ADD COLUMN sms_body text,
  ADD COLUMN provider_id text,
  ADD COLUMN review jsonb;
--> statement-breakpoint
CREATE UNIQUE INDEX invoice_reminders_day_idx
  ON core.invoice_reminders (coalesce(milestone_id, invoice_id), planned_on)
  WHERE planned_on IS NOT NULL;
--> statement-breakpoint
CREATE TABLE core.invoice_follow_up_controls (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id uuid UNIQUE REFERENCES core.invoices(id) ON DELETE CASCADE,
  milestone_id uuid UNIQUE REFERENCES core.invoice_milestones(id) ON DELETE CASCADE,
  reviewed_reply_at timestamptz,
  permitted_mobile text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (num_nonnulls(invoice_id, milestone_id) = 1)
);
--> statement-breakpoint
-- Previously issued, held or sent invoices retain their states and counts.
ALTER TABLE core.invoices
  ADD COLUMN delivery_attempt uuid,
  ADD COLUMN delivery_started_at timestamptz,
  ADD COLUMN delivery_recipient text,
  ADD COLUMN delivery_provider_id text;
