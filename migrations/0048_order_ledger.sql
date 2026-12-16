-- Evidence only. No insert into purchase requests, shipments, stock or bot queues.
CREATE TABLE "purchasing"."ledger_entries" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "source" text NOT NULL CHECK ("source" IN ('ledger','gmail')),
  "identity" text NOT NULL UNIQUE,
  "payload" jsonb NOT NULL,
  "created_at" timestamptz NOT NULL DEFAULT now()
);--> statement-breakpoint
CREATE TABLE "purchasing"."ledger_feed" (
  "mailbox" text PRIMARY KEY,
  "enabled" boolean NOT NULL DEFAULT false,
  "updated_at" timestamptz NOT NULL DEFAULT now()
);
