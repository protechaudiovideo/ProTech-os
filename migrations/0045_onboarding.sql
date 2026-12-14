CREATE SCHEMA "onboarding";
--> statement-breakpoint
CREATE TABLE "onboarding"."acknowledgments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"document_version_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"method" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "onboarding"."app_access" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"app_id" uuid NOT NULL,
	"state" text DEFAULT 'not_requested' NOT NULL,
	"granted_role" text,
	"blocked_reason" text,
	"verified_at" timestamp with time zone,
	"verified_by_name" text,
	"verification_method" text,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "onboarding"."app_access_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"access_id" uuid NOT NULL,
	"from_state" text,
	"to_state" text NOT NULL,
	"actor_name" text NOT NULL,
	"method" text NOT NULL,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "onboarding"."apps" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"icon" text DEFAULT 'app-window' NOT NULL,
	"category" text DEFAULT 'Field tools' NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"blocks_first_day" boolean DEFAULT false NOT NULL,
	"technician_visible" boolean DEFAULT true NOT NULL,
	"web_url" text,
	"ios_url" text,
	"android_url" text,
	"admin_setup_url" text,
	"training_url" text,
	"permission_level" text,
	"setup_instructions" text,
	"troubleshooting" text,
	"mfa_notes" text,
	"verification_method" text,
	"admin_notes" text,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "onboarding"."audit_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"actor_id" uuid,
	"actor_name" text NOT NULL,
	"action" text NOT NULL,
	"entity_type" text NOT NULL,
	"entity_id" text,
	"subject_user_id" uuid,
	"reason" text,
	"data" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "onboarding"."content_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"key" text NOT NULL,
	"kind" text NOT NULL,
	"topic" text,
	"in_library" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "onboarding"."content_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"content_item_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"title" text NOT NULL,
	"summary" text,
	"why_it_matters" text,
	"estimated_minutes" integer DEFAULT 5 NOT NULL,
	"blocks" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"pass_mark" integer DEFAULT 80 NOT NULL,
	"rubric" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"steps" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"sources" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"owner_approved" boolean DEFAULT false NOT NULL,
	"reviewed_at" timestamp with time zone,
	"reviewed_by_name" text,
	"change_note" text,
	"published_at" timestamp with time zone,
	"published_by_name" text,
	"retired_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "onboarding"."document_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"document_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"body" text NOT NULL,
	"placeholder" boolean DEFAULT false NOT NULL,
	"published_at" timestamp with time zone,
	"published_by_name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "onboarding"."documents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"key" text NOT NULL,
	"title" text NOT NULL,
	"applies_to" text DEFAULT 'all' NOT NULL,
	"requires_formal_signature" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "onboarding"."enrollments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"template_id" uuid NOT NULL,
	"template_version_id" uuid NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"assigned_by_id" uuid,
	"assigned_by_name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "onboarding"."equipment_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"item_type" text NOT NULL,
	"description" text NOT NULL,
	"reference" text,
	"condition" text DEFAULT 'good' NOT NULL,
	"assigned_on" date NOT NULL,
	"assigned_by_name" text NOT NULL,
	"acknowledged_at" timestamp with time zone,
	"return_status" text DEFAULT 'issued' NOT NULL,
	"returned_on" date,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "onboarding"."help_comments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"help_request_id" uuid NOT NULL,
	"author_id" uuid NOT NULL,
	"author_name" text NOT NULL,
	"body" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "onboarding"."help_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"category" text NOT NULL,
	"related_task_id" uuid,
	"description" text NOT NULL,
	"urgency" text DEFAULT 'normal' NOT NULL,
	"is_private" boolean DEFAULT false NOT NULL,
	"owner_id" uuid,
	"status" text DEFAULT 'open' NOT NULL,
	"resolution" text,
	"idempotency_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "onboarding"."people" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"employment_type" text DEFAULT 'employee' NOT NULL,
	"job_role" text DEFAULT 'Technician' NOT NULL,
	"learning_track" text DEFAULT 'junior' NOT NULL,
	"start_date" date,
	"manager_id" uuid,
	"mentor_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "onboarding"."practical_assessments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"task_id" uuid NOT NULL,
	"trainee_id" uuid NOT NULL,
	"assessor_id" uuid NOT NULL,
	"assessor_name" text NOT NULL,
	"content_version_id" uuid,
	"method" text NOT NULL,
	"result" text NOT NULL,
	"rubric_results" jsonb NOT NULL,
	"comments" text,
	"evidence_url" text,
	"assessed_on" date NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "onb_practical_not_self" CHECK ("onboarding"."practical_assessments"."trainee_id" <> "onboarding"."practical_assessments"."assessor_id")
);
--> statement-breakpoint
CREATE TABLE "onboarding"."questions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"content_version_id" uuid NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"kind" text DEFAULT 'mcq' NOT NULL,
	"scenario" text,
	"prompt" text NOT NULL,
	"options" jsonb NOT NULL,
	"correct_option_ids" jsonb NOT NULL,
	"explanation" text NOT NULL,
	"critical" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE "onboarding"."quiz_attempts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"task_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"content_version_id" uuid NOT NULL,
	"score_percent" integer NOT NULL,
	"passed" boolean NOT NULL,
	"critical_missed" boolean DEFAULT false NOT NULL,
	"idempotency_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "onboarding"."quiz_responses" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"attempt_id" uuid NOT NULL,
	"question_id" uuid NOT NULL,
	"selected_option_ids" jsonb NOT NULL,
	"correct" boolean NOT NULL
);
--> statement-breakpoint
CREATE TABLE "onboarding"."readiness_decisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"level" text NOT NULL,
	"scope" text NOT NULL,
	"restrictions" text,
	"status" text DEFAULT 'active' NOT NULL,
	"is_override" boolean DEFAULT false NOT NULL,
	"override_reason" text,
	"eligibility_snapshot" jsonb NOT NULL,
	"decided_by_id" uuid NOT NULL,
	"decided_by_name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_at" timestamp with time zone,
	"revoked_reason" text,
	CONSTRAINT "onb_readiness_not_self" CHECK ("onboarding"."readiness_decisions"."user_id" <> "onboarding"."readiness_decisions"."decided_by_id")
);
--> statement-breakpoint
CREATE TABLE "onboarding"."settings" (
	"key" text PRIMARY KEY NOT NULL,
	"data" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"seed_version" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "onboarding"."submissions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"task_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"body" text NOT NULL,
	"evidence_url" text,
	"status" text DEFAULT 'submitted' NOT NULL,
	"reviewed_by_name" text,
	"review_note" text,
	"reviewed_at" timestamp with time zone,
	"idempotency_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "onboarding"."tasks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"enrollment_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"item_key" text NOT NULL,
	"phase" text NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"kind" text NOT NULL,
	"title" text NOT NULL,
	"description" text,
	"required" boolean DEFAULT true NOT NULL,
	"actor" text DEFAULT 'trainee' NOT NULL,
	"helper_label" text,
	"content_item_id" uuid,
	"content_version_id" uuid,
	"app_id" uuid,
	"document_id" uuid,
	"prerequisite_keys" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"due_date" date,
	"estimated_minutes" integer,
	"status" text DEFAULT 'not_started' NOT NULL,
	"not_applicable_reason" text,
	"progress_data" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"completion_method" text,
	"completed_by_name" text,
	"superseded_at" timestamp with time zone,
	"superseded_by_task_id" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "onboarding"."team_directory" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"nickname" text,
	"title" text NOT NULL,
	"bio" text,
	"how_to_reach" text,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "onboarding"."template_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"template_version_id" uuid NOT NULL,
	"key" text NOT NULL,
	"phase" text NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"kind" text NOT NULL,
	"title" text NOT NULL,
	"description" text,
	"required" boolean DEFAULT true NOT NULL,
	"content_key" text,
	"app_key" text,
	"document_key" text,
	"due_offset_days" integer,
	"estimated_minutes" integer,
	"prerequisite_keys" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"actor" text DEFAULT 'trainee' NOT NULL,
	"helper_label" text
);
--> statement-breakpoint
CREATE TABLE "onboarding"."template_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"template_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"change_note" text,
	"published_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "onboarding"."templates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"kind" text DEFAULT 'onboarding' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "onboarding"."acknowledgments" ADD CONSTRAINT "acknowledgments_document_version_id_document_versions_id_fk" FOREIGN KEY ("document_version_id") REFERENCES "onboarding"."document_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding"."acknowledgments" ADD CONSTRAINT "acknowledgments_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "core"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding"."app_access" ADD CONSTRAINT "app_access_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "core"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding"."app_access" ADD CONSTRAINT "app_access_app_id_apps_id_fk" FOREIGN KEY ("app_id") REFERENCES "onboarding"."apps"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding"."app_access_events" ADD CONSTRAINT "app_access_events_access_id_app_access_id_fk" FOREIGN KEY ("access_id") REFERENCES "onboarding"."app_access"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding"."content_versions" ADD CONSTRAINT "content_versions_content_item_id_content_items_id_fk" FOREIGN KEY ("content_item_id") REFERENCES "onboarding"."content_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding"."document_versions" ADD CONSTRAINT "document_versions_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "onboarding"."documents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding"."enrollments" ADD CONSTRAINT "enrollments_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "core"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding"."enrollments" ADD CONSTRAINT "enrollments_template_id_templates_id_fk" FOREIGN KEY ("template_id") REFERENCES "onboarding"."templates"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding"."enrollments" ADD CONSTRAINT "enrollments_template_version_id_template_versions_id_fk" FOREIGN KEY ("template_version_id") REFERENCES "onboarding"."template_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding"."equipment_items" ADD CONSTRAINT "equipment_items_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "core"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding"."help_comments" ADD CONSTRAINT "help_comments_help_request_id_help_requests_id_fk" FOREIGN KEY ("help_request_id") REFERENCES "onboarding"."help_requests"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding"."help_requests" ADD CONSTRAINT "help_requests_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "core"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding"."people" ADD CONSTRAINT "people_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "core"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding"."people" ADD CONSTRAINT "people_manager_id_users_id_fk" FOREIGN KEY ("manager_id") REFERENCES "core"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding"."people" ADD CONSTRAINT "people_mentor_id_users_id_fk" FOREIGN KEY ("mentor_id") REFERENCES "core"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding"."practical_assessments" ADD CONSTRAINT "practical_assessments_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "onboarding"."tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding"."questions" ADD CONSTRAINT "questions_content_version_id_content_versions_id_fk" FOREIGN KEY ("content_version_id") REFERENCES "onboarding"."content_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding"."quiz_attempts" ADD CONSTRAINT "quiz_attempts_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "onboarding"."tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding"."quiz_attempts" ADD CONSTRAINT "quiz_attempts_content_version_id_content_versions_id_fk" FOREIGN KEY ("content_version_id") REFERENCES "onboarding"."content_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding"."quiz_responses" ADD CONSTRAINT "quiz_responses_attempt_id_quiz_attempts_id_fk" FOREIGN KEY ("attempt_id") REFERENCES "onboarding"."quiz_attempts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding"."quiz_responses" ADD CONSTRAINT "quiz_responses_question_id_questions_id_fk" FOREIGN KEY ("question_id") REFERENCES "onboarding"."questions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding"."readiness_decisions" ADD CONSTRAINT "readiness_decisions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "core"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding"."submissions" ADD CONSTRAINT "submissions_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "onboarding"."tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding"."tasks" ADD CONSTRAINT "tasks_enrollment_id_enrollments_id_fk" FOREIGN KEY ("enrollment_id") REFERENCES "onboarding"."enrollments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding"."tasks" ADD CONSTRAINT "tasks_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "core"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding"."template_items" ADD CONSTRAINT "template_items_template_version_id_template_versions_id_fk" FOREIGN KEY ("template_version_id") REFERENCES "onboarding"."template_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding"."template_versions" ADD CONSTRAINT "template_versions_template_id_templates_id_fk" FOREIGN KEY ("template_id") REFERENCES "onboarding"."templates"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "onb_ack_version_user_idx" ON "onboarding"."acknowledgments" USING btree ("document_version_id","user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "onb_app_access_user_app_idx" ON "onboarding"."app_access" USING btree ("user_id","app_id");--> statement-breakpoint
CREATE INDEX "onb_app_access_events_access_idx" ON "onboarding"."app_access_events" USING btree ("access_id");--> statement-breakpoint
CREATE UNIQUE INDEX "onb_apps_key_idx" ON "onboarding"."apps" USING btree ("key");--> statement-breakpoint
CREATE INDEX "onb_audit_created_idx" ON "onboarding"."audit_events" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "onb_audit_subject_idx" ON "onboarding"."audit_events" USING btree ("subject_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "onb_content_items_key_idx" ON "onboarding"."content_items" USING btree ("key");--> statement-breakpoint
CREATE UNIQUE INDEX "onb_content_versions_item_version_idx" ON "onboarding"."content_versions" USING btree ("content_item_id","version");--> statement-breakpoint
CREATE UNIQUE INDEX "onb_content_versions_one_published_idx" ON "onboarding"."content_versions" USING btree ("content_item_id") WHERE status = 'published';--> statement-breakpoint
CREATE UNIQUE INDEX "onb_document_versions_doc_version_idx" ON "onboarding"."document_versions" USING btree ("document_id","version");--> statement-breakpoint
CREATE UNIQUE INDEX "onb_document_versions_one_published_idx" ON "onboarding"."document_versions" USING btree ("document_id") WHERE status = 'published';--> statement-breakpoint
CREATE UNIQUE INDEX "onb_documents_key_idx" ON "onboarding"."documents" USING btree ("key");--> statement-breakpoint
CREATE UNIQUE INDEX "onb_enrollments_user_template_idx" ON "onboarding"."enrollments" USING btree ("user_id","template_id");--> statement-breakpoint
CREATE INDEX "onb_equipment_user_idx" ON "onboarding"."equipment_items" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "onb_help_requests_idem_idx" ON "onboarding"."help_requests" USING btree ("user_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "onb_people_manager_idx" ON "onboarding"."people" USING btree ("manager_id");--> statement-breakpoint
CREATE INDEX "onb_people_mentor_idx" ON "onboarding"."people" USING btree ("mentor_id");--> statement-breakpoint
CREATE INDEX "onb_practical_task_idx" ON "onboarding"."practical_assessments" USING btree ("task_id");--> statement-breakpoint
CREATE INDEX "onb_questions_version_idx" ON "onboarding"."questions" USING btree ("content_version_id");--> statement-breakpoint
CREATE UNIQUE INDEX "onb_quiz_attempts_idem_idx" ON "onboarding"."quiz_attempts" USING btree ("user_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "onb_quiz_attempts_task_idx" ON "onboarding"."quiz_attempts" USING btree ("task_id");--> statement-breakpoint
CREATE INDEX "onb_readiness_user_idx" ON "onboarding"."readiness_decisions" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "onb_submissions_idem_idx" ON "onboarding"."submissions" USING btree ("user_id","idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX "onb_tasks_live_item_idx" ON "onboarding"."tasks" USING btree ("enrollment_id","item_key") WHERE superseded_at is null;--> statement-breakpoint
CREATE INDEX "onb_tasks_user_idx" ON "onboarding"."tasks" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "onb_tasks_content_version_idx" ON "onboarding"."tasks" USING btree ("content_version_id");--> statement-breakpoint
CREATE UNIQUE INDEX "onb_team_name_idx" ON "onboarding"."team_directory" USING btree ("name");--> statement-breakpoint
CREATE UNIQUE INDEX "onb_template_items_version_key_idx" ON "onboarding"."template_items" USING btree ("template_version_id","key");--> statement-breakpoint
CREATE UNIQUE INDEX "onb_template_versions_tpl_version_idx" ON "onboarding"."template_versions" USING btree ("template_id","version");--> statement-breakpoint
CREATE UNIQUE INDEX "onb_template_versions_one_published_idx" ON "onboarding"."template_versions" USING btree ("template_id") WHERE status = 'published';--> statement-breakpoint
CREATE UNIQUE INDEX "onb_templates_key_idx" ON "onboarding"."templates" USING btree ("key");--> statement-breakpoint
-- The new Onboarding module (Launchpad, D-49): built-in roles that already exist get its default level
-- (shared/modules.ts): Technician view (their own training), Project Manager manage (everyone: paths, readiness,
-- content), Virtual Assistant none. Mentors get edit through a per-user override. Roles that already have an
-- Onboarding row keep it.
INSERT INTO "core"."role_permissions" ("role_id", "module", "level")
SELECT r."id", 'onboarding', (CASE r."key" WHEN 'technician' THEN 'view' WHEN 'project_manager' THEN 'manage' ELSE 'none' END)::"core"."access_level"
FROM "core"."roles" r
WHERE r."key" IN ('project_manager', 'technician', 'virtual_assistant') AND r."is_built_in" AND r."is_admin" = false
  AND NOT EXISTS (SELECT 1 FROM "core"."role_permissions" rp WHERE rp."role_id" = r."id" AND rp."module" = 'onboarding');
--> statement-breakpoint
-- The onboarding audit trail is append-only at the database level (Launchpad decision 15), not by convention:
-- UPDATE and DELETE are refused row by row. TRUNCATE is refused too, unless the transaction set
-- onboarding.allow_truncate = 'on' (only the test reset does that).
CREATE OR REPLACE FUNCTION "onboarding"."audit_events_immutable"() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'TRUNCATE' AND current_setting('onboarding.allow_truncate', true) = 'on' THEN
    RETURN NULL;
  END IF;
  RAISE EXCEPTION 'onboarding.audit_events is append-only';
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER "audit_events_no_update" BEFORE UPDATE OR DELETE ON "onboarding"."audit_events"
  FOR EACH ROW EXECUTE FUNCTION "onboarding"."audit_events_immutable"();
--> statement-breakpoint
CREATE TRIGGER "audit_events_no_truncate" BEFORE TRUNCATE ON "onboarding"."audit_events"
  FOR EACH STATEMENT EXECUTE FUNCTION "onboarding"."audit_events_immutable"();
