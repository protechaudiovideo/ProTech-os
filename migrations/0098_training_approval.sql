-- Preserve all earlier review flags, attributed names and dates. The old flag alone was
-- set by managers and is not evidence of an explicit owner decision.
ALTER TABLE "onboarding"."content_versions"
  ADD COLUMN "owner_approved_at" timestamptz,
  ADD COLUMN "owner_approved_by_id" uuid,
  ADD COLUMN "owner_approved_by_name" text,
  ADD CONSTRAINT "onb_owner_review_evidence" CHECK (
    (owner_approved_at IS NULL AND owner_approved_by_id IS NULL AND owner_approved_by_name IS NULL)
    OR (reviewed_at IS NOT NULL AND owner_approved_at IS NOT NULL
        AND owner_approved_by_id IS NOT NULL AND owner_approved_by_name IS NOT NULL)
  );
--> statement-breakpoint
-- Only the latest reference decision. The immutable audit keeps past decisions.
-- No handbook content or provider credentials are stored here.
CREATE TABLE "onboarding"."procedure_decisions" (
  "topic" text PRIMARY KEY,
  "decision_id" uuid NOT NULL DEFAULT gen_random_uuid(),
  "revision" text NOT NULL,
  "approved" boolean NOT NULL,
  "actor_id" uuid NOT NULL,
  "decided_at" timestamptz NOT NULL DEFAULT now()
);
