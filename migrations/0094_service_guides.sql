-- Preserve the original ID for unit one and all legacy registrations. A register sync
-- expands confirmed units only. Never manufacture serials or rewrite historical jobs.
DROP INDEX core.site_equipment_source_idx;
ALTER TABLE core.site_equipment
  ADD COLUMN source_unit integer NOT NULL DEFAULT 1 CHECK (source_unit > 0),
  ADD COLUMN custody_id uuid REFERENCES purchasing.custody(id),
  ADD COLUMN custody_unit integer CHECK (custody_unit > 0),
  ADD CONSTRAINT site_equipment_has_lot CHECK ((custody_id IS NULL) = (custody_unit IS NULL)),
  ADD COLUMN replaces_id uuid REFERENCES core.site_equipment(id),
  ADD COLUMN configuration_ref text,
  ADD COLUMN guide_topic text,
  ADD COLUMN manual_url text,
  ADD COLUMN source_current boolean NOT NULL DEFAULT true,
  ADD COLUMN field_reviewed boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX site_equipment_source_idx ON core.site_equipment(site_id, source_item_id, source_unit) WHERE custody_id IS NULL;
CREATE UNIQUE INDEX site_equipment_custody_idx ON core.site_equipment(custody_id, custody_unit);
CREATE UNIQUE INDEX site_equipment_replaces_idx ON core.site_equipment(replaces_id);
CREATE INDEX site_equipment_job_idx ON core.site_equipment(job_id);
--> statement-breakpoint
-- No default provider number, guessed availability, service enrollment or client access.
CREATE TABLE core.service_support_contacts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  phone text NOT NULL,
  request_url text,
  source_ref text NOT NULL,
  verified_on date NOT NULL,
  valid_through date NOT NULL CHECK (valid_through >= verified_on),
  verified_by uuid NOT NULL REFERENCES core.users(id),
  verified_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz
);
CREATE UNIQUE INDEX service_phone_current ON core.service_support_contacts((true)) WHERE revoked_at IS NULL;
CREATE TABLE core.service_guide_reviews (
  job_id uuid PRIMARY KEY REFERENCES core.projects(id) ON DELETE CASCADE,
  site_id uuid NOT NULL REFERENCES core.service_sites(id),
  demonstrated_on date,
  topics text[] NOT NULL DEFAULT '{}',
  received_on date,
  received_version text,
  approved_version text,
  approved_portal_id uuid REFERENCES core.client_portals(id) ON DELETE SET NULL,
  updated_by uuid NOT NULL REFERENCES core.users(id),
  updated_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
-- A single handover schedules one owner call. Project and date keep retries tied to
-- the reviewed handover, independent of subscription, payment and support acceptance.
CREATE TABLE core.service_checkin_events (
  id uuid PRIMARY KEY,
  job_id uuid NOT NULL REFERENCES core.projects(id) ON DELETE CASCADE,
  handover_on date NOT NULL,
  handover_revision integer NOT NULL,
  FOREIGN KEY(job_id,handover_revision) REFERENCES core.job_handover_events(job_id,revision) ON DELETE CASCADE,
  outcome text NOT NULL CHECK (outcome IN ('spoke','no_answer','call_later','already_spoke')),
  retry_on date,
  actor_id uuid NOT NULL REFERENCES core.users(id),
  recorded_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((outcome IN ('no_answer','call_later')) = (retry_on IS NOT NULL))
);
CREATE INDEX service_checkin_job_idx ON core.service_checkin_events(job_id,handover_revision,handover_on,recorded_at DESC);
--> statement-breakpoint
-- A returned device and its installed, tested successor stay on the same case.
CREATE TABLE core.service_returns (
  ticket_id uuid NOT NULL REFERENCES core.service_tickets(id) ON DELETE CASCADE,
  equipment_id uuid NOT NULL REFERENCES core.site_equipment(id),
  replacement_id uuid UNIQUE REFERENCES core.site_equipment(id),
  delivered_on date,
  installed_on date,
  retested_on date,
  credit text NOT NULL DEFAULT 'review' CHECK (credit IN ('review','pending','not_required','received')),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (ticket_id, equipment_id),
  UNIQUE (equipment_id),
  CHECK ((replacement_id IS NULL) = (installed_on IS NULL)),
  CHECK (installed_on IS NULL OR (delivered_on IS NOT NULL AND installed_on >= delivered_on)),
  CHECK (retested_on IS NULL OR (installed_on IS NOT NULL AND retested_on >= installed_on))
);
--> statement-breakpoint
-- Reconciliation never changes Time Clock, payroll, agreement terms or an invoice.
CREATE TABLE core.service_time_matches (
  log_id uuid NOT NULL REFERENCES core.service_work_logs(id) ON DELETE CASCADE,
  entry_id text NOT NULL,
  same_work boolean NOT NULL,
  minutes integer NOT NULL,
  reviewed_by uuid NOT NULL REFERENCES core.users(id),
  reviewed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (log_id, entry_id)
);
CREATE UNIQUE INDEX service_time_same_log ON core.service_time_matches(log_id) WHERE same_work;
CREATE UNIQUE INDEX service_time_same_entry ON core.service_time_matches(entry_id) WHERE same_work;
--> statement-breakpoint
-- Reserve the source evidence, never an amount. A call may fit several open
-- tickets on one property, but it can contribute to only one of them.
CREATE TABLE core.service_time_assignments (
  entry_id text PRIMARY KEY,
  ticket_id uuid NOT NULL REFERENCES core.service_tickets(id) ON DELETE CASCADE,
  assigned_by uuid NOT NULL REFERENCES core.users(id),
  assigned_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX service_time_assignments_ticket_idx ON core.service_time_assignments(ticket_id);
