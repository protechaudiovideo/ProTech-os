CREATE TABLE "core"."drive_folders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text DEFAULT 'folder' NOT NULL,
	"parent_id" uuid,
	"customer_id" uuid,
	"job_id" uuid,
	"name" text NOT NULL,
	"admins_only" boolean DEFAULT false NOT NULL,
	"created_by_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	"deleted_by_id" uuid
);
--> statement-breakpoint
CREATE TABLE "core"."drive_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"folder_id" uuid,
	"name" text NOT NULL,
	"content_type" text NOT NULL,
	"size" bigint NOT NULL,
	"sha256" text,
	"storage_key" text NOT NULL,
	"status" text DEFAULT 'ready' NOT NULL,
	"uploaded_by_id" uuid,
	"uploaded_by_name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	"deleted_by_id" uuid,
	CONSTRAINT "drive_items_storage_key_unique" UNIQUE("storage_key")
);
--> statement-breakpoint
ALTER TABLE "core"."drive_folders" ADD CONSTRAINT "drive_folders_parent_id_drive_folders_id_fk" FOREIGN KEY ("parent_id") REFERENCES "core"."drive_folders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."drive_folders" ADD CONSTRAINT "drive_folders_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "core"."customers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."drive_folders" ADD CONSTRAINT "drive_folders_job_id_projects_id_fk" FOREIGN KEY ("job_id") REFERENCES "core"."projects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."drive_items" ADD CONSTRAINT "drive_items_folder_id_drive_folders_id_fk" FOREIGN KEY ("folder_id") REFERENCES "core"."drive_folders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "drive_folders_parent_idx" ON "core"."drive_folders" USING btree ("parent_id");--> statement-breakpoint
CREATE UNIQUE INDEX "drive_folders_customer_idx" ON "core"."drive_folders" USING btree ("customer_id") WHERE kind = 'customer';--> statement-breakpoint
CREATE UNIQUE INDEX "drive_folders_job_idx" ON "core"."drive_folders" USING btree ("job_id") WHERE kind = 'job';--> statement-breakpoint
CREATE INDEX "drive_folders_deleted_idx" ON "core"."drive_folders" USING btree ("deleted_at");--> statement-breakpoint
CREATE INDEX "drive_items_folder_idx" ON "core"."drive_items" USING btree ("folder_id");--> statement-breakpoint
CREATE INDEX "drive_items_name_idx" ON "core"."drive_items" USING btree (lower("name"));--> statement-breakpoint
CREATE INDEX "drive_items_deleted_idx" ON "core"."drive_items" USING btree ("deleted_at");--> statement-breakpoint
-- The new Files module (docs/features/files.md): built-in roles that already exist get its default level
-- (shared/modules.ts): Project Manager and Virtual Assistant edit, Technician view (view + add files to customer and
-- job folders). Other non-admin roles get none. Admins get manage through is_admin. Roles that already have a row keep it.
INSERT INTO "core"."role_permissions" ("role_id", "module", "level")
SELECT r."id", 'drive', (CASE WHEN r."is_built_in" AND r."key" IN ('project_manager', 'virtual_assistant') THEN 'edit' WHEN r."is_built_in" AND r."key" = 'technician' THEN 'view' ELSE 'none' END)::"core"."access_level"
FROM "core"."roles" r
WHERE r."is_admin" = false
  AND NOT EXISTS (SELECT 1 FROM "core"."role_permissions" rp WHERE rp."role_id" = r."id" AND rp."module" = 'drive');
