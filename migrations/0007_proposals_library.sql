-- Proposals library (D-01 labor rates, D-02 payment options, D-03/D-17 service plans). Kept in Fieldline's
-- style: tenant-scoped, a rev per row for edit-conflict checks, JSON data per kind.
CREATE TABLE proposals.library_items (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES proposals.tenants(id),
  kind TEXT NOT NULL CHECK (kind IN ('labor_rate','payment_option','service_plan')),
  name TEXT NOT NULL,
  data TEXT NOT NULL,
  is_default BIGINT NOT NULL DEFAULT 0,
  retired_at TEXT,
  rev BIGINT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE INDEX library_items_tenant ON proposals.library_items(tenant_id, kind, lower(name));
