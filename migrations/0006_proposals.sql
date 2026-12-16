-- Proposals module: Fieldline's tables (migrations 0001, 0004, 0005) in the proposals schema.
-- Fieldline's users, sessions and api_tokens are not carried over: ProTech OS sign-in and bot tokens replace them.
-- clients.customer_id links each Fieldline client to its CRM customer.
CREATE SCHEMA IF NOT EXISTS "proposals";
--> statement-breakpoint
CREATE TABLE proposals.tenants (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  revision BIGINT NOT NULL DEFAULT 0,
  company TEXT NOT NULL,
  company_rev BIGINT NOT NULL DEFAULT 0,
  sample_data BIGINT NOT NULL DEFAULT 0,
  next_quote_number BIGINT NOT NULL DEFAULT 1001,
  next_project_number BIGINT NOT NULL DEFAULT 1001,
  next_change_order_number BIGINT NOT NULL DEFAULT 1001,
  next_payment_number BIGINT NOT NULL DEFAULT 1001,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE TABLE proposals.clients (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES proposals.tenants(id),
  name TEXT NOT NULL,
  contact TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL DEFAULT '',
  rev BIGINT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE INDEX clients_tenant ON proposals.clients(tenant_id, name);
--> statement-breakpoint
CREATE TABLE proposals.opportunities (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES proposals.tenants(id),
  client_id TEXT NOT NULL REFERENCES proposals.clients(id),
  name TEXT NOT NULL,
  stage TEXT NOT NULL CHECK (stage IN ('new','discovery','estimating','proposal','on_hold','won','lost')),
  budget_cents BIGINT NOT NULL DEFAULT 0 CHECK (budget_cents >= 0),
  target_date TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  rev BIGINT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE INDEX opportunities_tenant ON proposals.opportunities(tenant_id, stage);
--> statement-breakpoint
CREATE TABLE proposals.quotes (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES proposals.tenants(id),
  opportunity_id TEXT NOT NULL REFERENCES proposals.opportunities(id),
  number TEXT NOT NULL,
  version BIGINT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('open','presented','accepted','declined')),
  expires_on TEXT NOT NULL,
  content TEXT NOT NULL,
  total_cents BIGINT NOT NULL DEFAULT 0,
  parent_quote_id TEXT,
  source_transcript_id TEXT,
  accepted_publication_id TEXT,
  acceptance_snapshot TEXT,
  rev BIGINT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX quotes_number ON proposals.quotes(tenant_id, number);
--> statement-breakpoint
CREATE UNIQUE INDEX quotes_version ON proposals.quotes(tenant_id, opportunity_id, version);
--> statement-breakpoint
CREATE INDEX quotes_tenant ON proposals.quotes(tenant_id, status);
--> statement-breakpoint
CREATE TABLE proposals.templates (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES proposals.tenants(id),
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL,
  rev BIGINT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE INDEX templates_tenant ON proposals.templates(tenant_id);
--> statement-breakpoint
CREATE TABLE proposals.projects (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES proposals.tenants(id),
  number TEXT NOT NULL,
  name TEXT NOT NULL,
  client_id TEXT NOT NULL REFERENCES proposals.clients(id),
  opportunity_id TEXT NOT NULL REFERENCES proposals.opportunities(id),
  quote_id TEXT NOT NULL REFERENCES proposals.quotes(id),
  status TEXT NOT NULL CHECK (status IN ('planning','in_progress','complete')),
  accepted TEXT NOT NULL,
  bom TEXT NOT NULL,
  contract_cents BIGINT NOT NULL,
  base_contract_cents BIGINT NOT NULL,
  payment_schedule TEXT NOT NULL,
  contract_quote TEXT NOT NULL,
  change_order_revision BIGINT NOT NULL DEFAULT 0,
  applied_change_order_ids TEXT NOT NULL DEFAULT '[]',
  rev BIGINT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX projects_quote ON proposals.projects(tenant_id, quote_id);
--> statement-breakpoint
CREATE UNIQUE INDEX projects_opportunity ON proposals.projects(tenant_id, opportunity_id);
--> statement-breakpoint
CREATE UNIQUE INDEX projects_number ON proposals.projects(tenant_id, number);
--> statement-breakpoint
CREATE TABLE proposals.tasks (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES proposals.tenants(id),
  project_id TEXT NOT NULL REFERENCES proposals.projects(id),
  title TEXT NOT NULL,
  due_date TEXT NOT NULL DEFAULT '',
  done BIGINT NOT NULL DEFAULT 0,
  position BIGINT NOT NULL,
  created_at TEXT NOT NULL,
  completed_at TEXT
);
--> statement-breakpoint
CREATE INDEX tasks_project ON proposals.tasks(tenant_id, project_id, position);
--> statement-breakpoint
CREATE TABLE proposals.change_orders (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES proposals.tenants(id),
  project_id TEXT NOT NULL REFERENCES proposals.projects(id),
  number TEXT NOT NULL,
  title TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN ('open','presented','accepted','declined')),
  base_revision BIGINT NOT NULL,
  base_contract_cents BIGINT NOT NULL,
  base_lines TEXT NOT NULL,
  proposed TEXT NOT NULL,
  delta_cents BIGINT NOT NULL,
  rev BIGINT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  applied_at TEXT
);
--> statement-breakpoint
CREATE UNIQUE INDEX change_orders_number ON proposals.change_orders(tenant_id, number);
--> statement-breakpoint
CREATE INDEX change_orders_project ON proposals.change_orders(tenant_id, project_id);
--> statement-breakpoint
CREATE TABLE proposals.activity (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES proposals.tenants(id),
  at TEXT NOT NULL,
  kind TEXT NOT NULL,
  text TEXT NOT NULL,
  ref_type TEXT NOT NULL DEFAULT '',
  ref_id TEXT NOT NULL DEFAULT ''
);
--> statement-breakpoint
CREATE INDEX activity_tenant ON proposals.activity(tenant_id, id DESC);
--> statement-breakpoint
CREATE TABLE proposals.products (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES proposals.tenants(id),
  name TEXT NOT NULL,
  sku TEXT NOT NULL,
  sku_norm TEXT NOT NULL,
  manufacturer TEXT NOT NULL DEFAULT '',
  manufacturer_norm TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT '',
  cost_cents BIGINT NOT NULL DEFAULT 0 CHECK (cost_cents >= 0),
  price_cents BIGINT NOT NULL DEFAULT 0 CHECK (price_cents >= 0),
  labor_hours DOUBLE PRECISION NOT NULL DEFAULT 0,
  taxable BIGINT NOT NULL DEFAULT 1,
  description TEXT NOT NULL DEFAULT '',
  image_url TEXT NOT NULL DEFAULT '',
  source_url TEXT NOT NULL DEFAULT '',
  supplier TEXT NOT NULL DEFAULT '',
  supplier_sku TEXT NOT NULL DEFAULT '',
  unit TEXT NOT NULL DEFAULT 'ea',
  pricing_status TEXT NOT NULL CHECK (pricing_status IN ('verified','needs_price','sample')),
  search_text TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX products_identity ON proposals.products(tenant_id, manufacturer_norm, sku_norm);
--> statement-breakpoint
CREATE INDEX products_sku ON proposals.products(tenant_id, sku_norm);
--> statement-breakpoint
CREATE INDEX products_category ON proposals.products(tenant_id, category, name);
--> statement-breakpoint
CREATE INDEX products_name ON proposals.products(tenant_id, name);
--> statement-breakpoint
CREATE TABLE proposals.catalog_imports (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES proposals.tenants(id),
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'running',
  added BIGINT NOT NULL DEFAULT 0,
  updated BIGINT NOT NULL DEFAULT 0,
  batches BIGINT NOT NULL DEFAULT 0,
  row_count BIGINT NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE INDEX catalog_imports_tenant ON proposals.catalog_imports(tenant_id, created_at DESC);
--> statement-breakpoint
CREATE TABLE proposals.assets (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES proposals.tenants(id),
  storage_key TEXT NOT NULL,
  filename TEXT NOT NULL,
  content_type TEXT NOT NULL,
  size_bytes BIGINT NOT NULL,
  sha256 TEXT NOT NULL,
  created_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE INDEX assets_tenant ON proposals.assets(tenant_id, created_at DESC);
--> statement-breakpoint
CREATE TABLE proposals.idempotency (
  tenant_id TEXT NOT NULL REFERENCES proposals.tenants(id),
  request_id TEXT NOT NULL,
  operation TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  selected_id TEXT,
  result TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, request_id)
);
--> statement-breakpoint
CREATE TABLE proposals.transcripts (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES proposals.tenants(id),
  opportunity_id TEXT NOT NULL REFERENCES proposals.opportunities(id),
  title TEXT NOT NULL,
  source_kind TEXT NOT NULL CHECK (source_kind IN ('plaud-export','pasted','file','plaud-mcp','agent')),
  source_name TEXT NOT NULL DEFAULT '',
  source_id TEXT NOT NULL DEFAULT '',
  source_key TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  transcript TEXT NOT NULL,
  segments TEXT NOT NULL,
  analysis TEXT,
  provider TEXT,
  status TEXT NOT NULL CHECK (status IN ('imported','analyzing','review','applied')),
  last_error TEXT,
  applied_quote_id TEXT,
  lease_id TEXT,
  lease_expires_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX transcripts_source ON proposals.transcripts(tenant_id, opportunity_id, source_key);
--> statement-breakpoint
CREATE INDEX transcripts_tenant ON proposals.transcripts(tenant_id, created_at DESC);
--> statement-breakpoint
CREATE TABLE proposals.publications (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES proposals.tenants(id),
  quote_id TEXT NOT NULL REFERENCES proposals.quotes(id),
  quote_number TEXT NOT NULL,
  quote_version BIGINT NOT NULL,
  fingerprint TEXT NOT NULL,
  document TEXT NOT NULL,
  created_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX publications_fingerprint ON proposals.publications(tenant_id, quote_id, fingerprint);
--> statement-breakpoint
CREATE TABLE proposals.publication_events (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES proposals.tenants(id),
  publication_id TEXT NOT NULL REFERENCES proposals.publications(id),
  kind TEXT NOT NULL CHECK (kind IN ('created','offline_acceptance')),
  actor_name TEXT NOT NULL,
  approver_name TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX publication_events_created ON proposals.publication_events(publication_id) WHERE kind = 'created';
--> statement-breakpoint
CREATE UNIQUE INDEX publication_events_acceptance ON proposals.publication_events(publication_id) WHERE kind = 'offline_acceptance';
--> statement-breakpoint
CREATE TABLE proposals.payment_requests (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES proposals.tenants(id),
  reference TEXT NOT NULL,
  project_id TEXT NOT NULL,
  project_name TEXT NOT NULL,
  client_name TEXT NOT NULL,
  milestone_key TEXT NOT NULL,
  milestone_label TEXT NOT NULL,
  title TEXT NOT NULL,
  amount_cents BIGINT NOT NULL CHECK (amount_cents > 0),
  status TEXT NOT NULL CHECK (status IN ('ready','processing','verification_required','failed','expired','paid','refunded','disputed')),
  method TEXT NOT NULL DEFAULT '',
  is_demo BIGINT NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  checked_at TEXT,
  paid_at TEXT,
  stripe_session_id TEXT,
  stripe_payment_intent_id TEXT,
  stripe_key_hash TEXT,
  session_expires_at TEXT,
  attempt_number BIGINT NOT NULL DEFAULT 0,
  attempt_started_at TEXT,
  attempt_idempotency_key TEXT,
  lock_id TEXT,
  lock_expires_at TEXT,
  verification TEXT,
  last_error TEXT,
  updated_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX payment_requests_milestone ON proposals.payment_requests(tenant_id, project_id, milestone_key);
--> statement-breakpoint
CREATE UNIQUE INDEX payment_requests_reference ON proposals.payment_requests(tenant_id, reference);
--> statement-breakpoint
CREATE TABLE proposals.qbo_connections (
  tenant_id TEXT PRIMARY KEY REFERENCES proposals.tenants(id),
  realm_id TEXT NOT NULL,
  company_name TEXT NOT NULL DEFAULT '',
  environment TEXT NOT NULL DEFAULT 'sandbox',
  token_ciphertext TEXT NOT NULL,
  access_expires_at TEXT NOT NULL,
  refresh_expires_at TEXT,
  connected_at TEXT NOT NULL,
  last_checked_at TEXT,
  status TEXT NOT NULL DEFAULT 'connected',
  last_error TEXT,
  refresh_lock_id TEXT,
  refresh_lock_expires_at TEXT,
  updated_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE TABLE proposals.qbo_oauth_states (
  state_hash TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES proposals.tenants(id),
  user_id TEXT NOT NULL,
  browser_hash TEXT NOT NULL,
  expected_realm TEXT,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  cancelled_at TEXT
);
--> statement-breakpoint
CREATE INDEX qbo_oauth_states_tenant ON proposals.qbo_oauth_states(tenant_id);
--> statement-breakpoint
ALTER TABLE proposals.payment_requests ADD COLUMN attempt_state TEXT;
--> statement-breakpoint
ALTER TABLE proposals.payment_requests ADD COLUMN attempt_expires_at TEXT;
--> statement-breakpoint
ALTER TABLE proposals.payment_requests ADD COLUMN lock_purpose TEXT;
--> statement-breakpoint
ALTER TABLE proposals.payment_requests ADD COLUMN provider_status TEXT;
--> statement-breakpoint
ALTER TABLE proposals.payment_requests ADD COLUMN milestone_due TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE proposals.payment_requests ADD COLUMN basis_points INTEGER;
--> statement-breakpoint
CREATE TABLE proposals.asset_blobs (
  storage_key TEXT PRIMARY KEY,
  bytes BYTEA NOT NULL,
  content_type TEXT NOT NULL,
  created_at TEXT NOT NULL
);
--> statement-breakpoint
ALTER TABLE proposals.clients ADD COLUMN customer_id uuid REFERENCES core.customers(id) ON DELETE SET NULL;
--> statement-breakpoint
CREATE INDEX clients_customer ON proposals.clients(customer_id);
