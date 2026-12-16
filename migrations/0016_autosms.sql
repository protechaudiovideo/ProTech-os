CREATE SCHEMA "autosms";
--> statement-breakpoint
CREATE TYPE "autosms"."event_status" AS ENUM('pending', 'ready', 'scheduled', 'sent', 'confirmed', 'reschedule_requested', 'missing_phone', 'unknown_type', 'opted_out', 'skipped', 'error');--> statement-breakpoint
CREATE TYPE "autosms"."event_type" AS ENUM('consultation', 'meeting', 'project', 'service_call', 'unknown');--> statement-breakpoint
CREATE TYPE "autosms"."message_direction" AS ENUM('outbound', 'inbound');--> statement-breakpoint
CREATE TYPE "autosms"."message_status" AS ENUM('queued', 'sent', 'delivered', 'failed', 'dry_run', 'sending', 'held', 'missed');--> statement-breakpoint
CREATE TYPE "autosms"."reply_type" AS ENUM('yes', 'no', 'stop', 'unknown');--> statement-breakpoint
CREATE TYPE "autosms"."send_mode" AS ENUM('auto', 'manual_approval', 'dry_run');--> statement-breakpoint
CREATE TABLE "autosms"."events" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"calendar_event_id" text,
	"calendar_id" text,
	"raw_title" text NOT NULL,
	"raw_description" text,
	"raw_location" text,
	"first_name" text,
	"last_name" text,
	"full_name" text,
	"phone" text,
	"phone_normalized" text,
	"event_type" "autosms"."event_type" DEFAULT 'unknown' NOT NULL,
	"event_start" timestamp with time zone NOT NULL,
	"event_end" timestamp with time zone,
	"status" "autosms"."event_status" DEFAULT 'pending' NOT NULL,
	"template_override_id" varchar,
	"notes" text,
	"address" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "autosms"."inbound_messages" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"phone" text NOT NULL,
	"body" text NOT NULL,
	"reply_type" "autosms"."reply_type",
	"matched_event_id" varchar,
	"matched_message_id" varchar,
	"processed" boolean DEFAULT false NOT NULL,
	"message_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "inbound_messages_message_id_unique" UNIQUE("message_id")
);
--> statement-breakpoint
CREATE TABLE "autosms"."messages" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"event_id" varchar,
	"template_id" varchar,
	"phone" text NOT NULL,
	"direction" "autosms"."message_direction" NOT NULL,
	"body" text NOT NULL,
	"status" "autosms"."message_status" DEFAULT 'queued' NOT NULL,
	"provider_message_id" text,
	"error_details" text,
	"send_offset" text,
	"dedupe_key" text,
	"scheduled_at" timestamp with time zone,
	"sent_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "messages_dedupe_key_unique" UNIQUE("dedupe_key")
);
--> statement-breakpoint
CREATE TABLE "autosms"."opt_outs" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"phone" text NOT NULL,
	"reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "opt_outs_phone_unique" UNIQUE("phone")
);
--> statement-breakpoint
CREATE TABLE "autosms"."scheduling_rules" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"event_type" "autosms"."event_type" NOT NULL,
	"offset_hours" integer NOT NULL,
	"offset_minutes" integer DEFAULT 0 NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"template_id" varchar
);
--> statement-breakpoint
CREATE TABLE "autosms"."settings" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_name" text DEFAULT 'ProTech Audio & Video' NOT NULL,
	"sender_name" text DEFAULT 'Ben' NOT NULL,
	"default_timezone" text DEFAULT 'America/New_York' NOT NULL,
	"global_send_enabled" boolean DEFAULT false NOT NULL,
	"send_mode" "autosms"."send_mode" DEFAULT 'dry_run' NOT NULL,
	"quiet_hours_start" integer DEFAULT 21 NOT NULL,
	"quiet_hours_end" integer DEFAULT 8 NOT NULL,
	"calendar_sync_enabled" boolean DEFAULT false NOT NULL,
	"calendar_ids" text[],
	"calendar_filters" text[],
	"calendar_filter_mode" text DEFAULT 'include' NOT NULL,
	"sync_window_days" integer DEFAULT 14 NOT NULL,
	"job_interval_minutes" integer DEFAULT 10 NOT NULL,
	"last_sync_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "autosms"."templates" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"event_type" "autosms"."event_type" NOT NULL,
	"body" text NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"is_reply_template" boolean DEFAULT false NOT NULL,
	"reply_type" "autosms"."reply_type",
	"priority" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "autosms"."events" ADD CONSTRAINT "events_template_override_id_templates_id_fk" FOREIGN KEY ("template_override_id") REFERENCES "autosms"."templates"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "autosms"."inbound_messages" ADD CONSTRAINT "inbound_messages_matched_event_id_events_id_fk" FOREIGN KEY ("matched_event_id") REFERENCES "autosms"."events"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "autosms"."inbound_messages" ADD CONSTRAINT "inbound_messages_matched_message_id_messages_id_fk" FOREIGN KEY ("matched_message_id") REFERENCES "autosms"."messages"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "autosms"."messages" ADD CONSTRAINT "messages_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "autosms"."events"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "autosms"."messages" ADD CONSTRAINT "messages_template_id_templates_id_fk" FOREIGN KEY ("template_id") REFERENCES "autosms"."templates"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "autosms"."scheduling_rules" ADD CONSTRAINT "scheduling_rules_template_id_templates_id_fk" FOREIGN KEY ("template_id") REFERENCES "autosms"."templates"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "events_calendar_event_id_idx" ON "autosms"."events" USING btree ("calendar_event_id");--> statement-breakpoint
CREATE INDEX "events_event_start_idx" ON "autosms"."events" USING btree ("event_start");--> statement-breakpoint
CREATE INDEX "messages_phone_idx" ON "autosms"."messages" USING btree ("phone");--> statement-breakpoint
CREATE INDEX "messages_event_id_idx" ON "autosms"."messages" USING btree ("event_id");