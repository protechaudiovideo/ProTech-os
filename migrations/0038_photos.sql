CREATE TABLE "core"."photos" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"job_id" uuid,
	"customer_id" uuid,
	"taken_at" timestamp with time zone NOT NULL,
	"taken_by_id" uuid,
	"taken_by_name" text,
	"caption" text,
	"tags" text[] DEFAULT '{}'::text[] NOT NULL,
	"lat" double precision,
	"lng" double precision,
	"source" text NOT NULL,
	"source_ref" text,
	"extra" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"original_file_id" uuid NOT NULL,
	"display_file_id" uuid,
	"thumb_file_id" uuid,
	"annotated_file_id" uuid,
	"width" integer,
	"height" integer,
	"markup" jsonb,
	"markup_updated_at" timestamp with time zone,
	"markup_by_id" uuid,
	"deleted_at" timestamp with time zone,
	"deleted_by_id" uuid,
	"updated_by_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "core"."photos" ADD CONSTRAINT "photos_job_id_projects_id_fk" FOREIGN KEY ("job_id") REFERENCES "core"."projects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."photos" ADD CONSTRAINT "photos_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "core"."customers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."photos" ADD CONSTRAINT "photos_original_file_id_files_id_fk" FOREIGN KEY ("original_file_id") REFERENCES "core"."files"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."photos" ADD CONSTRAINT "photos_display_file_id_files_id_fk" FOREIGN KEY ("display_file_id") REFERENCES "core"."files"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."photos" ADD CONSTRAINT "photos_thumb_file_id_files_id_fk" FOREIGN KEY ("thumb_file_id") REFERENCES "core"."files"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."photos" ADD CONSTRAINT "photos_annotated_file_id_files_id_fk" FOREIGN KEY ("annotated_file_id") REFERENCES "core"."files"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "photos_source_ref_idx" ON "core"."photos" USING btree ("source","source_ref");--> statement-breakpoint
CREATE INDEX "photos_job_idx" ON "core"."photos" USING btree ("job_id","taken_at");--> statement-breakpoint
CREATE INDEX "photos_customer_idx" ON "core"."photos" USING btree ("customer_id","taken_at");--> statement-breakpoint
CREATE INDEX "photos_taken_at_idx" ON "core"."photos" USING btree ("taken_at");--> statement-breakpoint
CREATE INDEX "photos_tags_idx" ON "core"."photos" USING gin ("tags");--> statement-breakpoint
-- The new Photos module: built-in roles that already exist get its default level (shared/modules.ts):
-- Project Manager manage, Technician edit, Virtual Assistant view. Roles that already have a Photos row keep it.
INSERT INTO "core"."role_permissions" ("role_id", "module", "level")
SELECT r."id", 'photos', (CASE r."key" WHEN 'project_manager' THEN 'manage' WHEN 'technician' THEN 'edit' ELSE 'view' END)::"core"."access_level"
FROM "core"."roles" r
WHERE r."key" IN ('project_manager', 'technician', 'virtual_assistant') AND r."is_built_in" AND r."is_admin" = false
  AND NOT EXISTS (SELECT 1 FROM "core"."role_permissions" rp WHERE rp."role_id" = r."id" AND rp."module" = 'photos');
