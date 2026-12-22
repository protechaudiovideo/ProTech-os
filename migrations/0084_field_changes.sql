-- Nullable for all existing office drafts and signed orders. No historical rewrite.
ALTER TABLE core.change_orders ADD COLUMN field jsonb;
