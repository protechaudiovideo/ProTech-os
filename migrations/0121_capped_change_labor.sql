-- No price or unit updates. Only newly created changes opt into the two-tech cap.
ALTER TABLE core.change_orders
  DROP CONSTRAINT change_orders_labor_unit_check,
  ADD CONSTRAINT change_orders_labor_unit_check
    CHECK (labor_unit IN ('elapsed_crew_hour', 'technician_hour', 'capped_technician_hour'));
