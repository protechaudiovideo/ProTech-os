ALTER TABLE "purchasing"."returns" ADD COLUMN "source" text;--> statement-breakpoint
ALTER TABLE "purchasing"."returns" ADD COLUMN "order_line_id" uuid;--> statement-breakpoint
ALTER TABLE "purchasing"."returns" ADD COLUMN "project_item_id" text;--> statement-breakpoint
ALTER TABLE "purchasing"."returns" ADD COLUMN "order_number" text;--> statement-breakpoint
ALTER TABLE "purchasing"."returns" ADD COLUMN "order_date" date;--> statement-breakpoint
ALTER TABLE "purchasing"."returns" ADD COLUMN "po_name" text;--> statement-breakpoint
ALTER TABLE "purchasing"."returns" ADD COLUMN "reason_kind" text;--> statement-breakpoint
ALTER TABLE "purchasing"."returns" ADD COLUMN "preferred_method" text;--> statement-breakpoint
ALTER TABLE "purchasing"."returns" ADD COLUMN "ship_from" jsonb;--> statement-breakpoint
ALTER TABLE "purchasing"."returns" ADD COLUMN "photo_file_ids" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "purchasing"."returns" ADD COLUMN "requested_by_id" uuid;--> statement-breakpoint
ALTER TABLE "purchasing"."returns" ADD COLUMN "requested_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "purchasing"."returns" ADD COLUMN "claimed_by" text;--> statement-breakpoint
ALTER TABLE "purchasing"."returns" ADD COLUMN "claimed_by_name" text;--> statement-breakpoint
ALTER TABLE "purchasing"."returns" ADD COLUMN "claimed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "purchasing"."returns" ADD COLUMN "claim_expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "purchasing"."returns" ADD COLUMN "label_reported_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "purchasing"."returns" ADD COLUMN "label_reported_by_name" text;--> statement-breakpoint
ALTER TABLE "purchasing"."returns" ADD COLUMN "instructions" text;--> statement-breakpoint
ALTER TABLE "purchasing"."returns" ADD COLUMN "carrier" text;--> statement-breakpoint
ALTER TABLE "purchasing"."returns" ADD COLUMN "tracking_number" text;--> statement-breakpoint
ALTER TABLE "purchasing"."returns" ADD COLUMN "package_id" text;--> statement-breakpoint
ALTER TABLE "purchasing"."returns" ADD COLUMN "failure_reason" text;--> statement-breakpoint
ALTER TABLE "purchasing"."returns" ADD COLUMN "failed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "purchasing"."returns" ADD COLUMN "shipped_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "purchasing"."returns" ADD COLUMN "shipped_by_name" text;--> statement-breakpoint
ALTER TABLE "purchasing"."returns" ADD COLUMN "delivered_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "purchasing"."returns" ADD COLUMN "waiting_notified_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "protrack"."packages" ADD COLUMN "is_return" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE INDEX "purchase_returns_order_idx" ON "purchasing"."returns" USING btree ("order_id");--> statement-breakpoint
CREATE INDEX "purchase_returns_package_idx" ON "purchasing"."returns" USING btree ("package_id");--> statement-breakpoint
CREATE UNIQUE INDEX "purchase_returns_line_open_unique" ON "purchasing"."returns" USING btree ("order_line_id") WHERE "purchasing"."returns"."order_line_id" is not null and "purchasing"."returns"."status" in ('requested', 'open', 'label_ready', 'sent', 'refund_pending', 'failed');