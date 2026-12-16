CREATE SEQUENCE "core"."invoice_number_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1001 CACHE 1;--> statement-breakpoint
CREATE TABLE "core"."invoices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"number" text NOT NULL,
	"source_key" text NOT NULL,
	"kind" text NOT NULL,
	"status" text DEFAULT 'issued' NOT NULL,
	"job_id" uuid,
	"customer_id" uuid,
	"milestone_id" uuid,
	"change_order_id" text,
	"label" text NOT NULL,
	"lines" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"amount_cents" bigint NOT NULL,
	"paid_cents" bigint DEFAULT 0 NOT NULL,
	"pending_cents" bigint DEFAULT 0 NOT NULL,
	"due_date" date,
	"pay_token" text NOT NULL,
	"issued_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sent_at" timestamp with time zone,
	"sent_via" text,
	"send_state" text DEFAULT 'none' NOT NULL,
	"send_detail" text,
	"send_count" integer DEFAULT 0 NOT NULL,
	"approved_at" timestamp with time zone,
	"approved_by_id" uuid,
	"paid_at" timestamp with time zone,
	"voided_at" timestamp with time zone,
	"void_reason" text,
	"created_by_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "core"."payment_refunds" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"payment_id" uuid NOT NULL,
	"amount_cents" bigint NOT NULL,
	"reason" text,
	"status" text NOT NULL,
	"stripe_refund_id" text,
	"idempotency_key" text,
	"created_by_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "core"."payments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"invoice_id" uuid,
	"milestone_id" uuid,
	"job_id" uuid,
	"customer_id" uuid,
	"method" text NOT NULL,
	"status" text NOT NULL,
	"provider" text NOT NULL,
	"provider_ref" text,
	"charge_id" text,
	"livemode" boolean DEFAULT false NOT NULL,
	"amount_cents" bigint NOT NULL,
	"surcharge_cents" bigint DEFAULT 0 NOT NULL,
	"applied_cents" bigint NOT NULL,
	"fee_cents" bigint,
	"refunded_cents" bigint DEFAULT 0 NOT NULL,
	"method_detail" text,
	"provider_status" text,
	"verify_url" text,
	"failure_reason" text,
	"note" text,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"settled_at" timestamp with time zone,
	"voided_at" timestamp with time zone,
	"announced" boolean DEFAULT false NOT NULL,
	"receipt_state" text,
	"receipt_detail" text,
	"recorded_by_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "core"."stripe_events" (
	"id" text PRIMARY KEY NOT NULL,
	"type" text NOT NULL,
	"livemode" boolean NOT NULL,
	"status" text NOT NULL,
	"detail" text,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "core"."invoice_reminders" ALTER COLUMN "milestone_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "core"."invoice_reminders" ALTER COLUMN "job_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "core"."invoice_reminders" ADD COLUMN "invoice_id" uuid;--> statement-breakpoint
ALTER TABLE "core"."invoice_schedules" ADD COLUMN "auto_invoice" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "core"."invoices" ADD CONSTRAINT "invoices_job_id_projects_id_fk" FOREIGN KEY ("job_id") REFERENCES "core"."projects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."invoices" ADD CONSTRAINT "invoices_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "core"."customers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."payment_refunds" ADD CONSTRAINT "payment_refunds_payment_id_payments_id_fk" FOREIGN KEY ("payment_id") REFERENCES "core"."payments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."payments" ADD CONSTRAINT "payments_invoice_id_invoices_id_fk" FOREIGN KEY ("invoice_id") REFERENCES "core"."invoices"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."payments" ADD CONSTRAINT "payments_job_id_projects_id_fk" FOREIGN KEY ("job_id") REFERENCES "core"."projects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."payments" ADD CONSTRAINT "payments_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "core"."customers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "invoices_number_idx" ON "core"."invoices" USING btree ("number");--> statement-breakpoint
CREATE UNIQUE INDEX "invoices_source_idx" ON "core"."invoices" USING btree ("source_key");--> statement-breakpoint
CREATE UNIQUE INDEX "invoices_token_idx" ON "core"."invoices" USING btree ("pay_token");--> statement-breakpoint
CREATE INDEX "invoices_job_idx" ON "core"."invoices" USING btree ("job_id");--> statement-breakpoint
CREATE INDEX "invoices_customer_idx" ON "core"."invoices" USING btree ("customer_id");--> statement-breakpoint
CREATE INDEX "invoices_milestone_idx" ON "core"."invoices" USING btree ("milestone_id");--> statement-breakpoint
CREATE INDEX "invoices_status_idx" ON "core"."invoices" USING btree ("status");--> statement-breakpoint
CREATE INDEX "payment_refunds_payment_idx" ON "core"."payment_refunds" USING btree ("payment_id");--> statement-breakpoint
CREATE UNIQUE INDEX "payment_refunds_stripe_idx" ON "core"."payment_refunds" USING btree ("stripe_refund_id");--> statement-breakpoint
CREATE UNIQUE INDEX "payments_provider_ref_idx" ON "core"."payments" USING btree ("provider","provider_ref") WHERE provider = 'stripe';--> statement-breakpoint
CREATE INDEX "payments_invoice_idx" ON "core"."payments" USING btree ("invoice_id");--> statement-breakpoint
CREATE INDEX "payments_job_idx" ON "core"."payments" USING btree ("job_id");--> statement-breakpoint
CREATE INDEX "payments_customer_idx" ON "core"."payments" USING btree ("customer_id");--> statement-breakpoint
CREATE INDEX "payments_received_idx" ON "core"."payments" USING btree ("received_at");--> statement-breakpoint
CREATE UNIQUE INDEX "invoice_reminders_invoice_idx" ON "core"."invoice_reminders" USING btree ("invoice_id","level") WHERE milestone_id is null;