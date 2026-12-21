CREATE TABLE core.service_contracts (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), number serial UNIQUE,
 customer_id uuid NOT NULL REFERENCES core.customers(id), site_id uuid NOT NULL REFERENCES core.service_sites(id),
 job_id uuid REFERENCES core.projects(id), proposal_ref text, milestone_id text, source_ref text UNIQUE,
 family text NOT NULL CHECK (family IN ('support','monitoring')), tier text NOT NULL,
 cadence text NOT NULL CHECK (cadence IN ('monthly','quarterly','annual')), amount_cents integer NOT NULL CHECK (amount_cents>=0),
 version integer NOT NULL DEFAULT 1, terms jsonb NOT NULL,
 acceptance text NOT NULL DEFAULT 'pending', coverage text NOT NULL DEFAULT 'pending',
 provider text, system_ref text, fire boolean NOT NULL DEFAULT false, provider_active date,
 "authorization" text NOT NULL DEFAULT 'missing', collection text NOT NULL DEFAULT 'hold',
 cancellation text NOT NULL DEFAULT 'none', cancel_on date, migration text NOT NULL DEFAULT 'native',
 billing_owner text NOT NULL DEFAULT 'manual', tax_status text NOT NULL DEFAULT 'review', cleared boolean NOT NULL DEFAULT false,
 starts date, ends date, day_one date, paid_through date, free_until date, next_bill date, credit_cents integer NOT NULL DEFAULT 0 CHECK (credit_cents>=0),
 stripe_customer text, stripe_method text, stripe_subscription text UNIQUE, method_summary text,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
ALTER TABLE core.service_contracts ADD COLUMN manual_clearance jsonb, ADD COLUMN handoff jsonb NOT NULL DEFAULT '{}',
 ADD COLUMN amendment jsonb, ADD COLUMN clearance_evidence jsonb, ADD COLUMN disposition text,
 ADD CONSTRAINT service_term CHECK (ends IS NULL OR starts IS NULL OR ends >= starts);
CREATE UNIQUE INDEX service_site_client ON core.service_sites(id,customer_id);
ALTER TABLE core.service_contracts ADD FOREIGN KEY(site_id,customer_id) REFERENCES core.service_sites(id,customer_id);
DROP INDEX core.service_plans_one_active_idx;
CREATE UNIQUE INDEX service_plans_per_site ON core.service_plans(site_id) WHERE site_id IS NOT NULL AND status='active';
CREATE UNIQUE INDEX service_plans_unassigned ON core.service_plans(customer_id) WHERE site_id IS NULL AND status='active';
--> statement-breakpoint
CREATE EXTENSION IF NOT EXISTS btree_gist;
--> statement-breakpoint
-- Reserve the complete renewable window until an explicit cutoff is recorded.
ALTER TABLE core.service_contracts ADD CONSTRAINT service_no_overlap EXCLUDE USING gist
 (site_id WITH =,family WITH =,daterange(starts,coalesce(cancel_on,CASE WHEN terms->>'renewal'='fixed' THEN ends+1 END),'[)') WITH &&)
 WHERE (acceptance='accepted' AND cancellation NOT IN ('withdrawn','cancelled'));
CREATE TABLE core.service_versions (
 contract_id uuid NOT NULL REFERENCES core.service_contracts(id), version integer NOT NULL,
 snapshot jsonb NOT NULL, recorded_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(contract_id,version));
CREATE TABLE core.service_actions (
 id bigserial PRIMARY KEY, contract_id uuid NOT NULL REFERENCES core.service_contracts(id),
 action text NOT NULL, effective date NOT NULL, reason text NOT NULL, actor text NOT NULL, details jsonb NOT NULL DEFAULT '{}',
 created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE core.service_interactions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), ticket_id uuid NOT NULL REFERENCES core.service_tickets(id),
 source_ref text UNIQUE, channel text NOT NULL, body text NOT NULL, visible boolean NOT NULL DEFAULT false,
 actor text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX service_thread_idx ON core.service_interactions(ticket_id,created_at);
CREATE TABLE core.service_commitments (
 ticket_id uuid PRIMARY KEY REFERENCES core.service_tickets(id), contract_id uuid REFERENCES core.service_contracts(id),
 system_ref text, basis text NOT NULL DEFAULT 'review', next_action text, respond_by timestamptz, responded_at timestamptz,
 update_by timestamptz, waiting text, escalation text, confirmed_at timestamptz, safety boolean DEFAULT false,
 parts text, photo_ref text, cost_cents integer, updated_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE core.service_reviews (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), contract_id uuid NOT NULL REFERENCES core.service_contracts(id),
 due date NOT NULL, completed_at timestamptz, UNIQUE(contract_id,due));
CREATE TABLE core.service_readiness (item text PRIMARY KEY, evidence text NOT NULL, actor text NOT NULL, updated_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE core.service_drafts (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), contract_id uuid NOT NULL REFERENCES core.service_contracts(id),
 kind text NOT NULL, content text NOT NULL, actor text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(contract_id,kind,content));
--> statement-breakpoint
CREATE FUNCTION core.capture_service_version() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='UPDATE' THEN
  IF (OLD.customer_id,OLD.site_id,OLD.family) IS DISTINCT FROM (NEW.customer_id,NEW.site_id,NEW.family) THEN
    RAISE EXCEPTION 'Use a replacement for a different property or family';
  END IF;
  IF OLD.version=NEW.version THEN
    IF (OLD.terms,OLD.amount_cents,OLD.tier,OLD.cadence) IS DISTINCT FROM (NEW.terms,NEW.amount_cents,NEW.tier,NEW.cadence) THEN
      RAISE EXCEPTION 'Agreement changes require a new version';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.version<>OLD.version+1 OR NEW.authorization='valid' THEN RAISE EXCEPTION 'Fresh agreement and mandate required'; END IF;
 END IF;
 INSERT INTO core.service_versions(contract_id,version,snapshot) VALUES(NEW.id,NEW.version,
   to_jsonb(NEW)-ARRAY['stripe_customer','stripe_method','stripe_subscription','method_summary','handoff','manual_clearance','clearance_evidence']);
 RETURN NEW;
END $$;
CREATE TRIGGER service_version AFTER INSERT OR UPDATE ON core.service_contracts FOR EACH ROW EXECUTE FUNCTION core.capture_service_version();
CREATE FUNCTION core.immutable_service_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'Service history is append only'; END $$;
CREATE TRIGGER service_version_read_only BEFORE UPDATE OR DELETE ON core.service_versions FOR EACH ROW EXECUTE FUNCTION core.immutable_service_history();
CREATE TRIGGER service_action_read_only BEFORE UPDATE OR DELETE ON core.service_actions FOR EACH ROW EXECUTE FUNCTION core.immutable_service_history();
