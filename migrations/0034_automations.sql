CREATE TABLE "core"."automation_firings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"rule" text NOT NULL,
	"dedupe_key" text NOT NULL,
	"job_id" uuid,
	"job_name" text,
	"status" text NOT NULL,
	"summary" text DEFAULT '' NOT NULL,
	"detail" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"payload" jsonb,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_attempt_at" timestamp with time zone,
	"sent_at" timestamp with time zone,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "core"."automation_rules" (
	"key" text PRIMARY KEY NOT NULL,
	"enabled" boolean,
	"updated_by_id" uuid,
	"updated_by_name" text,
	"updated_at" timestamp with time zone,
	"last_run_at" timestamp with time zone,
	"last_run_summary" text
);
--> statement-breakpoint
ALTER TABLE "core"."automation_firings" ADD CONSTRAINT "automation_firings_job_id_projects_id_fk" FOREIGN KEY ("job_id") REFERENCES "core"."projects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "automation_firings_rule_key_idx" ON "core"."automation_firings" USING btree ("rule","dedupe_key");--> statement-breakpoint
CREATE INDEX "automation_firings_rule_created_idx" ON "core"."automation_firings" USING btree ("rule","created_at");--> statement-breakpoint
CREATE INDEX "automation_firings_status_idx" ON "core"."automation_firings" USING btree ("status");--> statement-breakpoint
CREATE INDEX "automation_firings_job_idx" ON "core"."automation_firings" USING btree ("job_id");