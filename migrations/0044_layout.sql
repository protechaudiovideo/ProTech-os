CREATE SCHEMA "layout";
--> statement-breakpoint
CREATE TABLE "layout"."plan_files" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"plan_id" uuid NOT NULL,
	"name" text NOT NULL,
	"content_type" text DEFAULT 'application/pdf' NOT NULL,
	"size" bigint NOT NULL,
	"page_count" integer DEFAULT 1 NOT NULL,
	"storage_key" text NOT NULL,
	"status" text DEFAULT 'uploading' NOT NULL,
	"uploaded_by_id" uuid,
	"uploaded_by_name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "layout"."plans" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"core_project_id" uuid NOT NULL,
	"name" text NOT NULL,
	"doc" jsonb NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"floor_count" integer DEFAULT 0 NOT NULL,
	"device_count" integer DEFAULT 0 NOT NULL,
	"created_by_id" uuid,
	"created_by_name" text,
	"updated_by_id" uuid,
	"updated_by_name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "layout"."plan_files" ADD CONSTRAINT "plan_files_plan_id_plans_id_fk" FOREIGN KEY ("plan_id") REFERENCES "layout"."plans"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "layout"."plan_files" ADD CONSTRAINT "plan_files_uploaded_by_id_users_id_fk" FOREIGN KEY ("uploaded_by_id") REFERENCES "core"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "layout"."plans" ADD CONSTRAINT "plans_core_project_id_projects_id_fk" FOREIGN KEY ("core_project_id") REFERENCES "core"."projects"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "layout"."plans" ADD CONSTRAINT "plans_created_by_id_users_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "core"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "layout"."plans" ADD CONSTRAINT "plans_updated_by_id_users_id_fk" FOREIGN KEY ("updated_by_id") REFERENCES "core"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "layout_plan_files_plan_idx" ON "layout"."plan_files" USING btree ("plan_id");--> statement-breakpoint
CREATE INDEX "layout_plans_job_idx" ON "layout"."plans" USING btree ("core_project_id");--> statement-breakpoint
CREATE INDEX "layout_plans_updated_idx" ON "layout"."plans" USING btree ("updated_at");--> statement-breakpoint
-- Layout access for the roles that exist (D-49): Project Manager edit, Technician view, Virtual Assistant and any
-- role admins made themselves none (Admin has every module at manage). Admins can change these on the Roles page.
INSERT INTO "core"."role_permissions" ("role_id", "module", "level")
SELECT r."id", 'layout', (CASE WHEN r."is_built_in" AND r."key" = 'project_manager' THEN 'edit' WHEN r."is_built_in" AND r."key" = 'technician' THEN 'view' ELSE 'none' END)::"core"."access_level"
FROM "core"."roles" r
WHERE r."is_admin" = false
  AND NOT EXISTS (SELECT 1 FROM "core"."role_permissions" rp WHERE rp."role_id" = r."id" AND rp."module" = 'layout');
