CREATE SCHEMA "projects";
--> statement-breakpoint
CREATE TABLE "projects"."admin_audit_logs" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"actor_id" varchar NOT NULL,
	"actor_name" varchar(255),
	"target_user_id" varchar,
	"target_user_name" varchar(255),
	"action" varchar(50) NOT NULL,
	"details" text,
	"created_at" timestamp DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE "projects"."dropdown_options" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"type" varchar(50) NOT NULL,
	"value" varchar(255) NOT NULL,
	"color" varchar(50),
	"sort_order" integer DEFAULT 0,
	"is_active" boolean DEFAULT true,
	"created_at" timestamp DEFAULT now(),
	"updated_at" timestamp DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE "projects"."dtools_import_baseline" (
	"dtools_project_id" varchar(255) PRIMARY KEY NOT NULL,
	"last_seen_at" timestamp DEFAULT now() NOT NULL,
	"baseline_at" timestamp DEFAULT now() NOT NULL,
	"last_system_state" varchar(100),
	"last_stage_group" varchar(100),
	"last_stage" varchar(100),
	"last_is_archived" boolean,
	"last_is_actual_project" boolean DEFAULT false NOT NULL,
	"auto_import_eligible" boolean DEFAULT false NOT NULL,
	"import_consumed" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE "projects"."dtools_import_runs" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"trigger" varchar(30) NOT NULL,
	"status" varchar(30) NOT NULL,
	"started_at" timestamp DEFAULT now() NOT NULL,
	"completed_at" timestamp,
	"projects_seen" integer DEFAULT 0 NOT NULL,
	"candidates" integer DEFAULT 0 NOT NULL,
	"imported" integer DEFAULT 0 NOT NULL,
	"skipped" integer DEFAULT 0 NOT NULL,
	"error" text,
	"details" jsonb
);
--> statement-breakpoint
CREATE TABLE "projects"."dtools_import_settings" (
	"id" varchar(100) PRIMARY KEY NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"baseline_established_at" timestamp,
	"next_check_at" timestamp,
	"last_checked_at" timestamp,
	"last_successful_at" timestamp,
	"last_error" text,
	"updated_at" timestamp DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE "projects"."feature_settings" (
	"id" varchar(100) PRIMARY KEY NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"updated_at" timestamp DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE "projects"."inventory_deduction_outbox" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_item_id" varchar NOT NULL,
	"event_kind" varchar(10) DEFAULT 'deduct' NOT NULL,
	"deduct_cycle" integer DEFAULT 1 NOT NULL,
	"pending_departure" jsonb,
	"project_id" varchar NOT NULL,
	"from_status" varchar(255) NOT NULL,
	"to_status" varchar(255) NOT NULL,
	"payload" jsonb NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_error" text,
	"last_http_status" integer,
	"delivered_at" timestamp with time zone,
	"result" varchar(50),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "projects"."item_activity_log" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"item_id" varchar NOT NULL,
	"user_id" varchar,
	"user_name" varchar(255),
	"field_name" varchar(100) NOT NULL,
	"old_value" text,
	"new_value" text,
	"change_type" varchar(50) DEFAULT 'update',
	"created_at" timestamp DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE "projects"."item_comments" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"item_id" varchar NOT NULL,
	"user_id" varchar,
	"user_name" varchar(255),
	"content" text NOT NULL,
	"created_at" timestamp DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE "projects"."item_manuals" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"item_id" varchar NOT NULL,
	"manual_id" varchar NOT NULL,
	"match_score" numeric(5, 2),
	"created_at" timestamp DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE "projects"."items" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" varchar NOT NULL,
	"group" varchar(100),
	"location" varchar(255),
	"system" varchar(255),
	"item_type" varchar(100),
	"item_name" text,
	"item_description" text,
	"qty_required" integer DEFAULT 0,
	"qty_ordered" integer DEFAULT 0,
	"qty_from_locker" integer DEFAULT 0,
	"pickup_location_1" varchar(255),
	"pickup_location_2" varchar(255),
	"last_updated_status_1" varchar(255) DEFAULT 'Not Ordered',
	"last_updated_status_2" varchar(255),
	"status_1_updated_at" timestamp,
	"status_2_updated_at" timestamp,
	"in_bin_ready" varchar(50) DEFAULT 'No',
	"bin_label" varchar(100),
	"install_location" text,
	"installed" varchar(50) DEFAULT 'No',
	"serial_mac_ip" text,
	"cost_per_unit" numeric(12, 2) DEFAULT '0',
	"discount" numeric(12, 2) DEFAULT '0',
	"extended_cost" numeric(12, 2) DEFAULT '0',
	"warranty_return_window" varchar(255),
	"invoice_po_number" varchar(255),
	"comments" text,
	"inventory_reserved_note" text,
	"backend" varchar(255),
	"brand" varchar(255),
	"category" varchar(255),
	"who_supplies_item" varchar(255),
	"vendor" varchar(255),
	"order_date" date,
	"estimated_arrival_date" date,
	"actual_arrival_date" date,
	"model_part_sku" varchar(255),
	"tested_provisioned" varchar(50) DEFAULT 'No',
	"updated_by_user_id" varchar,
	"created_at" timestamp DEFAULT now(),
	"updated_at" timestamp DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE "projects"."package_item_links" (
	"package_id" varchar NOT NULL,
	"project_item_id" varchar NOT NULL,
	"set_by" varchar NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "projects"."package_sync_log" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" varchar NOT NULL,
	"trigger" varchar NOT NULL,
	"project_id" varchar NOT NULL,
	"package_id" varchar NOT NULL,
	"project_item_id" varchar,
	"decision" varchar NOT NULL,
	"reason" text NOT NULL,
	"from_status" varchar,
	"to_status" varchar,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "projects"."package_sync_state" (
	"package_id" varchar NOT NULL,
	"project_item_id" varchar NOT NULL,
	"last_package_status" varchar NOT NULL,
	"last_target_status" varchar,
	"applied_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "projects"."product_manuals" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" varchar(500) NOT NULL,
	"file_name" varchar(500) NOT NULL,
	"file_url" varchar(1000) NOT NULL,
	"file_size" integer,
	"uploaded_by" varchar,
	"created_at" timestamp DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE "projects"."project_documents" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" varchar NOT NULL,
	"file_name" varchar(500) NOT NULL,
	"storage_key" varchar(1000) NOT NULL,
	"category" varchar(50) NOT NULL,
	"mime_type" varchar(255) NOT NULL,
	"file_size" integer NOT NULL,
	"uploaded_by" varchar,
	"uploaded_by_name" varchar(255),
	"created_at" timestamp DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE "projects"."projects" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" varchar(255) NOT NULL,
	"project_date" date,
	"notes" text,
	"scope_of_work" text,
	"client_name" varchar(255),
	"site_address" text,
	"client_phone" varchar(50),
	"client_email" varchar(255),
	"company_cam_url" text,
	"wifi_current_name" text,
	"wifi_current_password" text,
	"wifi_change_requested" boolean DEFAULT false NOT NULL,
	"wifi_new_name" text,
	"wifi_new_password" text,
	"calendar_last_sync_at" timestamp,
	"status" varchar(50) DEFAULT 'Active',
	"created_by_id" varchar,
	"dtools_project_id" varchar(255),
	"dtools_project_number" varchar(50),
	"dtools_last_sync_at" timestamp,
	"created_at" timestamp DEFAULT now(),
	"updated_at" timestamp DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE "projects"."technician_checklists" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" varchar NOT NULL,
	"sections" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"source_scope" text,
	"source_hash" varchar(64),
	"status" varchar(30) DEFAULT 'draft' NOT NULL,
	"generation_version" varchar(100),
	"revision" varchar(100) DEFAULT gen_random_uuid(),
	"generation_error" text,
	"generated_at" timestamp,
	"updated_by" varchar,
	"created_at" timestamp DEFAULT now(),
	"updated_at" timestamp DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE "projects"."user_roles" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" varchar NOT NULL,
	"role" varchar(50) DEFAULT 'Technician' NOT NULL,
	"created_at" timestamp DEFAULT now(),
	"updated_at" timestamp DEFAULT now()
);
--> statement-breakpoint
ALTER TABLE "projects"."item_activity_log" ADD CONSTRAINT "item_activity_log_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "projects"."items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "projects"."item_comments" ADD CONSTRAINT "item_comments_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "projects"."items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "projects"."item_manuals" ADD CONSTRAINT "item_manuals_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "projects"."items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "projects"."item_manuals" ADD CONSTRAINT "item_manuals_manual_id_product_manuals_id_fk" FOREIGN KEY ("manual_id") REFERENCES "projects"."product_manuals"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "projects"."items" ADD CONSTRAINT "items_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "projects"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "projects"."project_documents" ADD CONSTRAINT "project_documents_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "projects"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "projects"."technician_checklists" ADD CONSTRAINT "technician_checklists_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "projects"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_audit_logs_actor" ON "projects"."admin_audit_logs" USING btree ("actor_id");--> statement-breakpoint
CREATE INDEX "idx_audit_logs_target" ON "projects"."admin_audit_logs" USING btree ("target_user_id");--> statement-breakpoint
CREATE INDEX "idx_audit_logs_created" ON "projects"."admin_audit_logs" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "idx_dtools_import_runs_started_at" ON "projects"."dtools_import_runs" USING btree ("started_at");--> statement-breakpoint
CREATE UNIQUE INDEX "inventory_deduction_outbox_deduct_cycle_unique" ON "projects"."inventory_deduction_outbox" USING btree ("project_item_id","deduct_cycle") WHERE "projects"."inventory_deduction_outbox"."event_kind" = 'deduct';--> statement-breakpoint
CREATE INDEX "idx_activity_log_item_id" ON "projects"."item_activity_log" USING btree ("item_id");--> statement-breakpoint
CREATE INDEX "idx_item_comments_item_id" ON "projects"."item_comments" USING btree ("item_id");--> statement-breakpoint
CREATE INDEX "idx_item_manuals_item_id" ON "projects"."item_manuals" USING btree ("item_id");--> statement-breakpoint
CREATE INDEX "idx_item_manuals_manual_id" ON "projects"."item_manuals" USING btree ("manual_id");--> statement-breakpoint
CREATE INDEX "idx_items_project_id" ON "projects"."items" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "idx_items_group" ON "projects"."items" USING btree ("group");--> statement-breakpoint
CREATE INDEX "idx_items_in_bin_ready" ON "projects"."items" USING btree ("in_bin_ready");--> statement-breakpoint
CREATE UNIQUE INDEX "package_item_links_pair_unique" ON "projects"."package_item_links" USING btree ("package_id","project_item_id");--> statement-breakpoint
CREATE INDEX "package_sync_log_project_created" ON "projects"."package_sync_log" USING btree ("project_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "package_sync_state_pair_unique" ON "projects"."package_sync_state" USING btree ("package_id","project_item_id");--> statement-breakpoint
CREATE INDEX "idx_project_documents_project_id" ON "projects"."project_documents" USING btree ("project_id");--> statement-breakpoint
CREATE UNIQUE INDEX "projects_dtools_project_id_unique" ON "projects"."projects" USING btree ("dtools_project_id");--> statement-breakpoint
CREATE UNIQUE INDEX "technician_checklists_project_id_unique" ON "projects"."technician_checklists" USING btree ("project_id");