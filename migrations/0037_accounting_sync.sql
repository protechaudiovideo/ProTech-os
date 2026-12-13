CREATE TABLE "core"."accounting_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"local_type" text NOT NULL,
	"local_id" text NOT NULL,
	"qbo_type" text NOT NULL,
	"qbo_id" text NOT NULL,
	"sync_token" text,
	"origin" text DEFAULT 'protech' NOT NULL,
	"state" text DEFAULT 'active' NOT NULL,
	"data" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "core"."accounting_records" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"dedupe_key" text NOT NULL,
	"kind" text NOT NULL,
	"direction" text DEFAULT 'out' NOT NULL,
	"invoice_id" text,
	"payment_id" text,
	"customer_id" uuid,
	"job_id" uuid,
	"summary" text NOT NULL,
	"amount_cents" bigint,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" text DEFAULT 'waiting' NOT NULL,
	"waiting_for" text,
	"qbo_type" text,
	"qbo_id" text,
	"request_id" text NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone,
	"detail" text,
	"last_error" text,
	"last_error_at" timestamp with time zone,
	"candidates" jsonb,
	"sent_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "core"."accounting_settings" (
	"id" text PRIMARY KEY NOT NULL,
	"send_enabled" boolean DEFAULT false NOT NULL,
	"config" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"token_alert_at" timestamp with time zone,
	"token_alert_detail" text,
	"inbound_cursor" timestamp with time zone,
	"last_run_at" timestamp with time zone,
	"last_run_detail" text,
	"updated_by_id" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "accounting_links_local_idx" ON "core"."accounting_links" USING btree ("local_type","local_id");--> statement-breakpoint
CREATE INDEX "accounting_links_qbo_idx" ON "core"."accounting_links" USING btree ("qbo_type","qbo_id");--> statement-breakpoint
CREATE UNIQUE INDEX "accounting_records_dedupe_idx" ON "core"."accounting_records" USING btree ("dedupe_key");--> statement-breakpoint
CREATE INDEX "accounting_records_status_idx" ON "core"."accounting_records" USING btree ("status");--> statement-breakpoint
CREATE INDEX "accounting_records_invoice_idx" ON "core"."accounting_records" USING btree ("invoice_id");--> statement-breakpoint
CREATE INDEX "accounting_records_payment_idx" ON "core"."accounting_records" USING btree ("payment_id");