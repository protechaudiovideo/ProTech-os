CREATE TABLE "core"."oauth_states" (
	"state_hash" text PRIMARY KEY NOT NULL,
	"code_verifier" text NOT NULL,
	"nonce" text NOT NULL,
	"redirect_uri" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "core"."users" ADD COLUMN "google_sub" text;--> statement-breakpoint
ALTER TABLE "core"."users" ADD CONSTRAINT "users_google_sub_unique" UNIQUE("google_sub");