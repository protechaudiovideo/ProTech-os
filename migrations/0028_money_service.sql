CREATE TABLE "core"."invoice_milestones" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"job_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"label" text NOT NULL,
	"percent" numeric(6, 3) NOT NULL,
	"trigger" text NOT NULL,
	"scheduled_cents" bigint NOT NULL,
	"amount_cents" bigint NOT NULL,
	"due_date_manual" date,
	"triggered_at" date,
	"approval_status" text DEFAULT 'none' NOT NULL,
	"approval_requested_at" timestamp with time zone,
	"approval_requested_by_id" uuid,
	"approved_at" timestamp with time zone,
	"approved_by_id" uuid,
	"approval_note" text,
	"invoice_number" text,
	"invoice_url" text,
	"invoiced_at" timestamp with time zone,
	"invoiced_by_id" uuid,
	"paid_at" timestamp with time zone,
	"paid_cents" bigint,
	"paid_source" text,
	"payment_ref" text,
	"archived_at" timestamp with time zone,
	"created_by_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "core"."invoice_reminders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"milestone_id" uuid NOT NULL,
	"job_id" uuid NOT NULL,
	"level" integer NOT NULL,
	"status" text DEFAULT 'prepared' NOT NULL,
	"detail" text,
	"recipient" text,
	"subject" text,
	"body" text,
	"prepared_at" timestamp with time zone DEFAULT now() NOT NULL,
	"handled_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "core"."invoice_schedules" (
	"job_id" uuid PRIMARY KEY NOT NULL,
	"terms" text NOT NULL,
	"terms_name" text NOT NULL,
	"total_cents" bigint NOT NULL,
	"total_source" text NOT NULL,
	"accepted_on" date,
	"created_by_id" uuid,
	"updated_by_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "core"."job_budgets" (
	"job_id" uuid PRIMARY KEY NOT NULL,
	"budget_hours" numeric(10, 2),
	"note" text,
	"updated_by_id" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "core"."job_closeout" (
	"job_id" uuid PRIMARY KEY NOT NULL,
	"plan_decision" jsonb,
	"guide_made" jsonb,
	"register_synced" jsonb,
	"final_invoice" jsonb,
	"change_orders_ack" jsonb,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "core"."money_settings" (
	"key" text PRIMARY KEY NOT NULL,
	"value" jsonb NOT NULL,
	"updated_by_id" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "core"."qbo_connection" (
	"id" text PRIMARY KEY NOT NULL,
	"realm_id" text,
	"sealed_tokens" text,
	"pending_state" text,
	"connected_at" timestamp with time zone,
	"connected_by_id" uuid,
	"last_sync_at" timestamp with time zone,
	"last_sync_status" text,
	"last_sync_detail" text,
	"disconnected_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "core"."qbo_invoices" (
	"qbo_id" text PRIMARY KEY NOT NULL,
	"doc_number" text,
	"customer_name" text,
	"total_cents" bigint NOT NULL,
	"balance_cents" bigint NOT NULL,
	"txn_date" date,
	"due_date" date,
	"last_payment_date" date,
	"qbo_updated_at" timestamp with time zone,
	"synced_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "core"."service_plans" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"customer_id" uuid NOT NULL,
	"site_id" uuid,
	"job_id" uuid,
	"tier" text NOT NULL,
	"billing_period" text DEFAULT 'annual' NOT NULL,
	"price_cents" bigint NOT NULL,
	"start_date" date NOT NULL,
	"renewal_date" date NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"billing_setup" text DEFAULT 'not_set_up' NOT NULL,
	"renewal_approval" text DEFAULT 'none' NOT NULL,
	"renewal_reminder_for" date,
	"note" text,
	"enrolled_by_id" uuid,
	"cancelled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "core"."service_sites" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"customer_id" uuid NOT NULL,
	"property_id" uuid,
	"name" text NOT NULL,
	"address" text,
	"ovrc_url" text,
	"unifi_host_id" text,
	"notes" text,
	"created_by_id" uuid,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "core"."service_tickets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"number" serial NOT NULL,
	"customer_id" uuid,
	"site_id" uuid,
	"job_id" uuid,
	"title" text NOT NULL,
	"description" text,
	"channel" text DEFAULT 'phone' NOT NULL,
	"priority" text DEFAULT 'normal' NOT NULL,
	"status" text DEFAULT 'new' NOT NULL,
	"coverage" text DEFAULT 'billable' NOT NULL,
	"contact_name" text,
	"contact_phone" text,
	"contact_email" text,
	"assigned_user_id" uuid,
	"scheduled_for" date,
	"timeclock_project_id" text,
	"rma_url" text,
	"rma_note" text,
	"source_ref" text,
	"created_via" text DEFAULT 'person' NOT NULL,
	"created_by_id" uuid,
	"created_by_name" text,
	"resolution" text,
	"resolved_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	"billing_status" text DEFAULT 'none' NOT NULL,
	"billing_minutes" integer,
	"billing_rate_cents" integer,
	"billing_amount_cents" bigint,
	"billing_prepared_at" timestamp with time zone,
	"billing_approved_at" timestamp with time zone,
	"billing_approved_by_id" uuid,
	"invoice_number" text,
	"invoice_url" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "core"."service_work_logs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"ticket_id" uuid NOT NULL,
	"user_id" uuid,
	"user_name" text NOT NULL,
	"kind" text DEFAULT 'remote_fix' NOT NULL,
	"minutes" integer NOT NULL,
	"free" boolean DEFAULT false NOT NULL,
	"note" text,
	"worked_on" date NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "core"."site_equipment" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"site_id" uuid NOT NULL,
	"job_id" uuid,
	"source_item_id" text,
	"name" text NOT NULL,
	"brand" text,
	"model" text,
	"location" text,
	"quantity" integer DEFAULT 1 NOT NULL,
	"serial" text,
	"mac" text,
	"ip" text,
	"installed_on" date,
	"warranty_until" date,
	"notes" text,
	"removed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "core"."invoice_milestones" ADD CONSTRAINT "invoice_milestones_job_id_projects_id_fk" FOREIGN KEY ("job_id") REFERENCES "core"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."invoice_reminders" ADD CONSTRAINT "invoice_reminders_milestone_id_invoice_milestones_id_fk" FOREIGN KEY ("milestone_id") REFERENCES "core"."invoice_milestones"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."invoice_reminders" ADD CONSTRAINT "invoice_reminders_job_id_projects_id_fk" FOREIGN KEY ("job_id") REFERENCES "core"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."invoice_schedules" ADD CONSTRAINT "invoice_schedules_job_id_projects_id_fk" FOREIGN KEY ("job_id") REFERENCES "core"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."job_budgets" ADD CONSTRAINT "job_budgets_job_id_projects_id_fk" FOREIGN KEY ("job_id") REFERENCES "core"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."job_closeout" ADD CONSTRAINT "job_closeout_job_id_projects_id_fk" FOREIGN KEY ("job_id") REFERENCES "core"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."service_plans" ADD CONSTRAINT "service_plans_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "core"."customers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."service_plans" ADD CONSTRAINT "service_plans_site_id_service_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "core"."service_sites"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."service_plans" ADD CONSTRAINT "service_plans_job_id_projects_id_fk" FOREIGN KEY ("job_id") REFERENCES "core"."projects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."service_sites" ADD CONSTRAINT "service_sites_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "core"."customers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."service_sites" ADD CONSTRAINT "service_sites_property_id_properties_id_fk" FOREIGN KEY ("property_id") REFERENCES "core"."properties"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."service_tickets" ADD CONSTRAINT "service_tickets_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "core"."customers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."service_tickets" ADD CONSTRAINT "service_tickets_site_id_service_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "core"."service_sites"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."service_tickets" ADD CONSTRAINT "service_tickets_job_id_projects_id_fk" FOREIGN KEY ("job_id") REFERENCES "core"."projects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."service_work_logs" ADD CONSTRAINT "service_work_logs_ticket_id_service_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "core"."service_tickets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."site_equipment" ADD CONSTRAINT "site_equipment_site_id_service_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "core"."service_sites"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."site_equipment" ADD CONSTRAINT "site_equipment_job_id_projects_id_fk" FOREIGN KEY ("job_id") REFERENCES "core"."projects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "invoice_milestones_job_idx" ON "core"."invoice_milestones" USING btree ("job_id");--> statement-breakpoint
CREATE UNIQUE INDEX "invoice_milestones_job_seq_idx" ON "core"."invoice_milestones" USING btree ("job_id","seq") WHERE archived_at is null;--> statement-breakpoint
CREATE UNIQUE INDEX "invoice_milestones_number_idx" ON "core"."invoice_milestones" USING btree ("invoice_number") WHERE invoice_number is not null and archived_at is null;--> statement-breakpoint
CREATE UNIQUE INDEX "invoice_reminders_one_idx" ON "core"."invoice_reminders" USING btree ("milestone_id","level");--> statement-breakpoint
CREATE INDEX "invoice_reminders_status_idx" ON "core"."invoice_reminders" USING btree ("status");--> statement-breakpoint
CREATE INDEX "qbo_invoices_doc_idx" ON "core"."qbo_invoices" USING btree ("doc_number");--> statement-breakpoint
CREATE INDEX "service_plans_customer_idx" ON "core"."service_plans" USING btree ("customer_id");--> statement-breakpoint
CREATE UNIQUE INDEX "service_plans_one_active_idx" ON "core"."service_plans" USING btree ("customer_id") WHERE status = 'active';--> statement-breakpoint
CREATE INDEX "service_sites_customer_idx" ON "core"."service_sites" USING btree ("customer_id");--> statement-breakpoint
CREATE INDEX "service_tickets_status_idx" ON "core"."service_tickets" USING btree ("status");--> statement-breakpoint
CREATE INDEX "service_tickets_customer_idx" ON "core"."service_tickets" USING btree ("customer_id");--> statement-breakpoint
CREATE UNIQUE INDEX "service_tickets_source_idx" ON "core"."service_tickets" USING btree ("source_ref") WHERE source_ref is not null;--> statement-breakpoint
CREATE INDEX "service_work_logs_ticket_idx" ON "core"."service_work_logs" USING btree ("ticket_id");--> statement-breakpoint
CREATE INDEX "site_equipment_site_idx" ON "core"."site_equipment" USING btree ("site_id");--> statement-breakpoint
CREATE UNIQUE INDEX "site_equipment_source_idx" ON "core"."site_equipment" USING btree ("site_id","source_item_id");--> statement-breakpoint
-- The new Service module (plan 5.8): built-in roles that already exist get its default level (shared/modules.ts):
-- Project Manager manage, Technician and Virtual Assistant edit. Roles that already have a Service row keep it.
INSERT INTO "core"."role_permissions" ("role_id", "module", "level")
SELECT r."id", 'service', (CASE r."key" WHEN 'project_manager' THEN 'manage' ELSE 'edit' END)::"core"."access_level"
FROM "core"."roles" r
WHERE r."key" IN ('project_manager', 'technician', 'virtual_assistant') AND r."is_built_in" AND r."is_admin" = false
  AND NOT EXISTS (SELECT 1 FROM "core"."role_permissions" rp WHERE rp."role_id" = r."id" AND rp."module" = 'service');
