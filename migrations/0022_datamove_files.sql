CREATE TABLE "datamove"."file_chunks" (
	"code_id" integer NOT NULL,
	"path" text NOT NULL,
	"idx" integer NOT NULL,
	"sha256" text NOT NULL,
	"data" "bytea" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "file_chunks_code_id_path_idx_pk" PRIMARY KEY("code_id","path","idx")
);
--> statement-breakpoint
CREATE TABLE "datamove"."file_codes" (
	"id" serial PRIMARY KEY NOT NULL,
	"app" text NOT NULL,
	"code_hash" text NOT NULL,
	"hint" text NOT NULL,
	"environment" text NOT NULL,
	"created_by_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"revoked_by_id" uuid,
	"script_fetched_at" timestamp with time zone,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"manifest" jsonb,
	"not_moved" jsonb,
	"result" jsonb,
	"rejected" integer DEFAULT 0 NOT NULL,
	"rejections" jsonb DEFAULT '[]'::jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "datamove"."files" (
	"app" text NOT NULL,
	"path" text NOT NULL,
	"size" integer NOT NULL,
	"sha256" text NOT NULL,
	"storage_key" text NOT NULL,
	"code_id" integer,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "files_app_path_pk" PRIMARY KEY("app","path")
);
--> statement-breakpoint
ALTER TABLE "datamove"."file_chunks" ADD CONSTRAINT "file_chunks_code_id_file_codes_id_fk" FOREIGN KEY ("code_id") REFERENCES "datamove"."file_codes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "datamove"."file_codes" ADD CONSTRAINT "file_codes_created_by_id_users_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "core"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "datamove"."file_codes" ADD CONSTRAINT "file_codes_revoked_by_id_users_id_fk" FOREIGN KEY ("revoked_by_id") REFERENCES "core"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "datamove"."files" ADD CONSTRAINT "files_code_id_file_codes_id_fk" FOREIGN KEY ("code_id") REFERENCES "datamove"."file_codes"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "file_codes_hash_idx" ON "datamove"."file_codes" USING btree ("code_hash");--> statement-breakpoint
CREATE INDEX "file_codes_app_idx" ON "datamove"."file_codes" USING btree ("app","id");--> statement-breakpoint
CREATE UNIQUE INDEX "files_storage_key_idx" ON "datamove"."files" USING btree ("storage_key");