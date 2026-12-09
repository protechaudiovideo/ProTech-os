CREATE SCHEMA "rackbuilder";
--> statement-breakpoint
CREATE TABLE "rackbuilder"."ai_usage" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "rackbuilder"."artwork_jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"device_id" uuid NOT NULL,
	"asset_id" uuid NOT NULL,
	"request_key" uuid NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"accepted" boolean DEFAULT false NOT NULL,
	"error" text,
	"output_asset_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "rackbuilder"."assets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"name" text NOT NULL,
	"size" integer NOT NULL,
	"content_type" text NOT NULL,
	"object_path" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"source_url" text,
	"shared" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "rackbuilder"."change_notifications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"rack_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"approved_version" integer NOT NULL,
	"actor_id" uuid NOT NULL,
	"actor_email" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"read_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "rackbuilder"."device_evidence" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"device_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"source_url" text NOT NULL,
	"checked_at" timestamp with time zone NOT NULL,
	"notes" text DEFAULT '' NOT NULL,
	"verified" boolean NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "rackbuilder"."device_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"name" text NOT NULL,
	"ru" double precision NOT NULL,
	"notes" text,
	"status" text DEFAULT 'open' NOT NULL,
	"device_id" uuid,
	"resolution_notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "rackbuilder"."devices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"manufacturer" text NOT NULL,
	"model" text NOT NULL,
	"category" text NOT NULL,
	"ru" double precision,
	"width" text,
	"depth_in" double precision,
	"weight_lb" double precision,
	"watts" double precision,
	"btu_override" double precision,
	"poe_draw_w" double precision,
	"poe_budget_w" double precision,
	"network_ports" integer,
	"power_capacity_w" double precision,
	"outlet_count" integer,
	"rack_mountable" boolean,
	"required_rack_kit" text,
	"msrp" double precision,
	"dealer_cost" double precision,
	"product_url" text,
	"artwork_url" text,
	"artwork_provenance" text,
	"notes" text,
	"verified" boolean DEFAULT false NOT NULL,
	"aliases" text[] DEFAULT '{}' NOT NULL,
	"archived" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "rackbuilder"."dtools_cloud_imports" (
	"import_id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"cloud_project_id" uuid NOT NULL,
	"fingerprint" text NOT NULL,
	"modified_date" text
);
--> statement-breakpoint
CREATE TABLE "rackbuilder"."favorites" (
	"user_id" uuid NOT NULL,
	"device_id" uuid NOT NULL
);
--> statement-breakpoint
CREATE TABLE "rackbuilder"."project_racks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"current_version" integer DEFAULT 1 NOT NULL,
	"approved_version" integer
);
--> statement-breakpoint
CREATE TABLE "rackbuilder"."projects" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"name" text NOT NULL,
	"client_name" text NOT NULL,
	"job_address" text NOT NULL,
	"dtools_project_number" text,
	"notes" text DEFAULT '' NOT NULL,
	"status" text DEFAULT 'preliminary' NOT NULL,
	"archived" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "rackbuilder"."proposal_import_comparisons" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"source_import_id" uuid NOT NULL,
	"candidate_import_id" uuid NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"decisions" jsonb,
	"confirmed_rows" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "rackbuilder"."proposal_imports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"asset_id" uuid,
	"rows" jsonb NOT NULL,
	"headers" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"warnings" jsonb NOT NULL,
	"plan_revision" integer DEFAULT 0 NOT NULL,
	"doc" jsonb,
	"unplaced" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"snapshots" jsonb,
	"rack_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "rackbuilder"."proposal_mapping_presets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"name" text NOT NULL,
	"mapping" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "rackbuilder"."rack_layout_plans" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"project_id" uuid,
	"rack_id" uuid,
	"base_version" integer,
	"source_version_id" uuid,
	"source_snapshots" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"doc" jsonb NOT NULL,
	"unplaced" jsonb NOT NULL,
	"source" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"accepted_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "rackbuilder"."rack_standards" (
	"id" uuid PRIMARY KEY NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"ventilation_gap_u" integer DEFAULT 1 NOT NULL,
	"reserved_u" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"group_order" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"heavy_low" boolean DEFAULT true NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "rackbuilder"."rack_templates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"archived" boolean DEFAULT false NOT NULL,
	"doc" jsonb NOT NULL,
	"device_snapshots" jsonb,
	"created_by_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "rackbuilder"."rack_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"rack_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"doc" jsonb NOT NULL,
	"device_snapshots" jsonb NOT NULL,
	"totals" jsonb NOT NULL,
	"findings" jsonb NOT NULL,
	"unverified_draft" boolean NOT NULL,
	"source" text DEFAULT 'person' NOT NULL,
	"actor_id" uuid NOT NULL,
	"actor_email" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"approved_at" timestamp with time zone,
	"approved_by_id" uuid
);
--> statement-breakpoint
ALTER TABLE "rackbuilder"."ai_usage" ADD CONSTRAINT "ai_usage_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "core"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rackbuilder"."artwork_jobs" ADD CONSTRAINT "artwork_jobs_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "core"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rackbuilder"."artwork_jobs" ADD CONSTRAINT "artwork_jobs_device_id_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "rackbuilder"."devices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rackbuilder"."artwork_jobs" ADD CONSTRAINT "artwork_jobs_asset_id_assets_id_fk" FOREIGN KEY ("asset_id") REFERENCES "rackbuilder"."assets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rackbuilder"."artwork_jobs" ADD CONSTRAINT "artwork_jobs_output_asset_id_assets_id_fk" FOREIGN KEY ("output_asset_id") REFERENCES "rackbuilder"."assets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rackbuilder"."assets" ADD CONSTRAINT "assets_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "core"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rackbuilder"."change_notifications" ADD CONSTRAINT "change_notifications_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "rackbuilder"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rackbuilder"."change_notifications" ADD CONSTRAINT "change_notifications_rack_id_project_racks_id_fk" FOREIGN KEY ("rack_id") REFERENCES "rackbuilder"."project_racks"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rackbuilder"."change_notifications" ADD CONSTRAINT "change_notifications_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "core"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rackbuilder"."device_evidence" ADD CONSTRAINT "device_evidence_device_id_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "rackbuilder"."devices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rackbuilder"."device_evidence" ADD CONSTRAINT "device_evidence_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "core"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rackbuilder"."device_requests" ADD CONSTRAINT "device_requests_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "core"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rackbuilder"."device_requests" ADD CONSTRAINT "device_requests_device_id_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "rackbuilder"."devices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rackbuilder"."dtools_cloud_imports" ADD CONSTRAINT "dtools_cloud_imports_import_id_proposal_imports_id_fk" FOREIGN KEY ("import_id") REFERENCES "rackbuilder"."proposal_imports"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rackbuilder"."dtools_cloud_imports" ADD CONSTRAINT "dtools_cloud_imports_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "rackbuilder"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rackbuilder"."favorites" ADD CONSTRAINT "favorites_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "core"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rackbuilder"."favorites" ADD CONSTRAINT "favorites_device_id_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "rackbuilder"."devices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rackbuilder"."project_racks" ADD CONSTRAINT "project_racks_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "rackbuilder"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rackbuilder"."proposal_import_comparisons" ADD CONSTRAINT "proposal_import_comparisons_source_import_id_proposal_imports_id_fk" FOREIGN KEY ("source_import_id") REFERENCES "rackbuilder"."proposal_imports"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rackbuilder"."proposal_import_comparisons" ADD CONSTRAINT "proposal_import_comparisons_candidate_import_id_proposal_imports_id_fk" FOREIGN KEY ("candidate_import_id") REFERENCES "rackbuilder"."proposal_imports"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rackbuilder"."proposal_imports" ADD CONSTRAINT "proposal_imports_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "core"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rackbuilder"."proposal_imports" ADD CONSTRAINT "proposal_imports_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "rackbuilder"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rackbuilder"."proposal_imports" ADD CONSTRAINT "proposal_imports_asset_id_assets_id_fk" FOREIGN KEY ("asset_id") REFERENCES "rackbuilder"."assets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rackbuilder"."proposal_imports" ADD CONSTRAINT "proposal_imports_rack_id_project_racks_id_fk" FOREIGN KEY ("rack_id") REFERENCES "rackbuilder"."project_racks"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rackbuilder"."proposal_mapping_presets" ADD CONSTRAINT "proposal_mapping_presets_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "core"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rackbuilder"."rack_layout_plans" ADD CONSTRAINT "rack_layout_plans_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "core"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rackbuilder"."rack_layout_plans" ADD CONSTRAINT "rack_layout_plans_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "rackbuilder"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rackbuilder"."rack_layout_plans" ADD CONSTRAINT "rack_layout_plans_rack_id_project_racks_id_fk" FOREIGN KEY ("rack_id") REFERENCES "rackbuilder"."project_racks"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rackbuilder"."rack_layout_plans" ADD CONSTRAINT "rack_layout_plans_source_version_id_rack_versions_id_fk" FOREIGN KEY ("source_version_id") REFERENCES "rackbuilder"."rack_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rackbuilder"."rack_templates" ADD CONSTRAINT "rack_templates_created_by_id_users_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "core"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rackbuilder"."rack_versions" ADD CONSTRAINT "rack_versions_rack_id_project_racks_id_fk" FOREIGN KEY ("rack_id") REFERENCES "rackbuilder"."project_racks"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rackbuilder"."rack_versions" ADD CONSTRAINT "rack_versions_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "core"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rackbuilder"."rack_versions" ADD CONSTRAINT "rack_versions_approved_by_id_users_id_fk" FOREIGN KEY ("approved_by_id") REFERENCES "core"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "artwork_job_request_owner" ON "rackbuilder"."artwork_jobs" USING btree ("owner_id","request_key");--> statement-breakpoint
CREATE UNIQUE INDEX "devices_manufacturer_model_unique" ON "rackbuilder"."devices" USING btree ("manufacturer","model");--> statement-breakpoint
CREATE UNIQUE INDEX "dtools_cloud_revision_unique" ON "rackbuilder"."dtools_cloud_imports" USING btree ("project_id","cloud_project_id","fingerprint");--> statement-breakpoint
CREATE UNIQUE INDEX "favorites_user_device_unique" ON "rackbuilder"."favorites" USING btree ("user_id","device_id");--> statement-breakpoint
CREATE UNIQUE INDEX "proposal_import_comparisons_candidate" ON "rackbuilder"."proposal_import_comparisons" USING btree ("candidate_import_id");--> statement-breakpoint
CREATE UNIQUE INDEX "proposal_import_asset_project_owner" ON "rackbuilder"."proposal_imports" USING btree ("asset_id","project_id","owner_id");--> statement-breakpoint
CREATE UNIQUE INDEX "proposal_mapping_presets_owner_name" ON "rackbuilder"."proposal_mapping_presets" USING btree ("owner_id","name");--> statement-breakpoint
CREATE UNIQUE INDEX "rack_versions_rack_version_unique" ON "rackbuilder"."rack_versions" USING btree ("rack_id","version");