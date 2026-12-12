CREATE TABLE "core"."change_order_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"change_order_id" uuid NOT NULL,
	"job_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"description" text NOT NULL,
	"quantity" numeric(12, 2) DEFAULT 1 NOT NULL,
	"unit_price_cents" integer,
	"technicians" integer,
	"hours" numeric(8, 2),
	"credit_cents" integer,
	"promise_note" text,
	"promised_by" text,
	"promised_on" date,
	"note" text,
	"photo_file_id" uuid,
	"source" text NOT NULL,
	"source_ref" text,
	"dedupe_key" text,
	"created_by_id" uuid,
	"created_by_name" text,
	"removed_at" timestamp with time zone,
	"removed_by_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "core"."change_orders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"job_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"title" text,
	"ready_at" timestamp with time zone,
	"ready_by_id" uuid,
	"decided_at" timestamp with time zone,
	"decided_by_id" uuid,
	"decision_note" text,
	"sent_at" timestamp with time zone,
	"sent_by_id" uuid,
	"labor_rate_cents" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "core"."client_comms" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"job_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"channel" text NOT NULL,
	"due_at" timestamp with time zone NOT NULL,
	"status" text DEFAULT 'prepared' NOT NULL,
	"recipient" text,
	"subject" text,
	"body" text NOT NULL,
	"detail" text,
	"sms_message_id" text,
	"dedupe_key" text NOT NULL,
	"acted_by_id" uuid,
	"acted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "client_comms_dedupe_key_unique" UNIQUE("dedupe_key")
);
--> statement-breakpoint
CREATE TABLE "core"."daily_reports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"job_id" uuid NOT NULL,
	"report_date" date NOT NULL,
	"author_id" uuid NOT NULL,
	"author_name" text NOT NULL,
	"sections" jsonb NOT NULL,
	"to_order" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"scope_changes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"submitted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "core"."job_lifecycle" (
	"job_id" uuid PRIMARY KEY NOT NULL,
	"install_start" date,
	"install_end" date,
	"crew_user_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"stage_confirmations" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"kickoff" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"sundries" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"updated_by_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "core"."job_logins" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"job_id" uuid NOT NULL,
	"label" text NOT NULL,
	"kind" text DEFAULT 'other' NOT NULL,
	"url" text,
	"sealed" text NOT NULL,
	"created_by_id" uuid,
	"updated_by_id" uuid,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "core"."lifecycle_purchase_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"job_id" uuid,
	"description" text NOT NULL,
	"quantity" numeric(12, 2) DEFAULT 1 NOT NULL,
	"note" text,
	"status" text NOT NULL,
	"source" text NOT NULL,
	"source_ref" text,
	"dedupe_key" text,
	"requested_by_id" uuid,
	"requested_by_name" text,
	"handed_off_at" timestamp with time zone,
	"external_ref" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "lifecycle_purchase_requests_dedupe_key_unique" UNIQUE("dedupe_key")
);
--> statement-breakpoint
CREATE TABLE "core"."lifecycle_settings" (
	"key" text PRIMARY KEY NOT NULL,
	"value" jsonb NOT NULL,
	"updated_by_id" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "intake"."intakes" ADD COLUMN "core_project_id" uuid;--> statement-breakpoint
ALTER TABLE "core"."change_order_items" ADD CONSTRAINT "change_order_items_change_order_id_change_orders_id_fk" FOREIGN KEY ("change_order_id") REFERENCES "core"."change_orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."change_order_items" ADD CONSTRAINT "change_order_items_job_id_projects_id_fk" FOREIGN KEY ("job_id") REFERENCES "core"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."change_order_items" ADD CONSTRAINT "change_order_items_photo_file_id_files_id_fk" FOREIGN KEY ("photo_file_id") REFERENCES "core"."files"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."change_orders" ADD CONSTRAINT "change_orders_job_id_projects_id_fk" FOREIGN KEY ("job_id") REFERENCES "core"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."client_comms" ADD CONSTRAINT "client_comms_job_id_projects_id_fk" FOREIGN KEY ("job_id") REFERENCES "core"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."daily_reports" ADD CONSTRAINT "daily_reports_job_id_projects_id_fk" FOREIGN KEY ("job_id") REFERENCES "core"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."daily_reports" ADD CONSTRAINT "daily_reports_author_id_users_id_fk" FOREIGN KEY ("author_id") REFERENCES "core"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."job_lifecycle" ADD CONSTRAINT "job_lifecycle_job_id_projects_id_fk" FOREIGN KEY ("job_id") REFERENCES "core"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."job_logins" ADD CONSTRAINT "job_logins_job_id_projects_id_fk" FOREIGN KEY ("job_id") REFERENCES "core"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."lifecycle_purchase_requests" ADD CONSTRAINT "lifecycle_purchase_requests_job_id_projects_id_fk" FOREIGN KEY ("job_id") REFERENCES "core"."projects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "change_order_items_co_idx" ON "core"."change_order_items" USING btree ("change_order_id");--> statement-breakpoint
CREATE UNIQUE INDEX "change_order_items_dedupe_idx" ON "core"."change_order_items" USING btree ("job_id","dedupe_key");--> statement-breakpoint
CREATE UNIQUE INDEX "change_orders_job_seq_idx" ON "core"."change_orders" USING btree ("job_id","seq");--> statement-breakpoint
CREATE UNIQUE INDEX "change_orders_one_draft_idx" ON "core"."change_orders" USING btree ("job_id") WHERE status = 'draft';--> statement-breakpoint
CREATE INDEX "client_comms_due_idx" ON "core"."client_comms" USING btree ("status","due_at");--> statement-breakpoint
CREATE INDEX "client_comms_job_idx" ON "core"."client_comms" USING btree ("job_id");--> statement-breakpoint
CREATE UNIQUE INDEX "daily_reports_one_idx" ON "core"."daily_reports" USING btree ("job_id","report_date","author_id");--> statement-breakpoint
CREATE INDEX "daily_reports_date_idx" ON "core"."daily_reports" USING btree ("report_date");--> statement-breakpoint
CREATE INDEX "job_logins_job_idx" ON "core"."job_logins" USING btree ("job_id");--> statement-breakpoint
CREATE INDEX "lifecycle_purchase_requests_job_idx" ON "core"."lifecycle_purchase_requests" USING btree ("job_id");--> statement-breakpoint
ALTER TABLE "intake"."intakes" ADD CONSTRAINT "intakes_core_project_id_projects_id_fk" FOREIGN KEY ("core_project_id") REFERENCES "core"."projects"("id") ON DELETE set null ON UPDATE no action;