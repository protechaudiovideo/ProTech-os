-- Change only the exact former stock configuration. Existing proposals and bespoke rules are untouched.
UPDATE core.business_rules
SET value=jsonb_set(jsonb_set(value,'{servicePlans,0,recommendUpToCents}','999999'),'{servicePlans,1,recommendUpToCents}','4999999')
WHERE key='proposalPricing' AND value->'servicePlans'='[
 {"name":"Essentials+","monthlyCents":6900,"recommendUpToCents":1500000,"neverDefault":false},
 {"name":"Priority","monthlyCents":16900,"recommendUpToCents":5000000,"neverDefault":false},
 {"name":"Proactive","monthlyCents":24900,"recommendUpToCents":0,"neverDefault":false},
 {"name":"Signature","monthlyCents":48900,"recommendUpToCents":0,"neverDefault":true}
]'::jsonb;
--> statement-breakpoint
CREATE TABLE core.service_access (
 token_hash text PRIMARY KEY, contract_id uuid NOT NULL REFERENCES core.service_contracts(id),
 version integer NOT NULL, email text NOT NULL, actor_id uuid NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL, revoked_at timestamptz
);
--> statement-breakpoint
CREATE UNIQUE INDEX service_access_active ON core.service_access(contract_id) WHERE revoked_at IS NULL;
--> statement-breakpoint
CREATE TABLE core.service_authorizations (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), contract_id uuid NOT NULL REFERENCES core.service_contracts(id),
 version integer NOT NULL, payer text NOT NULL, payer_email text NOT NULL, terms text NOT NULL,
 snapshot jsonb NOT NULL, intent_id text NOT NULL, customer_ref text NOT NULL, method_ref text, mandate_ref text,
 method_type text, livemode boolean NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 verified_at timestamptz, revoked_at timestamptz, UNIQUE(intent_id, contract_id)
);
--> statement-breakpoint
CREATE UNIQUE INDEX one_verified_service_method ON core.service_authorizations(contract_id) WHERE revoked_at IS NULL AND verified_at IS NOT NULL;
--> statement-breakpoint
CREATE TABLE core.service_payers (
 customer_id uuid NOT NULL REFERENCES core.customers(id), email text NOT NULL, livemode boolean NOT NULL,
 customer_ref text NOT NULL UNIQUE, PRIMARY KEY(customer_id,email,livemode)
);
--> statement-breakpoint
CREATE TABLE core.service_choices (
 publication_id text PRIMARY KEY REFERENCES proposals.publications(id), job_id uuid NOT NULL REFERENCES core.projects(id),
 customer_id uuid NOT NULL REFERENCES core.customers(id), chosen_at timestamptz NOT NULL DEFAULT now(),
 result text NOT NULL DEFAULT 'awaiting signature'
);
--> statement-breakpoint
-- Verification can populate the provider reference once. Revocation is final.
-- A new signature or method always creates a new evidence row.
CREATE FUNCTION core.guard_service_authorization() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' OR OLD.revoked_at IS NOT NULL
     OR (to_jsonb(OLD)-ARRAY['verified_at','method_ref','method_type','mandate_ref','revoked_at'])
       IS DISTINCT FROM (to_jsonb(NEW)-ARRAY['verified_at','method_ref','method_type','mandate_ref','revoked_at'])
     OR (OLD.verified_at IS NOT NULL AND (to_jsonb(OLD)-'revoked_at') IS DISTINCT FROM (to_jsonb(NEW)-'revoked_at'))
  THEN RAISE EXCEPTION 'Service authorization evidence cannot be replaced'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_service_authorization BEFORE UPDATE OR DELETE ON core.service_authorizations
FOR EACH ROW EXECUTE FUNCTION core.guard_service_authorization();
