CREATE TABLE "core"."google_calendar_connection" (
	"id" text PRIMARY KEY NOT NULL,
	"google_email" text NOT NULL,
	"sealed_tokens" text NOT NULL,
	"scopes" text,
	"calendar_ids" text[] DEFAULT '{}'::text[] NOT NULL,
	"default_calendar_id" text,
	"calendars" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"connected_by_id" uuid,
	"connected_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_sync_at" timestamp with time zone,
	"last_error" text,
	"last_error_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "core"."oauth_states" ADD COLUMN "purpose" text DEFAULT 'login' NOT NULL;--> statement-breakpoint
ALTER TABLE "core"."oauth_states" ADD COLUMN "user_id" uuid;--> statement-breakpoint
ALTER TABLE "core"."google_calendar_connection" ADD CONSTRAINT "google_calendar_connection_connected_by_id_users_id_fk" FOREIGN KEY ("connected_by_id") REFERENCES "core"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."oauth_states" ADD CONSTRAINT "oauth_states_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "core"."users"("id") ON DELETE cascade ON UPDATE no action;