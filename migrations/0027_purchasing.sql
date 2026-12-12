CREATE SCHEMA "purchasing";
--> statement-breakpoint
CREATE TABLE "purchasing"."job_flags" (
	"project_id" text PRIMARY KEY NOT NULL,
	"core_project_id" uuid,
	"deposit_cleared_at" timestamp with time zone,
	"deposit_cleared_by_name" text,
	"accepted_at" timestamp with time zone,
	"accepted_by_name" text,
	"last_install_date" date,
	"install_date_moved_at" timestamp with time zone,
	"previous_install_date" date,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "purchasing"."payment_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_date" date NOT NULL,
	"through_date" date NOT NULL,
	"lines" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"invoices_cents" integer DEFAULT 0 NOT NULL,
	"credits_cents" integer DEFAULT 0 NOT NULL,
	"total_cents" integer DEFAULT 0 NOT NULL,
	"over_stop" boolean DEFAULT false NOT NULL,
	"warnings" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"status" text DEFAULT 'proposed' NOT NULL,
	"decided_by_name" text,
	"decided_at" timestamp with time zone,
	"created_by_name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "purchasing"."order_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"order_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"actor_kind" text NOT NULL,
	"actor_name" text,
	"summary" text NOT NULL,
	"data" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "purchasing"."order_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"order_id" uuid NOT NULL,
	"request_id" uuid,
	"project_item_id" text,
	"item_name" text NOT NULL,
	"brand" text,
	"part_number" text,
	"quantity" integer NOT NULL,
	"unit_cost_cents" integer,
	"is_sundry" boolean DEFAULT false NOT NULL,
	"quoted" boolean DEFAULT false NOT NULL,
	"placed_quantity" integer,
	"placed_unit_cost_cents" integer,
	"received_quantity" integer DEFAULT 0 NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "purchasing"."orders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"number" integer GENERATED ALWAYS AS IDENTITY (sequence name "purchasing"."orders_number_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"project_id" text,
	"core_project_id" uuid,
	"job_name" text,
	"customer_name" text,
	"vendor" text NOT NULL,
	"vendor_fallbacks" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"vendor_note" text,
	"po_name" text NOT NULL,
	"ship_to_kind" text DEFAULT 'primary' NOT NULL,
	"ship_to_label" text NOT NULL,
	"ship_to_address" jsonb,
	"courier" boolean DEFAULT false NOT NULL,
	"courier_note" text,
	"payment_note" text,
	"expected_ship_method" text,
	"install_date" date,
	"order_by" date,
	"status" text DEFAULT 'prepared' NOT NULL,
	"approved_total_cents" integer,
	"approval_reasons" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"approval_notice" boolean DEFAULT false NOT NULL,
	"approved_at" timestamp with time zone,
	"approved_by_name" text,
	"approved_auto" boolean DEFAULT false NOT NULL,
	"declined_at" timestamp with time zone,
	"declined_by_name" text,
	"decision_note" text,
	"claimed_by" text,
	"claimed_by_name" text,
	"claimed_at" timestamp with time zone,
	"claim_expires_at" timestamp with time zone,
	"vendor_order_number" text,
	"placed_total_cents" integer,
	"ship_method" text,
	"placed_at" timestamp with time zone,
	"placed_by_name" text,
	"confirmation_text" text,
	"confirmation_url" text,
	"confirmation_file_id" uuid,
	"failure_reason" text,
	"mismatches" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"mismatch_status" text DEFAULT 'none' NOT NULL,
	"mismatch_resolved_by_name" text,
	"date_moved_at" timestamp with time zone,
	"date_moved_note" text,
	"created_by_id" uuid,
	"created_by_name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "purchasing"."requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" text,
	"project_item_id" text,
	"core_project_id" uuid,
	"source" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"item_name" text NOT NULL,
	"brand" text,
	"part_number" text,
	"quantity" integer NOT NULL,
	"unit_cost_cents" integer,
	"is_sundry" boolean DEFAULT false NOT NULL,
	"vendor" text,
	"note" text,
	"needed_by" date,
	"requested_by_id" uuid,
	"requested_by_name" text,
	"requested_by_role" text,
	"order_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "purchasing"."returns" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"order_id" uuid,
	"project_id" text,
	"job_name" text,
	"item_name" text NOT NULL,
	"quantity" integer DEFAULT 1 NOT NULL,
	"vendor" text,
	"reason" text,
	"window_ends_on" date,
	"method" text DEFAULT 'ship_back' NOT NULL,
	"rma_number" text,
	"label_file_id" uuid,
	"label_note" text,
	"status" text DEFAULT 'open' NOT NULL,
	"refund_expected_cents" integer,
	"refund_received_cents" integer,
	"refund_checked_at" timestamp with time zone,
	"refund_checked_by_name" text,
	"notes" text,
	"created_by_name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "purchasing"."shipments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"order_id" uuid,
	"tracking_number" text NOT NULL,
	"carrier" text DEFAULT 'other' NOT NULL,
	"status" text DEFAULT 'pre_transit' NOT NULL,
	"estimated_delivery" timestamp with time zone,
	"last_event" text,
	"delivered_at" timestamp with time zone,
	"package_id" text,
	"provider_id" text,
	"source" text DEFAULT 'grokbot' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "purchasing"."settings" (
	"id" text PRIMARY KEY DEFAULT 'default' NOT NULL,
	"value" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"updated_by_name" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "purchasing"."vendor_emails" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"from_address" text,
	"subject" text,
	"vendor" text,
	"kind" text DEFAULT 'other' NOT NULL,
	"order_numbers" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"total_cents" integer,
	"tracking" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"po_name" text,
	"body_text" text,
	"content_hash" text NOT NULL,
	"matched_order_id" uuid,
	"status" text DEFAULT 'unmatched' NOT NULL,
	"notes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"reviewed_by_name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "purchasing"."job_flags" ADD CONSTRAINT "job_flags_core_project_id_projects_id_fk" FOREIGN KEY ("core_project_id") REFERENCES "core"."projects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchasing"."order_events" ADD CONSTRAINT "order_events_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "purchasing"."orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchasing"."order_lines" ADD CONSTRAINT "order_lines_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "purchasing"."orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchasing"."orders" ADD CONSTRAINT "orders_core_project_id_projects_id_fk" FOREIGN KEY ("core_project_id") REFERENCES "core"."projects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchasing"."requests" ADD CONSTRAINT "requests_core_project_id_projects_id_fk" FOREIGN KEY ("core_project_id") REFERENCES "core"."projects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchasing"."returns" ADD CONSTRAINT "returns_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "purchasing"."orders"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchasing"."shipments" ADD CONSTRAINT "shipments_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "purchasing"."orders"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchasing"."vendor_emails" ADD CONSTRAINT "vendor_emails_matched_order_id_orders_id_fk" FOREIGN KEY ("matched_order_id") REFERENCES "purchasing"."orders"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "purchase_order_events_order_idx" ON "purchasing"."order_events" USING btree ("order_id","created_at");--> statement-breakpoint
CREATE INDEX "purchase_order_lines_order_idx" ON "purchasing"."order_lines" USING btree ("order_id");--> statement-breakpoint
CREATE INDEX "purchase_orders_status_idx" ON "purchasing"."orders" USING btree ("status");--> statement-breakpoint
CREATE INDEX "purchase_orders_project_idx" ON "purchasing"."orders" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "purchase_orders_vendor_number_idx" ON "purchasing"."orders" USING btree ("vendor_order_number");--> statement-breakpoint
CREATE INDEX "purchase_requests_project_idx" ON "purchasing"."requests" USING btree ("project_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "purchase_requests_item_open_unique" ON "purchasing"."requests" USING btree ("project_item_id") WHERE "purchasing"."requests"."project_item_id" is not null and "purchasing"."requests"."status" in ('flagged', 'open');--> statement-breakpoint
CREATE INDEX "purchase_returns_status_idx" ON "purchasing"."returns" USING btree ("status");--> statement-breakpoint
CREATE UNIQUE INDEX "purchase_shipments_tracking_unique" ON "purchasing"."shipments" USING btree ("tracking_number");--> statement-breakpoint
CREATE INDEX "purchase_shipments_order_idx" ON "purchasing"."shipments" USING btree ("order_id");--> statement-breakpoint
CREATE UNIQUE INDEX "vendor_emails_hash_unique" ON "purchasing"."vendor_emails" USING btree ("content_hash");--> statement-breakpoint
CREATE INDEX "vendor_emails_status_idx" ON "purchasing"."vendor_emails" USING btree ("status");--> statement-breakpoint
-- Purchasing (plan 5.4, D-39, D-41) for roles that already exist: the built-in Project Manager gets edit (Mike: no
-- set purchase limit); every other non-admin role gets none (technicians have no purchasing). Admins get manage
-- through is_admin. A role that already has a Purchasing row is left alone.
INSERT INTO core.role_permissions (role_id, module, level)
SELECT r.id, 'purchasing', CASE WHEN r.key = 'project_manager' AND r.is_built_in THEN 'edit'::core.access_level ELSE 'none'::core.access_level END
FROM core.roles r
WHERE r.is_admin = false
  AND NOT EXISTS (SELECT 1 FROM core.role_permissions rp WHERE rp.role_id = r.id AND rp.module = 'purchasing');
