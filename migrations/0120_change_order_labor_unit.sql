-- No backfill. Older office orders and field authorizations retain their original basis and price.
ALTER TABLE core.change_orders ADD COLUMN labor_unit text
  CHECK (labor_unit IN ('elapsed_crew_hour', 'technician_hour'));
