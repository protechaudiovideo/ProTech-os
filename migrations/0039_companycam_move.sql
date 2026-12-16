CREATE TABLE "datamove"."companycam_connection" (
	"id" text PRIMARY KEY NOT NULL,
	"sealed_token" text,
	"hint" text,
	"company_id" text,
	"company_name" text,
	"user_name" text,
	"checked_at" timestamp with time zone,
	"connected_by_id" uuid,
	"connected_by_name" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "datamove"."companycam_photos" (
	"id" serial PRIMARY KEY NOT NULL,
	"cc_id" text NOT NULL,
	"cc_project_id" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"photo_id" text,
	"bytes" bigint DEFAULT 0 NOT NULL,
	"tags" text[] DEFAULT '{}'::text[] NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"next_attempt_at" timestamp with time zone,
	"md5_ok" boolean,
	"last_run_id" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "datamove"."companycam_projects" (
	"id" serial PRIMARY KEY NOT NULL,
	"cc_id" text NOT NULL,
	"name" text DEFAULT '' NOT NULL,
	"address" jsonb,
	"contact" jsonb,
	"archived" boolean DEFAULT false NOT NULL,
	"cc_updated_at" timestamp with time zone,
	"decision" text DEFAULT 'needs_review' NOT NULL,
	"method" text,
	"customer_id" uuid,
	"job_id" uuid,
	"candidates" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"note" text,
	"resolved_by_name" text,
	"resolved_at" timestamp with time zone,
	"cc_photo_count" integer,
	"import_state" text DEFAULT 'pending' NOT NULL,
	"photo_cursor" text,
	"pages_done" integer DEFAULT 0 NOT NULL,
	"photos_seen" integer DEFAULT 0 NOT NULL,
	"verify_state" text,
	"verify_cursor" text,
	"verify_seen" integer DEFAULT 0 NOT NULL,
	"verified_cc_count" integer,
	"verified_local_count" integer,
	"verified_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "datamove"."companycam_runs" (
	"id" serial PRIMARY KEY NOT NULL,
	"mode" text NOT NULL,
	"status" text DEFAULT 'running' NOT NULL,
	"phase" text,
	"cursor" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"state" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"options" jsonb DEFAULT '{"concurrency":6,"comments":true}'::jsonb NOT NULL,
	"counts" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"report" jsonb,
	"error" text,
	"ticks" integer DEFAULT 0 NOT NULL,
	"started_by_id" uuid,
	"started_by_name" text,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "datamove"."companycam_connection" ADD CONSTRAINT "companycam_connection_connected_by_id_users_id_fk" FOREIGN KEY ("connected_by_id") REFERENCES "core"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "datamove"."companycam_projects" ADD CONSTRAINT "companycam_projects_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "core"."customers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "datamove"."companycam_projects" ADD CONSTRAINT "companycam_projects_job_id_projects_id_fk" FOREIGN KEY ("job_id") REFERENCES "core"."projects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "datamove"."companycam_runs" ADD CONSTRAINT "companycam_runs_started_by_id_users_id_fk" FOREIGN KEY ("started_by_id") REFERENCES "core"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "companycam_photos_cc_idx" ON "datamove"."companycam_photos" USING btree ("cc_id");--> statement-breakpoint
CREATE INDEX "companycam_photos_project_idx" ON "datamove"."companycam_photos" USING btree ("cc_project_id","status");--> statement-breakpoint
CREATE INDEX "companycam_photos_failed_idx" ON "datamove"."companycam_photos" USING btree ("status") WHERE status = 'failed';--> statement-breakpoint
CREATE UNIQUE INDEX "companycam_projects_cc_idx" ON "datamove"."companycam_projects" USING btree ("cc_id");--> statement-breakpoint
CREATE INDEX "companycam_projects_decision_idx" ON "datamove"."companycam_projects" USING btree ("decision");--> statement-breakpoint
CREATE INDEX "companycam_runs_started_idx" ON "datamove"."companycam_runs" USING btree ("started_at");