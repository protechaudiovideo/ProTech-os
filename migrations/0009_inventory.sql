CREATE SCHEMA "inventory";
--> statement-breakpoint
CREATE TYPE "inventory"."consumable_status" AS ENUM('filled', 'good', 'mid', 'low', 'empty', 'ordered');--> statement-breakpoint
CREATE TYPE "inventory"."item_category" AS ENUM('device', 'equipment', 'consumable', 'wire');--> statement-breakpoint
CREATE TYPE "inventory"."item_condition" AS ENUM('brand_new', 'new_opened', 'used');--> statement-breakpoint
CREATE TYPE "inventory"."location_type" AS ENUM('van', 'packout', 'warehouse');--> statement-breakpoint
CREATE TYPE "inventory"."project_status" AS ENUM('inventory', 'locker', 'van', 'on_site');--> statement-breakpoint
CREATE TYPE "inventory"."sundry_tracking_mode" AS ENUM('status', 'quantity');--> statement-breakpoint
CREATE TYPE "inventory"."user_role" AS ENUM('admin', 'technician', 'viewer');--> statement-breakpoint
CREATE TABLE "inventory"."alert_outbox" (
	"flag_id" varchar PRIMARY KEY NOT NULL,
	"payload" text NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_error" text,
	"sent_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "inventory"."app_settings" (
	"id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"allowed_email_domain" text,
	"lock_timeout_seconds" integer DEFAULT 90 NOT NULL,
	"slack_webhook_url" text,
	"slack_enabled" boolean DEFAULT false NOT NULL,
	"slack_channel_name" text,
	"icon_color" text,
	"sms_enabled" boolean DEFAULT false NOT NULL,
	"clicksend_username" text,
	"clicksend_api_key" text,
	"clicksend_number" text
);
--> statement-breakpoint
CREATE TABLE "inventory"."audit_logs" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" varchar,
	"action" text NOT NULL,
	"entity_type" text NOT NULL,
	"entity_id" varchar,
	"entity_name" text,
	"location_path" text,
	"before_values" json,
	"after_values" json,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "inventory"."folder_groups" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"folder_id" varchar NOT NULL,
	"name" text NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "inventory"."folder_sections" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"folder_id" varchar NOT NULL,
	"name" text NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "inventory"."folders" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"location_id" varchar NOT NULL,
	"parent_folder_id" varchar,
	"name" text NOT NULL,
	"slug" text,
	"icon" text,
	"icon_color" text,
	"sort_order" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "inventory"."items" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"folder_id" varchar NOT NULL,
	"group_id" varchar,
	"origin_folder_id" text,
	"name" text NOT NULL,
	"category" "inventory"."item_category" NOT NULL,
	"quantity" integer DEFAULT 0,
	"low_stock_threshold" integer,
	"low_stock_length_ft" numeric(10, 2),
	"wire_length_ft" numeric(10, 2),
	"consumable_status" "inventory"."consumable_status",
	"wire_notes" text,
	"cost" numeric(10, 2),
	"sale_price" numeric(10, 2),
	"tags" text[],
	"image_url" text,
	"barcode" text,
	"group_name" text,
	"variant_label" text,
	"condition" "inventory"."item_condition",
	"is_ordered" boolean DEFAULT false,
	"low_stock_dismissed" boolean DEFAULT false,
	"source_item_id" varchar,
	"project_status" "inventory"."project_status",
	"sundry_tracking_mode" "inventory"."sundry_tracking_mode" DEFAULT 'status',
	"sort_order" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "inventory"."locations" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"type" text DEFAULT 'warehouse' NOT NULL,
	"name" text NOT NULL,
	"slug" text,
	"icon_color" text,
	"sort_order" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "inventory"."mcp_tokens" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" varchar NOT NULL,
	"name" text NOT NULL,
	"token_hash" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"expires_at" timestamp NOT NULL,
	"revoked_at" timestamp,
	"oauth_grant_id" varchar,
	CONSTRAINT "mcp_tokens_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "inventory"."oauth_clients" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"redirect_uris" json NOT NULL,
	"token_endpoint_auth_method" text NOT NULL,
	"secret_hash" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "inventory"."oauth_codes" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code_hash" text NOT NULL,
	"client_id" varchar NOT NULL,
	"user_id" varchar NOT NULL,
	"redirect_uri" text NOT NULL,
	"code_challenge" text NOT NULL,
	"scope" text NOT NULL,
	"resource" text NOT NULL,
	"expires_at" timestamp NOT NULL,
	"used_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "oauth_codes_code_hash_unique" UNIQUE("code_hash")
);
--> statement-breakpoint
CREATE TABLE "inventory"."oauth_grants" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"client_id" varchar NOT NULL,
	"user_id" varchar NOT NULL,
	"access_token_id" varchar NOT NULL,
	"scope" text NOT NULL,
	"resource" text NOT NULL,
	"expires_at" timestamp NOT NULL,
	"revoked_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "inventory"."oauth_refresh_tokens" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"token_hash" text NOT NULL,
	"grant_id" varchar NOT NULL,
	"expires_at" timestamp NOT NULL,
	"used_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "oauth_refresh_tokens_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "inventory"."project_deduction_flags" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_item_id" text NOT NULL,
	"kind" text DEFAULT 'revert' NOT NULL,
	"ledger_id" varchar,
	"source_event_id" text NOT NULL,
	"from_status" text NOT NULL,
	"to_status" text NOT NULL,
	"actor_name" text DEFAULT '' NOT NULL,
	"details" json DEFAULT '{}'::json NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"resolved_at" timestamp,
	CONSTRAINT "project_deduction_flags_source_event_id_unique" UNIQUE("source_event_id")
);
--> statement-breakpoint
CREATE TABLE "inventory"."project_inventory_deductions" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_item_id" text NOT NULL,
	"deduct_cycle" integer DEFAULT 1 NOT NULL,
	"project_id" text DEFAULT '' NOT NULL,
	"project_name" text DEFAULT '' NOT NULL,
	"item_name" text DEFAULT '' NOT NULL,
	"model_part_sku" text DEFAULT '' NOT NULL,
	"from_status" text NOT NULL,
	"to_status" text NOT NULL,
	"requested_qty" integer NOT NULL,
	"inventory_item_id" varchar,
	"qty_before" integer,
	"qty_after" integer,
	"result" text NOT NULL,
	"reason" text DEFAULT '' NOT NULL,
	"actor_name" text DEFAULT '' NOT NULL,
	"source_event_id" text DEFAULT '' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"restored_qty" integer,
	"restored_at" timestamp,
	"restore_event_id" text,
	"restore_audit_id" varchar,
	"restore_event_ids" json,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "project_inventory_deductions_restore_event_id_unique" UNIQUE("restore_event_id")
);
--> statement-breakpoint
CREATE TABLE "inventory"."project_item_inventory_links" (
	"project_item_id" text PRIMARY KEY NOT NULL,
	"inventory_item_id" varchar NOT NULL,
	"set_by" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "inventory"."sms_approved_numbers" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"phone" text NOT NULL,
	"label" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "sms_approved_numbers_phone_unique" UNIQUE("phone")
);
--> statement-breakpoint
CREATE TABLE "inventory"."sms_logs" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"message_id" text,
	"sender_phone" text NOT NULL,
	"message_body" text,
	"status" text DEFAULT 'rejected' NOT NULL,
	"rejection_reason" text,
	"parsed_intent" json,
	"result" json,
	"audit_log_id" varchar,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "sms_logs_message_id_unique" UNIQUE("message_id")
);
--> statement-breakpoint
CREATE TABLE "inventory"."users" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"password_hash" text NOT NULL,
	"role" "inventory"."user_role" DEFAULT 'technician' NOT NULL,
	"is_disabled" boolean DEFAULT false NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"last_login_at" timestamp,
	"reset_token" text,
	"reset_token_expiry" timestamp,
	CONSTRAINT "users_email_unique" UNIQUE("email")
);
--> statement-breakpoint
CREATE TABLE "inventory"."voice_aliases" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"spoken_name" text NOT NULL,
	"canonical_name" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "inventory"."folder_groups" ADD CONSTRAINT "folder_groups_folder_id_folders_id_fk" FOREIGN KEY ("folder_id") REFERENCES "inventory"."folders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory"."folder_sections" ADD CONSTRAINT "folder_sections_folder_id_folders_id_fk" FOREIGN KEY ("folder_id") REFERENCES "inventory"."folders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory"."folders" ADD CONSTRAINT "folders_location_id_locations_id_fk" FOREIGN KEY ("location_id") REFERENCES "inventory"."locations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory"."items" ADD CONSTRAINT "items_folder_id_folders_id_fk" FOREIGN KEY ("folder_id") REFERENCES "inventory"."folders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory"."items" ADD CONSTRAINT "items_group_id_folder_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "inventory"."folder_groups"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory"."mcp_tokens" ADD CONSTRAINT "mcp_tokens_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "inventory"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory"."oauth_codes" ADD CONSTRAINT "oauth_codes_client_id_oauth_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "inventory"."oauth_clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory"."oauth_codes" ADD CONSTRAINT "oauth_codes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "inventory"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory"."oauth_grants" ADD CONSTRAINT "oauth_grants_client_id_oauth_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "inventory"."oauth_clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory"."oauth_grants" ADD CONSTRAINT "oauth_grants_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "inventory"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory"."oauth_grants" ADD CONSTRAINT "oauth_grants_access_token_id_mcp_tokens_id_fk" FOREIGN KEY ("access_token_id") REFERENCES "inventory"."mcp_tokens"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory"."oauth_refresh_tokens" ADD CONSTRAINT "oauth_refresh_tokens_grant_id_oauth_grants_id_fk" FOREIGN KEY ("grant_id") REFERENCES "inventory"."oauth_grants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_alert_outbox_due" ON "inventory"."alert_outbox" USING btree ("next_attempt_at") WHERE "inventory"."alert_outbox"."status" IN ('queued', 'sending');--> statement-breakpoint
CREATE UNIQUE INDEX "idx_folder_groups_folder_name" ON "inventory"."folder_groups" USING btree ("folder_id","name");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_items_source_item_id" ON "inventory"."items" USING btree ("source_item_id") WHERE "inventory"."items"."source_item_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "idx_project_deduction_flags_one_open_revert" ON "inventory"."project_deduction_flags" USING btree ("project_item_id") WHERE "inventory"."project_deduction_flags"."kind" = 'revert' AND "inventory"."project_deduction_flags"."resolved_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "idx_project_deduction_flags_one_open_reserved_conflict" ON "inventory"."project_deduction_flags" USING btree ("project_item_id") WHERE "inventory"."project_deduction_flags"."kind" = 'reserved_conflict' AND "inventory"."project_deduction_flags"."resolved_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "idx_project_inventory_deductions_item_cycle" ON "inventory"."project_inventory_deductions" USING btree ("project_item_id","deduct_cycle");