CREATE TABLE "core"."client_documents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"ref_id" text NOT NULL,
	"change_order_id" uuid,
	"job_id" uuid NOT NULL,
	"customer_id" uuid,
	"title" text NOT NULL,
	"first_sent_at" timestamp with time zone,
	"last_sent_at" timestamp with time zone,
	"sent_by_id" uuid,
	"first_viewed_at" timestamp with time zone,
	"last_viewed_at" timestamp with time zone,
	"view_count" integer DEFAULT 0 NOT NULL,
	"reminders_sent" integer DEFAULT 0 NOT NULL,
	"last_reminder_at" timestamp with time zone,
	"sign_document_id" uuid,
	"signed_at" timestamp with time zone,
	"signer_name" text,
	"accepted_at" timestamp with time zone,
	"accepted_total_cents" bigint,
	"declined_at" timestamp with time zone,
	"decline_reason" text,
	"invoice_id" text,
	"paid_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "core"."client_portal_invoices" (
	"invoice_id" text PRIMARY KEY NOT NULL,
	"number" text NOT NULL,
	"kind" text NOT NULL,
	"job_id" uuid,
	"customer_id" uuid,
	"amount_cents" bigint NOT NULL,
	"paid_cents" bigint DEFAULT 0 NOT NULL,
	"due_date" text,
	"issued_at" timestamp with time zone NOT NULL,
	"milestone_id" text,
	"change_order_id" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "core"."client_portal_payments" (
	"payment_id" text PRIMARY KEY NOT NULL,
	"invoice_id" text,
	"job_id" uuid,
	"customer_id" uuid,
	"amount_cents" bigint NOT NULL,
	"method" text NOT NULL,
	"status" text NOT NULL,
	"received_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "core"."client_portal_settings" (
	"id" text PRIMARY KEY NOT NULL,
	"email_enabled" boolean DEFAULT false NOT NULL,
	"sms_enabled" boolean DEFAULT false NOT NULL,
	"from_email" text DEFAULT '' NOT NULL,
	"from_name" text DEFAULT 'ProTech Audio & Video' NOT NULL,
	"reply_to" text DEFAULT '' NOT NULL,
	"remind_after_days" integer,
	"remind_max" integer DEFAULT 2 NOT NULL,
	"proposal_message" text DEFAULT '' NOT NULL,
	"change_order_message" text DEFAULT '' NOT NULL,
	"updated_by_id" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "core"."client_portals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"job_id" uuid NOT NULL,
	"customer_id" uuid,
	"token_hash" text NOT NULL,
	"token_sealed" text NOT NULL,
	"created_by_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_at" timestamp with time zone,
	"last_viewed_at" timestamp with time zone,
	"view_count" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "client_portals_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "core"."client_sends" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"document_id" uuid NOT NULL,
	"job_id" uuid NOT NULL,
	"channel" text NOT NULL,
	"recipient" text,
	"subject" text,
	"body" text,
	"status" text NOT NULL,
	"detail" text,
	"provider_id" text,
	"reminder" boolean DEFAULT false NOT NULL,
	"sent_by_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "core"."client_documents" ADD CONSTRAINT "client_documents_change_order_id_change_orders_id_fk" FOREIGN KEY ("change_order_id") REFERENCES "core"."change_orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."client_documents" ADD CONSTRAINT "client_documents_job_id_projects_id_fk" FOREIGN KEY ("job_id") REFERENCES "core"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."client_documents" ADD CONSTRAINT "client_documents_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "core"."customers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."client_portals" ADD CONSTRAINT "client_portals_job_id_projects_id_fk" FOREIGN KEY ("job_id") REFERENCES "core"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."client_portals" ADD CONSTRAINT "client_portals_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "core"."customers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."client_sends" ADD CONSTRAINT "client_sends_document_id_client_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "core"."client_documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."client_sends" ADD CONSTRAINT "client_sends_job_id_projects_id_fk" FOREIGN KEY ("job_id") REFERENCES "core"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "client_documents_ref_idx" ON "core"."client_documents" USING btree ("kind","ref_id");--> statement-breakpoint
CREATE INDEX "client_documents_job_idx" ON "core"."client_documents" USING btree ("job_id");--> statement-breakpoint
CREATE INDEX "client_portal_invoices_job_idx" ON "core"."client_portal_invoices" USING btree ("job_id");--> statement-breakpoint
CREATE INDEX "client_portal_payments_job_idx" ON "core"."client_portal_payments" USING btree ("job_id");--> statement-breakpoint
CREATE UNIQUE INDEX "client_portals_one_active_idx" ON "core"."client_portals" USING btree ("job_id") WHERE revoked_at is null;--> statement-breakpoint
CREATE INDEX "client_sends_document_idx" ON "core"."client_sends" USING btree ("document_id","created_at");