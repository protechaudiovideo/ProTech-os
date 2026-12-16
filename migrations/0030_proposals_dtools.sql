-- Proposals toward replacing D-Tools (plan 5.9, D-36). Plain SQL in the `proposals` schema, like 0006/0007.
-- Nothing is dropped or deleted; the publication-event check gains one kind.

-- A proposal's job before acceptance ("Design racks" on a draft): the opportunity's CRM job.
ALTER TABLE proposals.opportunities ADD COLUMN core_project_id uuid REFERENCES core.projects(id) ON DELETE SET NULL;--> statement-breakpoint
CREATE INDEX opportunities_core_project_idx ON proposals.opportunities(core_project_id);--> statement-breakpoint

-- A fixed copy shared on the customer's private link (the person copies the link; nothing is sent).
ALTER TABLE proposals.publications ADD COLUMN shared_at TEXT;--> statement-breakpoint
ALTER TABLE proposals.publications ADD COLUMN shared_by TEXT NOT NULL DEFAULT '';--> statement-breakpoint

-- Acceptance with the client's e-signature (ProTech Sign) is its own event kind, next to recorded offline approval.
ALTER TABLE proposals.publication_events DROP CONSTRAINT IF EXISTS publication_events_kind_check;--> statement-breakpoint
ALTER TABLE proposals.publication_events ADD CONSTRAINT publication_events_kind_check CHECK (kind IN ('created','offline_acceptance','signed_acceptance'));--> statement-breakpoint
CREATE UNIQUE INDEX publication_events_signed ON proposals.publication_events(publication_id) WHERE kind = 'signed_acceptance';--> statement-breakpoint

-- One Sign document per shared copy the client chose to sign.
CREATE TABLE proposals.signature_requests (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES proposals.tenants(id),
  publication_id TEXT NOT NULL REFERENCES proposals.publications(id),
  quote_id TEXT NOT NULL REFERENCES proposals.quotes(id),
  customer_id uuid REFERENCES core.customers(id) ON DELETE SET NULL,
  sign_document_id uuid NOT NULL,
  signer_name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting','signed','accepted','stale','declined')),
  created_at TEXT NOT NULL,
  completed_at TEXT
);--> statement-breakpoint
CREATE UNIQUE INDEX signature_requests_publication ON proposals.signature_requests(publication_id) WHERE status IN ('waiting','signed','accepted');--> statement-breakpoint
CREATE INDEX signature_requests_document ON proposals.signature_requests(sign_document_id);--> statement-breakpoint

-- What acceptance created: the CRM job, the Projects materials list, and the frozen payment milestones.
CREATE TABLE proposals.job_handoffs (
  project_id TEXT PRIMARY KEY REFERENCES proposals.projects(id),
  tenant_id TEXT NOT NULL REFERENCES proposals.tenants(id),
  quote_id TEXT NOT NULL,
  core_project_id uuid REFERENCES core.projects(id) ON DELETE SET NULL,
  materials_project_id TEXT,
  equipment_lines BIGINT NOT NULL DEFAULT 0,
  milestones TEXT NOT NULL DEFAULT '[]',
  method TEXT NOT NULL DEFAULT 'offline_acceptance',
  signer_name TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);--> statement-breakpoint
CREATE INDEX job_handoffs_core_project_idx ON proposals.job_handoffs(core_project_id);--> statement-breakpoint

-- A job's lifecycle change order turned into a change-order proposal (once each).
CREATE TABLE proposals.change_order_links (
  lifecycle_change_order_id uuid PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES proposals.tenants(id),
  core_project_id uuid REFERENCES core.projects(id) ON DELETE SET NULL,
  kind TEXT NOT NULL CHECK (kind IN ('change_order','quote')),
  ref_id TEXT NOT NULL,
  created_at TEXT NOT NULL
);
