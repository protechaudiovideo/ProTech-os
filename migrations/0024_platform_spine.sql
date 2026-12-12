CREATE TABLE "core"."business_rules" (
	"key" text PRIMARY KEY NOT NULL,
	"value" jsonb NOT NULL,
	"updated_by_id" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "projects"."dtools_diff_reports" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" varchar NOT NULL,
	"dtools_project_id" varchar(255),
	"trigger" varchar(30) NOT NULL,
	"summary" jsonb NOT NULL,
	"lines" jsonb NOT NULL,
	"signature" varchar(64) NOT NULL,
	"needs_review" integer DEFAULT 0 NOT NULL,
	"reconciled_at" timestamp with time zone,
	"reconciled_by_id" varchar,
	"reconciled_by_name" varchar(255),
	"created_by_id" varchar,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "core"."products" ADD COLUMN "rack_units" double precision;--> statement-breakpoint
ALTER TABLE "core"."products" ADD COLUMN "depth_in" double precision;--> statement-breakpoint
ALTER TABLE "core"."products" ADD COLUMN "rack_width" text;--> statement-breakpoint
ALTER TABLE "core"."products" ADD COLUMN "watts" double precision;--> statement-breakpoint
ALTER TABLE "core"."products" ADD COLUMN "weight_lb" double precision;--> statement-breakpoint
ALTER TABLE "core"."products" ADD COLUMN "poe_budget_w" double precision;--> statement-breakpoint
ALTER TABLE "core"."products" ADD COLUMN "poe_draw_w" double precision;--> statement-breakpoint
ALTER TABLE "core"."products" ADD COLUMN "network_ports" integer;--> statement-breakpoint
ALTER TABLE "core"."products" ADD COLUMN "outlet_count" integer;--> statement-breakpoint
ALTER TABLE "core"."products" ADD COLUMN "btu_override" double precision;--> statement-breakpoint
ALTER TABLE "core"."products" ADD COLUMN "rack_mountable" boolean;--> statement-breakpoint
ALTER TABLE "core"."products" ADD COLUMN "rack_fields_source" text;--> statement-breakpoint
ALTER TABLE "core"."products" ADD COLUMN "rack_fields_updated_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "kgear"."projects" ADD COLUMN "core_project_id" uuid;--> statement-breakpoint
ALTER TABLE "origin"."saved_configs" ADD COLUMN "core_project_id" uuid;--> statement-breakpoint
ALTER TABLE "projects"."items" ADD COLUMN "qty_staged" integer;--> statement-breakpoint
ALTER TABLE "projects"."items" ADD COLUMN "qty_installed" integer;--> statement-breakpoint
ALTER TABLE "projects"."items" ADD COLUMN "dtools_item_id" varchar(100);--> statement-breakpoint
ALTER TABLE "projects"."projects" ADD COLUMN "core_project_id" uuid;--> statement-breakpoint
ALTER TABLE "timeclock"."projects" ADD COLUMN "core_project_id" uuid;--> statement-breakpoint
ALTER TABLE "projects"."dtools_diff_reports" ADD CONSTRAINT "dtools_diff_reports_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "projects"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "dtools_diff_reports_project_idx" ON "projects"."dtools_diff_reports" USING btree ("project_id","created_at");--> statement-breakpoint
ALTER TABLE "kgear"."projects" ADD CONSTRAINT "projects_core_project_id_projects_id_fk" FOREIGN KEY ("core_project_id") REFERENCES "core"."projects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "origin"."saved_configs" ADD CONSTRAINT "saved_configs_core_project_id_projects_id_fk" FOREIGN KEY ("core_project_id") REFERENCES "core"."projects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "projects"."projects" ADD CONSTRAINT "projects_core_project_id_projects_id_fk" FOREIGN KEY ("core_project_id") REFERENCES "core"."projects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "timeclock"."projects" ADD CONSTRAINT "projects_core_project_id_projects_id_fk" FOREIGN KEY ("core_project_id") REFERENCES "core"."projects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "kgear_projects_core_project_idx" ON "kgear"."projects" USING btree ("core_project_id");--> statement-breakpoint
CREATE INDEX "saved_configs_core_project_idx" ON "origin"."saved_configs" USING btree ("core_project_id");--> statement-breakpoint
CREATE INDEX "projects_core_project_idx" ON "projects"."projects" USING btree ("core_project_id");--> statement-breakpoint
CREATE INDEX "timeclock_projects_core_project_idx" ON "timeclock"."projects" USING btree ("core_project_id");--> statement-breakpoint
-- Proposals (Fieldline) tables are plain SQL (not in the Drizzle schema): link its projects to the job too (SPN-001).
ALTER TABLE proposals.projects ADD COLUMN core_project_id uuid REFERENCES core.projects(id) ON DELETE SET NULL;--> statement-breakpoint
CREATE INDEX projects_core_project_idx ON proposals.projects(core_project_id);
