CREATE TABLE "core"."match_reviews" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"source" text NOT NULL,
	"source_ref" text NOT NULL,
	"label" text NOT NULL,
	"reason" text NOT NULL,
	"details" jsonb,
	"payload" jsonb,
	"status" text DEFAULT 'pending' NOT NULL,
	"resolved_customer_id" uuid,
	"resolved_by_id" uuid,
	"resolved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "core"."products" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"dtools_id" text,
	"name" text NOT NULL,
	"brand" text,
	"model" text,
	"part_number" text,
	"short_description" text,
	"description" text,
	"category" text,
	"supplier" text,
	"system" text,
	"sell_unit" text,
	"msrp_cents" bigint,
	"unit_cost_cents" bigint,
	"unit_price_cents" bigint,
	"is_taxable" boolean,
	"is_stock_item" boolean,
	"is_client_supplied" boolean,
	"is_discontinued" boolean,
	"is_active" boolean DEFAULT true NOT NULL,
	"upc" text,
	"image_url" text,
	"dtools_modified_at" timestamp with time zone,
	"dtools_synced_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "products_dtools_id_unique" UNIQUE("dtools_id")
);
--> statement-breakpoint
CREATE TABLE "core"."sync_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"source" text NOT NULL,
	"trigger" text NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"status" text DEFAULT 'running' NOT NULL,
	"counts" jsonb,
	"error" text,
	"started_by_id" uuid
);
--> statement-breakpoint
ALTER TABLE "core"."contacts" ADD COLUMN "mobile" text;--> statement-breakpoint
ALTER TABLE "core"."contacts" ADD COLUMN "notes" text;--> statement-breakpoint
ALTER TABLE "core"."contacts" ADD COLUMN "dtools_id" text;--> statement-breakpoint
ALTER TABLE "core"."customers" ADD COLUMN "secondary_email" text;--> statement-breakpoint
ALTER TABLE "core"."customers" ADD COLUMN "mobile" text;--> statement-breakpoint
ALTER TABLE "core"."customers" ADD COLUMN "website" text;--> statement-breakpoint
ALTER TABLE "core"."customers" ADD COLUMN "number" text;--> statement-breakpoint
ALTER TABLE "core"."customers" ADD COLUMN "is_active" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "core"."customers" ADD COLUMN "dtools_modified_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "core"."customers" ADD COLUMN "dtools_synced_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "core"."leads" ADD COLUMN "notes" text;--> statement-breakpoint
ALTER TABLE "core"."leads" ADD COLUMN "status" text DEFAULT 'open' NOT NULL;--> statement-breakpoint
ALTER TABLE "core"."leads" ADD COLUMN "stage_changed_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "core"."projects" ADD COLUMN "dtools_stage" text;--> statement-breakpoint
ALTER TABLE "core"."projects" ADD COLUMN "dtools_stage_group" text;--> statement-breakpoint
ALTER TABLE "core"."projects" ADD COLUMN "price_cents" bigint;--> statement-breakpoint
ALTER TABLE "core"."projects" ADD COLUMN "project_manager" text;--> statement-breakpoint
ALTER TABLE "core"."projects" ADD COLUMN "completed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "core"."projects" ADD COLUMN "dtools_created_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "core"."projects" ADD COLUMN "dtools_modified_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "core"."properties" ADD COLUMN "country" text;--> statement-breakpoint
ALTER TABLE "core"."properties" ADD COLUMN "is_billing" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "core"."properties" ADD COLUMN "dtools_key" text;--> statement-breakpoint
ALTER TABLE "core"."match_reviews" ADD CONSTRAINT "match_reviews_resolved_customer_id_customers_id_fk" FOREIGN KEY ("resolved_customer_id") REFERENCES "core"."customers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "match_reviews_source_idx" ON "core"."match_reviews" USING btree ("source","source_ref");--> statement-breakpoint
CREATE INDEX "match_reviews_status_idx" ON "core"."match_reviews" USING btree ("status");--> statement-breakpoint
CREATE INDEX "products_search_idx" ON "core"."products" USING btree (lower(coalesce("brand", '') || ' ' || coalesce("model", '') || ' ' || "name"));--> statement-breakpoint
CREATE INDEX "products_part_idx" ON "core"."products" USING btree (lower("part_number"));--> statement-breakpoint
CREATE UNIQUE INDEX "contacts_dtools_idx" ON "core"."contacts" USING btree ("customer_id","dtools_id");--> statement-breakpoint
CREATE UNIQUE INDEX "properties_dtools_idx" ON "core"."properties" USING btree ("customer_id","dtools_key");