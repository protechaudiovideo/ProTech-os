CREATE TABLE "datamove"."dtools_cutover" (
	"id" text PRIMARY KEY NOT NULL,
	"active" boolean DEFAULT false NOT NULL,
	"cut_at" timestamp with time zone,
	"cut_by_id" uuid,
	"cut_by_name" text,
	"undone_at" timestamp with time zone,
	"undone_by_id" uuid,
	"undone_by_name" text,
	"previous" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "datamove"."dtools_records" (
	"id" serial PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"dtools_id" text NOT NULL,
	"label" text DEFAULT '' NOT NULL,
	"local_id" text,
	"local_rev" text,
	"dtools_modified_at" timestamp with time zone,
	"status" text NOT NULL,
	"note" text,
	"review" jsonb,
	"raw" jsonb,
	"first_run_id" integer,
	"last_run_id" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "datamove"."dtools_runs" (
	"id" serial PRIMARY KEY NOT NULL,
	"mode" text NOT NULL,
	"status" text DEFAULT 'running' NOT NULL,
	"step" text,
	"cursor" jsonb DEFAULT '{}'::jsonb NOT NULL,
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
ALTER TABLE "core"."products" ADD COLUMN "labor_hours" double precision;--> statement-breakpoint
ALTER TABLE "core"."products" ADD COLUMN "edited_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "core"."products" ADD COLUMN "edited_by_id" uuid;--> statement-breakpoint
ALTER TABLE "datamove"."dtools_cutover" ADD CONSTRAINT "dtools_cutover_cut_by_id_users_id_fk" FOREIGN KEY ("cut_by_id") REFERENCES "core"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "datamove"."dtools_cutover" ADD CONSTRAINT "dtools_cutover_undone_by_id_users_id_fk" FOREIGN KEY ("undone_by_id") REFERENCES "core"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "datamove"."dtools_runs" ADD CONSTRAINT "dtools_runs_started_by_id_users_id_fk" FOREIGN KEY ("started_by_id") REFERENCES "core"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "dtools_records_kind_id_idx" ON "datamove"."dtools_records" USING btree ("kind","dtools_id");--> statement-breakpoint
CREATE INDEX "dtools_records_review_idx" ON "datamove"."dtools_records" USING btree ("status") WHERE status = 'needs_review';--> statement-breakpoint
CREATE INDEX "dtools_runs_started_idx" ON "datamove"."dtools_runs" USING btree ("started_at");--> statement-breakpoint
-- Proposals (plain SQL in the `proposals` schema, like 0006/0030): opportunities and quotes brought over from D-Tools
-- carry their D-Tools id (one record each, so the move-out can run again) and source 'dtools'. An imported quote is
-- read-only history (the save path refuses it); "Revise" makes a new ProTech OS version. Catalog products used by
-- Proposals link to the one ProTech OS catalog (core.products).
ALTER TABLE proposals.opportunities ADD COLUMN source TEXT NOT NULL DEFAULT '';--> statement-breakpoint
ALTER TABLE proposals.opportunities ADD COLUMN dtools_id TEXT;--> statement-breakpoint
CREATE UNIQUE INDEX opportunities_dtools ON proposals.opportunities(tenant_id, dtools_id) WHERE dtools_id IS NOT NULL;--> statement-breakpoint
ALTER TABLE proposals.quotes ADD COLUMN source TEXT NOT NULL DEFAULT '';--> statement-breakpoint
ALTER TABLE proposals.quotes ADD COLUMN dtools_id TEXT;--> statement-breakpoint
CREATE UNIQUE INDEX quotes_dtools ON proposals.quotes(tenant_id, dtools_id) WHERE dtools_id IS NOT NULL;--> statement-breakpoint
ALTER TABLE proposals.products ADD COLUMN core_product_id uuid REFERENCES core.products(id) ON DELETE SET NULL;--> statement-breakpoint
CREATE UNIQUE INDEX products_core_product ON proposals.products(tenant_id, core_product_id) WHERE core_product_id IS NOT NULL;
