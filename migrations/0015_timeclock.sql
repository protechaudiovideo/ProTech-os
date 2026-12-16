CREATE SCHEMA "timeclock";
--> statement-breakpoint
CREATE TABLE "timeclock"."app_settings" (
	"key" varchar PRIMARY KEY NOT NULL,
	"value" text NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "timeclock"."clock_in_requests" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" varchar NOT NULL,
	"requested_clock_in_time" timestamp NOT NULL,
	"requested_clock_out_time" timestamp,
	"break_minutes" integer,
	"location_type" text NOT NULL,
	"project_id" varchar,
	"notes" text,
	"latitude" double precision,
	"longitude" double precision,
	"address" text,
	"time_entry_id" varchar,
	"status" text DEFAULT 'pending' NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"reviewed_at" timestamp,
	"reviewed_by" varchar,
	"rejection_reason" text
);
--> statement-breakpoint
CREATE TABLE "timeclock"."clock_out_requests" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" varchar NOT NULL,
	"time_entry_id" varchar NOT NULL,
	"requested_clock_out_time" timestamp NOT NULL,
	"original_clock_out_time" timestamp,
	"address" text,
	"notes" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"reviewed_at" timestamp,
	"reviewed_by" varchar,
	"rejection_reason" text
);
--> statement-breakpoint
CREATE TABLE "timeclock"."mcp_audit_events" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"service_account_id" varchar,
	"tool_name" text NOT NULL,
	"action" text NOT NULL,
	"target_type" text,
	"target_id" text,
	"reason" text,
	"input_hash" text,
	"before_data" jsonb,
	"after_data" jsonb,
	"outcome" text NOT NULL,
	"error_message" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "timeclock"."mcp_idempotency_records" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"service_account_id" varchar NOT NULL,
	"idempotency_key" varchar(128) NOT NULL,
	"input_hash" text NOT NULL,
	"result" jsonb NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "timeclock"."mcp_service_accounts" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"token_prefix" varchar(16) NOT NULL,
	"token_hash" text NOT NULL,
	"scopes" text[] DEFAULT ARRAY['admin:read','admin:write']::text[] NOT NULL,
	"expires_at" timestamp,
	"revoked_at" timestamp,
	"last_used_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"created_by" varchar NOT NULL,
	CONSTRAINT "mcp_service_accounts_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "timeclock"."paychecks" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" varchar NOT NULL,
	"period_start" timestamp NOT NULL,
	"period_end" timestamp NOT NULL,
	"hourly_rate" double precision NOT NULL,
	"total_minutes" integer NOT NULL,
	"overtime_minutes" integer DEFAULT 0 NOT NULL,
	"pto_minutes" integer DEFAULT 0 NOT NULL,
	"total_pay" double precision NOT NULL,
	"notes" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"created_by" varchar NOT NULL,
	"auto_generated" boolean DEFAULT false,
	"wise_transfer_id" varchar,
	"wise_status" text,
	"wise_currency" text DEFAULT 'USD'
);
--> statement-breakpoint
CREATE TABLE "timeclock"."projects" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"client_name" text,
	"address" text,
	"status" text DEFAULT 'active' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "timeclock"."pto_allowances" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" varchar NOT NULL,
	"year" integer NOT NULL,
	"leave_type" text DEFAULT 'pto' NOT NULL,
	"minutes" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "timeclock"."pto_requests" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" varchar NOT NULL,
	"date" text NOT NULL,
	"leave_type" text DEFAULT 'pto' NOT NULL,
	"source_event_id" text,
	"minutes" integer NOT NULL,
	"notes" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"review_note" text,
	"reviewed_by" varchar,
	"reviewed_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "timeclock"."quickbooks_employee_map" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" varchar NOT NULL,
	"qb_employee_id" varchar NOT NULL,
	"qb_employee_name" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "timeclock"."quickbooks_sync_log" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"period_start" timestamp NOT NULL,
	"period_end" timestamp NOT NULL,
	"status" text DEFAULT 'success' NOT NULL,
	"entries_synced" integer DEFAULT 0 NOT NULL,
	"regular_minutes" integer DEFAULT 0 NOT NULL,
	"overtime_minutes" integer DEFAULT 0 NOT NULL,
	"error_message" text,
	"synced_by" varchar,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "timeclock"."quickbooks_tokens" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"realm_id" varchar NOT NULL,
	"access_token" text NOT NULL,
	"refresh_token" text NOT NULL,
	"access_token_expires_at" timestamp NOT NULL,
	"refresh_token_expires_at" timestamp NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "timeclock"."time_entries" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" varchar NOT NULL,
	"clock_in_time" timestamp NOT NULL,
	"clock_out_time" timestamp,
	"location_type" text NOT NULL,
	"project_id" varchar,
	"notes" text,
	"break_minutes" integer DEFAULT 0,
	"break_start_time" timestamp,
	"is_manual" boolean DEFAULT false,
	"latitude" double precision,
	"longitude" double precision,
	"address" text
);
--> statement-breakpoint
CREATE TABLE "timeclock"."user_calendar_credentials" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" varchar NOT NULL,
	"access_token" text NOT NULL,
	"refresh_token" text,
	"expires_at" timestamp,
	"scope" text,
	"google_email" text,
	CONSTRAINT "user_calendar_credentials_user_id_unique" UNIQUE("user_id")
);
--> statement-breakpoint
CREATE TABLE "timeclock"."users" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"username" text NOT NULL,
	"email" text,
	"password" text,
	"first_name" text NOT NULL,
	"last_name" text NOT NULL,
	"role" text DEFAULT 'technician',
	"employment_type" text DEFAULT 'employee' NOT NULL,
	"login_enabled" boolean DEFAULT true NOT NULL,
	"vendor_company" text,
	"end_date" text,
	"display_name" text,
	"digest_excluded_emails" text[] DEFAULT '{}'::text[],
	"hourly_rate" double precision,
	"follow_up_reminders" boolean DEFAULT false,
	"clock_out_reminder_snoozed_until" timestamp,
	"clock_in_reminder_snoozed_until" timestamp,
	"clock_in_reminder_time" text DEFAULT '09:00',
	"clock_out_reminder_time" text DEFAULT '17:00',
	"reminders_muted_until" timestamp,
	"drive_time_allowance" integer DEFAULT 45,
	"notify_clock_events" boolean DEFAULT true,
	"notify_reminders" boolean DEFAULT true,
	"notify_approvals" boolean DEFAULT true,
	"notify_calendar_digest" boolean DEFAULT true,
	"notify_drive_alerts" boolean DEFAULT true,
	"is_active" boolean DEFAULT true NOT NULL,
	"core_user_id" uuid,
	CONSTRAINT "users_username_unique" UNIQUE("username"),
	CONSTRAINT "users_email_unique" UNIQUE("email"),
	CONSTRAINT "users_core_user_id_unique" UNIQUE("core_user_id"),
	CONSTRAINT "users_employment_type_check" CHECK ("timeclock"."users"."employment_type" in ('employee', 'subcontractor')),
	CONSTRAINT "users_tracking_only_check" CHECK ("timeclock"."users"."employment_type" <> 'subcontractor' or ("timeclock"."users"."login_enabled" = false and "timeclock"."users"."password" is null and "timeclock"."users"."role" is null))
);
--> statement-breakpoint
CREATE TABLE "timeclock"."wise_recipients" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" varchar NOT NULL,
	"wise_recipient_id" integer,
	"name" text NOT NULL,
	"email" text,
	"currency" text DEFAULT 'USD' NOT NULL,
	"account_type" text NOT NULL,
	"account_details" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "timeclock"."pto_allowances" ADD CONSTRAINT "pto_allowances_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "timeclock"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "timeclock"."pto_requests" ADD CONSTRAINT "pto_requests_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "timeclock"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "timeclock"."pto_requests" ADD CONSTRAINT "pto_requests_reviewed_by_users_id_fk" FOREIGN KEY ("reviewed_by") REFERENCES "timeclock"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "mcp_idempotency_service_key_unique" ON "timeclock"."mcp_idempotency_records" USING btree ("service_account_id","idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX "pto_allowances_user_year_type" ON "timeclock"."pto_allowances" USING btree ("user_id","year","leave_type");--> statement-breakpoint
CREATE UNIQUE INDEX "pto_requests_source_event_day" ON "timeclock"."pto_requests" USING btree ("user_id","source_event_id","date");