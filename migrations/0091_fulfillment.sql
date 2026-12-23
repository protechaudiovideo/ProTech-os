-- Room requirements are separate from physical custody. A site courier is
-- planning evidence only. Historical events survive changes to the source list.
CREATE TABLE purchasing.room_requirements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id text NOT NULL,
  item_id text NOT NULL,
  room text NOT NULL CHECK (btrim(room) <> ''),
  phase text NOT NULL,
  visit_id uuid,
  quantity integer NOT NULL CHECK (quantity > 0),
  bench_required boolean NOT NULL DEFAULT false,
  lead_days integer NOT NULL DEFAULT 0 CHECK (lead_days >= 0),
  shipping_days integer NOT NULL DEFAULT 0 CHECK (shipping_days >= 0),
  test_days integer NOT NULL DEFAULT 0 CHECK (test_days >= 0),
  staging_days integer NOT NULL DEFAULT 0 CHECK (staging_days >= 0),
  return_days integer CHECK (return_days > 0),
  eta date,
  courier jsonb,
  basis text NOT NULL,
  revision uuid NOT NULL DEFAULT gen_random_uuid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz
);
--> statement-breakpoint
CREATE UNIQUE INDEX room_requirements_scope ON purchasing.room_requirements
(item_id, lower(btrim(room)), phase, coalesce(visit_id::text,'')) WHERE archived_at IS NULL;
--> statement-breakpoint
CREATE INDEX room_requirements_project ON purchasing.room_requirements(project_id) WHERE archived_at IS NULL;
--> statement-breakpoint
CREATE TABLE purchasing.custody (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  requirement_id uuid NOT NULL REFERENCES purchasing.room_requirements(id),
  inventory_id text,
  order_line_id uuid,
  replaces_id uuid REFERENCES purchasing.custody(id),
  quantity integer NOT NULL CHECK (quantity > 0),
  state text NOT NULL CHECK (state IN ('reserved','picked_up','received','usable','staged','loaded','installed','damaged','returned','restocked','released')),
  serial text CHECK (serial IS NULL OR (quantity=1 AND btrim(serial) <> '')),
  reference text,
  holder text,
  bin text,
  van text,
  keep_box boolean NOT NULL DEFAULT false,
  cleanup_done boolean NOT NULL DEFAULT false,
  bench_passed boolean,
  credit_pending boolean NOT NULL DEFAULT false,
  revision uuid NOT NULL DEFAULT gen_random_uuid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX custody_scope ON purchasing.custody(requirement_id);
--> statement-breakpoint
CREATE INDEX custody_stock ON purchasing.custody(inventory_id) WHERE state = 'reserved';
--> statement-breakpoint
CREATE INDEX custody_order ON purchasing.custody(order_line_id) WHERE order_line_id IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX custody_active_serial ON purchasing.custody(lower(btrim(serial)))
  WHERE serial IS NOT NULL AND state NOT IN ('returned','restocked','released');
--> statement-breakpoint
CREATE TABLE purchasing.custody_events (
  id uuid PRIMARY KEY,
  item_id text NOT NULL,
  requirement_id uuid NOT NULL REFERENCES purchasing.room_requirements(id),
  custody_id uuid REFERENCES purchasing.custody(id),
  action text NOT NULL,
  actor_id uuid NOT NULL,
  actor_name text NOT NULL,
  source text NOT NULL,
  input_hash text NOT NULL,
  proof text,
  snapshot jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX custody_event_history ON purchasing.custody_events(item_id,created_at);
--> statement-breakpoint
-- Preserve holds when the older inventory tools edit stock directly. The
-- staging transaction changes the hold to a physical pull before decrement.
CREATE FUNCTION inventory.protect_room_reservations() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE held integer;
BEGIN
  SELECT coalesce(sum(quantity),0) INTO held FROM purchasing.custody WHERE inventory_id = OLD.id AND state='reserved';
  IF held > 0 AND (TG_OP='DELETE' OR coalesce(NEW.quantity,0) < held OR
     (OLD.folder_id, OLD.name, OLD.barcode, OLD.source_item_id, OLD.project_status, OLD.is_ordered, OLD.category, OLD.wire_length_ft, OLD.sundry_tracking_mode)
       IS DISTINCT FROM
     (NEW.folder_id, NEW.name, NEW.barcode, NEW.source_item_id, NEW.project_status, NEW.is_ordered, NEW.category, NEW.wire_length_ft, NEW.sundry_tracking_mode)) THEN
    RAISE EXCEPTION 'Release room reservations before changing this stock.' USING ERRCODE='23514';
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER protect_room_reservations BEFORE UPDATE OR DELETE ON inventory.items
FOR EACH ROW EXECUTE FUNCTION inventory.protect_room_reservations();
--> statement-breakpoint
ALTER TABLE purchasing.requests
  ADD COLUMN issue_ref text,
  ADD COLUMN purpose text NOT NULL DEFAULT 'standard' CHECK (purpose IN ('standard','unexpected','substitution','test')),
  ADD COLUMN ancillary_cents integer NOT NULL DEFAULT 0 CHECK (ancillary_cents >= 0);
--> statement-breakpoint
CREATE INDEX purchase_requests_issue ON purchasing.requests(issue_ref) WHERE issue_ref IS NOT NULL;
--> statement-breakpoint
ALTER TABLE purchasing.orders
  ADD COLUMN review_basis text,
  ADD COLUMN early_approval jsonb,
  ADD COLUMN uncertain_at timestamptz,
  ADD COLUMN uncertain_reason text;
