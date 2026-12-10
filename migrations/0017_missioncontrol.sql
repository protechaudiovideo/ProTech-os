CREATE SCHEMA "missioncontrol";
--> statement-breakpoint
CREATE TABLE "missioncontrol"."answer_attempts" (
	"id" serial PRIMARY KEY NOT NULL,
	"question_id" text NOT NULL,
	"client" text NOT NULL,
	"name" text NOT NULL,
	"answer" text NOT NULL,
	"text" text NOT NULL,
	"attempt_no" integer NOT NULL,
	"status" text NOT NULL,
	"http_status" integer,
	"error" text,
	"payload" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "attempt_status" CHECK ("missioncontrol"."answer_attempts"."status" in ('sent', 'failed', 'pending', 'held'))
);
--> statement-breakpoint
CREATE TABLE "missioncontrol"."answered" (
	"question_id" text PRIMARY KEY NOT NULL,
	"answer" text NOT NULL,
	"answered_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "missioncontrol"."device_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"link_hash" text NOT NULL,
	"link_expires_at" timestamp with time zone NOT NULL,
	"redeemed_at" timestamp with time zone,
	"session_hash" text,
	"session_expires_at" timestamp with time zone,
	"session_renewed_at" timestamp with time zone,
	"last_used_at" timestamp with time zone,
	"user_agent" text,
	"revoked_at" timestamp with time zone,
	"created_by_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "device_links_link_hash_unique" UNIQUE("link_hash"),
	CONSTRAINT "device_links_session_hash_unique" UNIQUE("session_hash")
);
--> statement-breakpoint
CREATE TABLE "missioncontrol"."questions" (
	"id" serial PRIMARY KEY NOT NULL,
	"question_id" text NOT NULL,
	"section" text NOT NULL,
	"client" text NOT NULL,
	"name" text NOT NULL,
	"q" text NOT NULL,
	"opts" jsonb NOT NULL,
	"sort_order" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "questions_question_id_unique" UNIQUE("question_id"),
	CONSTRAINT "questions_section" CHECK ("missioncontrol"."questions"."section" in ('open', 'older'))
);
--> statement-breakpoint
CREATE TABLE "missioncontrol"."sending" (
	"question_id" text PRIMARY KEY NOT NULL,
	"claimed_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "missioncontrol"."state" (
	"key" text PRIMARY KEY NOT NULL,
	"at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "missioncontrol"."tasks" (
	"id" text PRIMARY KEY NOT NULL,
	"title" text NOT NULL,
	"client" text,
	"priority" integer NOT NULL,
	"due" timestamp with time zone,
	"note" text,
	"sort_order" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now(),
	CONSTRAINT "tasks_priority_range" CHECK ("missioncontrol"."tasks"."priority" BETWEEN 1 AND 99)
);
--> statement-breakpoint
CREATE INDEX "attempt_question_idx" ON "missioncontrol"."answer_attempts" USING btree ("question_id","id");--> statement-breakpoint
CREATE INDEX "attempt_held_idx" ON "missioncontrol"."answer_attempts" USING btree ("id") WHERE "missioncontrol"."answer_attempts"."status" = 'held';--> statement-breakpoint
CREATE INDEX "device_links_created_idx" ON "missioncontrol"."device_links" USING btree ("created_at");