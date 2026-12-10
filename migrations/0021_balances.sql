CREATE SCHEMA "balances";
--> statement-breakpoint
CREATE TABLE "balances"."balance_history" (
	"key" text PRIMARY KEY NOT NULL,
	"display_name" text NOT NULL,
	"value_cents" integer,
	"observed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "balances"."payments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"site_id" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"invoice_numbers" jsonb NOT NULL,
	"total_cents" integer NOT NULL,
	"dry_run" boolean NOT NULL,
	"status" text DEFAULT 'running' NOT NULL,
	"submitted" boolean DEFAULT false NOT NULL,
	"result" jsonb,
	"card_label" text,
	"over_limit_confirmed" boolean DEFAULT false NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"cleared_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "balances"."runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"site_id" text NOT NULL,
	"trigger" text NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"outcome" text DEFAULT 'running' NOT NULL,
	"reason" text,
	"message" text,
	"step" text,
	"diagnostic" jsonb,
	"used_saved_session" boolean DEFAULT false NOT NULL,
	"logged_in" boolean DEFAULT false NOT NULL,
	"duration_ms" integer,
	"started_by" uuid
);
--> statement-breakpoint
CREATE TABLE "balances"."sites" (
	"id" text PRIMARY KEY NOT NULL,
	"data" jsonb,
	"fetched_at" timestamp with time zone,
	"last_status" text,
	"last_reason" text,
	"last_message" text,
	"last_run_id" uuid,
	"last_attempt_at" timestamp with time zone,
	"last_scheduled_at" timestamp with time zone,
	"next_due_at" timestamp with time zone,
	"retries_in_slot" integer DEFAULT 0 NOT NULL,
	"queued_at" timestamp with time zone,
	"locked_until" timestamp with time zone,
	"locked_by" text,
	"lock_kind" text,
	"lock_started_at" timestamp with time zone,
	"login_day" text,
	"login_attempts" integer DEFAULT 0 NOT NULL,
	"failed_logins" integer DEFAULT 0 NOT NULL,
	"hold" text,
	"hold_until" timestamp with time zone,
	"hold_credentials" text,
	"session_sealed" text,
	"session_saved_at" timestamp with time zone,
	"session_version" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "balances"."state" (
	"key" text PRIMARY KEY NOT NULL,
	"value" jsonb,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "balances"."payments" ADD CONSTRAINT "payments_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "core"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "balances"."runs" ADD CONSTRAINT "runs_started_by_users_id_fk" FOREIGN KEY ("started_by") REFERENCES "core"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_balance_payments_site" ON "balances"."payments" USING btree ("site_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_balance_payments_running" ON "balances"."payments" USING btree ("idempotency_key") WHERE status = 'running' and dry_run = false;--> statement-breakpoint
CREATE INDEX "idx_balance_runs_site" ON "balances"."runs" USING btree ("site_id","started_at");