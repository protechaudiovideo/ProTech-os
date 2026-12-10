CREATE SCHEMA "protrack";
--> statement-breakpoint
CREATE TABLE "protrack"."app_settings" (
	"id" varchar PRIMARY KEY DEFAULT 'default' NOT NULL,
	"slack_notifications_enabled" boolean DEFAULT true,
	"slack_out_for_delivery_notifications" boolean DEFAULT true,
	"slack_delivered_notifications" boolean DEFAULT true,
	"slack_pickup_notifications" boolean DEFAULT true,
	"slack_archive_notifications" boolean DEFAULT true,
	"slack_photo_notifications" boolean DEFAULT true,
	"slack_processed_notifications" boolean DEFAULT true,
	"slack_new_package_notifications" boolean DEFAULT true,
	"photo_required_for_processing" boolean DEFAULT true,
	"updated_at" timestamp DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE "protrack"."audit_logs" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" varchar NOT NULL,
	"action" varchar NOT NULL,
	"entity_type" varchar NOT NULL,
	"entity_id" varchar,
	"details" text,
	"ip_address" varchar,
	"created_at" timestamp DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE "protrack"."gmail_oauth_states" (
	"state_hash" varchar PRIMARY KEY NOT NULL,
	"user_id" varchar NOT NULL,
	"redirect_uri" text NOT NULL,
	"expires_at" timestamp NOT NULL
);
--> statement-breakpoint
CREATE TABLE "protrack"."labels" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" varchar NOT NULL,
	"name" varchar NOT NULL,
	"color" varchar DEFAULT '#6366f1' NOT NULL,
	"created_at" timestamp DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE "protrack"."package_labels" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"package_id" varchar NOT NULL,
	"label_id" varchar NOT NULL
);
--> statement-breakpoint
CREATE TABLE "protrack"."packages" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" varchar NOT NULL,
	"tracking_number" varchar NOT NULL,
	"carrier" varchar NOT NULL,
	"name" varchar,
	"description" text,
	"status" varchar DEFAULT 'pending' NOT NULL,
	"estimated_delivery" timestamp,
	"actual_delivery" timestamp,
	"current_location" varchar,
	"from_email" boolean DEFAULT false,
	"email_subject" varchar,
	"amazon_tracking_url" text,
	"po_number" varchar,
	"delivery_location" varchar,
	"name_manually_edited" boolean DEFAULT false,
	"photos" text[] DEFAULT '{}'::text[],
	"is_archived" boolean DEFAULT false,
	"processed_location" varchar,
	"processed_by" varchar,
	"last_updated" timestamp DEFAULT now(),
	"created_at" timestamp DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE "protrack"."scan_state" (
	"user_id" varchar PRIMARY KEY NOT NULL,
	"locked_until" timestamp,
	"locked_by" varchar,
	"phase" varchar,
	"last_started_at" timestamp,
	"requested_at" timestamp
);
--> statement-breakpoint
CREATE TABLE "protrack"."tracking_events" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"package_id" varchar NOT NULL,
	"status" varchar NOT NULL,
	"location" varchar,
	"latitude" varchar,
	"longitude" varchar,
	"description" text,
	"timestamp" timestamp DEFAULT now() NOT NULL,
	"created_at" timestamp DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE "protrack"."unassigned_photos" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" varchar NOT NULL,
	"photo_url" text NOT NULL,
	"notes" text,
	"created_at" timestamp DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE "protrack"."users" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"core_user_id" uuid,
	"email" varchar,
	"first_name" varchar,
	"last_name" varchar,
	"role" varchar DEFAULT 'technician',
	"email_scan_enabled" boolean DEFAULT false,
	"email_scan_interval" varchar DEFAULT 'manual',
	"last_email_scan" timestamp,
	"gmail_access_token" text,
	"gmail_refresh_token" text,
	"gmail_token_expiry" timestamp,
	"gmail_email" varchar,
	"created_at" timestamp DEFAULT now(),
	"updated_at" timestamp DEFAULT now(),
	CONSTRAINT "users_core_user_id_unique" UNIQUE("core_user_id"),
	CONSTRAINT "users_email_unique" UNIQUE("email")
);
--> statement-breakpoint
ALTER TABLE "protrack"."audit_logs" ADD CONSTRAINT "audit_logs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "protrack"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "protrack"."gmail_oauth_states" ADD CONSTRAINT "gmail_oauth_states_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "protrack"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "protrack"."labels" ADD CONSTRAINT "labels_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "protrack"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "protrack"."package_labels" ADD CONSTRAINT "package_labels_package_id_packages_id_fk" FOREIGN KEY ("package_id") REFERENCES "protrack"."packages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "protrack"."package_labels" ADD CONSTRAINT "package_labels_label_id_labels_id_fk" FOREIGN KEY ("label_id") REFERENCES "protrack"."labels"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "protrack"."packages" ADD CONSTRAINT "packages_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "protrack"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "protrack"."packages" ADD CONSTRAINT "packages_processed_by_users_id_fk" FOREIGN KEY ("processed_by") REFERENCES "protrack"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "protrack"."scan_state" ADD CONSTRAINT "scan_state_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "protrack"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "protrack"."tracking_events" ADD CONSTRAINT "tracking_events_package_id_packages_id_fk" FOREIGN KEY ("package_id") REFERENCES "protrack"."packages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "protrack"."unassigned_photos" ADD CONSTRAINT "unassigned_photos_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "protrack"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "IDX_audit_logs_user" ON "protrack"."audit_logs" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "IDX_audit_logs_created" ON "protrack"."audit_logs" USING btree ("created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "package_labels_package_label_unique" ON "protrack"."package_labels" USING btree ("package_id","label_id");--> statement-breakpoint
CREATE INDEX "package_labels_label_idx" ON "protrack"."package_labels" USING btree ("label_id");--> statement-breakpoint
CREATE UNIQUE INDEX "packages_tracking_number_unique" ON "protrack"."packages" USING btree ("tracking_number") WHERE "protrack"."packages"."tracking_number" <> '';--> statement-breakpoint
CREATE INDEX "packages_status_idx" ON "protrack"."packages" USING btree ("status");--> statement-breakpoint
CREATE INDEX "packages_is_archived_idx" ON "protrack"."packages" USING btree ("is_archived");--> statement-breakpoint
CREATE INDEX "packages_created_at_idx" ON "protrack"."packages" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "tracking_events_package_idx" ON "protrack"."tracking_events" USING btree ("package_id");--> statement-breakpoint
CREATE INDEX "unassigned_photos_created_at_idx" ON "protrack"."unassigned_photos" USING btree ("created_at");