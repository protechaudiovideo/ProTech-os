CREATE TABLE "core"."parking_settings" (
	"key" text PRIMARY KEY NOT NULL,
	"auto_pay_limit_cents" integer,
	"vehicles" text[] DEFAULT '{}'::text[] NOT NULL,
	"claim_minutes" integer DEFAULT 60 NOT NULL,
	"updated_by_id" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "core"."parking_ticket_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"ticket_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"by_name" text,
	"text" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "core"."parking_ticket_images" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"ticket_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"file_id" uuid NOT NULL,
	"thumb_file_id" uuid,
	"width" integer,
	"height" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "core"."parking_tickets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"client_id" uuid NOT NULL,
	"status" text DEFAULT 'new' NOT NULL,
	"citation_number" text,
	"plate" text,
	"plate_state" text,
	"issue_date" date,
	"issue_time" text,
	"violation_code" text,
	"violation_text" text,
	"location" text,
	"fine_cents" integer,
	"penalty_cents" integer,
	"amount_due_cents" integer,
	"due_date" date,
	"agency" text,
	"confidence" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"flags" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"person_edited" boolean DEFAULT false NOT NULL,
	"review_reasons" text[] DEFAULT '{}'::text[] NOT NULL,
	"duplicate_of_id" uuid,
	"reviewed_at" timestamp with time zone,
	"reviewed_by_name" text,
	"read_status" text DEFAULT 'pending' NOT NULL,
	"read_error" text,
	"read_started_at" timestamp with time zone,
	"read_at" timestamp with time zone,
	"read_model" text,
	"read_attempts" integer DEFAULT 0 NOT NULL,
	"read_raw" jsonb,
	"read_usage" jsonb,
	"vehicle" text,
	"job_id" uuid,
	"note" text,
	"taken_by_id" uuid,
	"taken_by_name" text,
	"approval_requested_at" timestamp with time zone,
	"approved_amount_cents" integer,
	"approved_by_id" uuid,
	"approved_by_name" text,
	"approved_at" timestamp with time zone,
	"approved_auto" boolean DEFAULT false NOT NULL,
	"ready_at" timestamp with time zone,
	"decision_note" text,
	"claimed_by" text,
	"claimed_by_name" text,
	"claimed_at" timestamp with time zone,
	"claim_expires_at" timestamp with time zone,
	"ppa_amount_cents" integer,
	"ppa_note" text,
	"confirmation_number" text,
	"paid_amount_cents" integer,
	"paid_at" timestamp with time zone,
	"paid_by_name" text,
	"receipt_text" text,
	"receipt_url" text,
	"receipt_file_id" uuid,
	"receipt_drive_item_id" uuid,
	"failure_reason" text,
	"updated_by_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "core"."parking_ticket_events" ADD CONSTRAINT "parking_ticket_events_ticket_id_parking_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "core"."parking_tickets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."parking_ticket_images" ADD CONSTRAINT "parking_ticket_images_ticket_id_parking_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "core"."parking_tickets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."parking_ticket_images" ADD CONSTRAINT "parking_ticket_images_file_id_files_id_fk" FOREIGN KEY ("file_id") REFERENCES "core"."files"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."parking_ticket_images" ADD CONSTRAINT "parking_ticket_images_thumb_file_id_files_id_fk" FOREIGN KEY ("thumb_file_id") REFERENCES "core"."files"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."parking_tickets" ADD CONSTRAINT "parking_tickets_job_id_projects_id_fk" FOREIGN KEY ("job_id") REFERENCES "core"."projects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."parking_tickets" ADD CONSTRAINT "parking_tickets_receipt_file_id_files_id_fk" FOREIGN KEY ("receipt_file_id") REFERENCES "core"."files"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "parking_ticket_events_ticket_idx" ON "core"."parking_ticket_events" USING btree ("ticket_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "parking_ticket_images_pos_idx" ON "core"."parking_ticket_images" USING btree ("ticket_id","position");--> statement-breakpoint
CREATE UNIQUE INDEX "parking_tickets_client_idx" ON "core"."parking_tickets" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "parking_tickets_status_idx" ON "core"."parking_tickets" USING btree ("status");--> statement-breakpoint
CREATE INDEX "parking_tickets_citation_idx" ON "core"."parking_tickets" USING btree ("citation_number");--> statement-breakpoint
CREATE INDEX "parking_tickets_taken_by_idx" ON "core"."parking_tickets" USING btree ("taken_by_id","created_at");--> statement-breakpoint
CREATE INDEX "parking_tickets_due_idx" ON "core"."parking_tickets" USING btree ("due_date");--> statement-breakpoint
-- The new Parking tickets module: built-in roles that already exist get its default level (shared/modules.ts):
-- Project Manager and Technician edit (take tickets, see their own), Virtual Assistant none. Admins see every ticket.
-- Roles that already have a Parking tickets row keep it.
INSERT INTO "core"."role_permissions" ("role_id", "module", "level")
SELECT r."id", 'parkingtickets', (CASE r."key" WHEN 'virtual_assistant' THEN 'none' ELSE 'edit' END)::"core"."access_level"
FROM "core"."roles" r
WHERE r."key" IN ('project_manager', 'technician', 'virtual_assistant') AND r."is_built_in" AND r."is_admin" = false
  AND NOT EXISTS (SELECT 1 FROM "core"."role_permissions" rp WHERE rp."role_id" = r."id" AND rp."module" = 'parkingtickets');
