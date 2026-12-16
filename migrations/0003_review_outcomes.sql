ALTER TABLE "core"."customers" ADD COLUMN "merged_into_id" uuid;--> statement-breakpoint
ALTER TABLE "core"."customers" ADD COLUMN "removed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "core"."match_reviews" ADD COLUMN "outcome" text;