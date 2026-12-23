-- Keep the pre-release text available for existing contracts and invoices without rewriting them.
INSERT INTO core.money_settings (key, value)
VALUES ('payment-instructions-v1', jsonb_build_object('terms',
  (SELECT value->>'terms' FROM core.money_settings WHERE key='payments')))
ON CONFLICT (key) DO NOTHING;
--> statement-breakpoint
ALTER TABLE core.invoice_schedules ADD COLUMN payment_terms text;
--> statement-breakpoint
ALTER TABLE core.invoices ADD COLUMN payment_terms text;
