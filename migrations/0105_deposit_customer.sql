-- Only future manual clearances gain a customer witness. Existing entries stay
-- untouched. Keep the original ID even if that customer is later removed.
ALTER TABLE purchasing.job_flags ADD COLUMN deposit_customer_id uuid;
--> statement-breakpoint
CREATE FUNCTION purchasing.capture_deposit_customer() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.deposit_cleared_at IS NOT DISTINCT FROM OLD.deposit_cleared_at THEN
    NEW.deposit_customer_id := OLD.deposit_customer_id;
    RETURN NEW;
  END IF;
  NEW.deposit_customer_id := NULL;
  IF NEW.deposit_cleared_at IS NOT NULL THEN
    SELECT j.customer_id INTO NEW.deposit_customer_id
    FROM projects.projects list JOIN core.projects j ON j.id = list.core_project_id
    WHERE list.id = NEW.project_id AND (NEW.core_project_id IS NULL OR NEW.core_project_id = j.id)
    FOR SHARE OF j;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER capture_deposit_customer
BEFORE INSERT OR UPDATE OF deposit_cleared_at ON purchasing.job_flags
FOR EACH ROW EXECUTE FUNCTION purchasing.capture_deposit_customer();
