-- A calendar entry and a job stage are not evidence of completed work.
-- Existing schedules, signed prices and issued invoices remain untouched.
CREATE TABLE core.job_billing_evidence (
  job_id uuid PRIMARY KEY REFERENCES core.projects(id) ON DELETE CASCADE,
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  prewire_complete_on date,
  prewire_return_on date,
  first_install_on date,
  install_canceled_on date,
  handover_on date,
  punch_complete_on date,
  prewire_proof jsonb,
  install_proof jsonb,
  handover_proof jsonb,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (prewire_complete_on IS NULL OR prewire_return_on IS NULL),
  CHECK (first_install_on IS NULL OR install_canceled_on IS NULL),
  CHECK (handover_on IS NULL OR (first_install_on IS NOT NULL AND handover_on >= first_install_on))
);
--> statement-breakpoint
ALTER TABLE core.invoice_milestones ADD COLUMN follow_up_hold jsonb;
--> statement-breakpoint
ALTER TABLE core.invoices ADD COLUMN follow_up_hold jsonb;
