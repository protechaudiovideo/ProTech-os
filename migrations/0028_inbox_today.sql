CREATE TABLE "core"."inbox_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"type" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"dedupe_key" text NOT NULL,
	"customer_id" uuid,
	"core_project_id" uuid,
	"client_label" text,
	"title" text NOT NULL,
	"body" text,
	"options" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"evidence_url" text,
	"source" text DEFAULT 'person' NOT NULL,
	"handler" text,
	"data" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"older" boolean DEFAULT false NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_by_id" uuid,
	"created_by_kind" text DEFAULT 'system' NOT NULL,
	"created_by_label" text,
	"answer" text,
	"answered_by_id" uuid,
	"answered_by_label" text,
	"answered_at" timestamp with time zone,
	"remind_at" timestamp with time zone,
	"reminders_sent" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "inbox_items_dedupe_key_unique" UNIQUE("dedupe_key")
);
--> statement-breakpoint
CREATE TABLE "core"."notification_preferences" (
	"user_id" uuid NOT NULL,
	"category" text NOT NULL,
	"in_app" boolean DEFAULT true NOT NULL,
	"push" boolean,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notification_preferences_user_id_category_pk" PRIMARY KEY("user_id","category")
);
--> statement-breakpoint
ALTER TABLE "core"."inbox_items" ADD CONSTRAINT "inbox_items_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "core"."customers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."inbox_items" ADD CONSTRAINT "inbox_items_core_project_id_projects_id_fk" FOREIGN KEY ("core_project_id") REFERENCES "core"."projects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."notification_preferences" ADD CONSTRAINT "notification_preferences_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "core"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "inbox_items_status_idx" ON "core"."inbox_items" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "inbox_items_customer_idx" ON "core"."inbox_items" USING btree ("customer_id");--> statement-breakpoint
CREATE INDEX "inbox_items_job_idx" ON "core"."inbox_items" USING btree ("core_project_id");