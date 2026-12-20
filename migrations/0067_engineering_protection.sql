-- The proposal activity feed rotates. Preserve the first presentation, even
-- after reopen, and distinguish new private captures from incomplete history.
CREATE TABLE core.engineering_presentations (
  quote_id text PRIMARY KEY REFERENCES proposals.quotes(id) ON DELETE CASCADE,
  presented_at timestamptz,
  quote_rev bigint,
  recorded_by uuid REFERENCES core.users(id) ON DELETE SET NULL
);
--> statement-breakpoint
CREATE FUNCTION core.remember_engineering_presentation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status <> 'open' OR (TG_OP = 'UPDATE' AND OLD.status <> 'open') THEN
    INSERT INTO core.engineering_presentations (quote_id, presented_at, quote_rev)
      VALUES (NEW.id, now(), CASE WHEN NEW.status = 'open' THEN OLD.rev ELSE NEW.rev END)
      ON CONFLICT (quote_id) DO UPDATE SET presented_at = excluded.presented_at, quote_rev = excluded.quote_rev
        WHERE core.engineering_presentations.presented_at IS NULL;
  ELSIF TG_OP = 'INSERT' THEN
    INSERT INTO core.engineering_presentations (quote_id) VALUES (NEW.id);
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER engineering_track_presentation AFTER INSERT OR UPDATE OF status ON proposals.quotes
FOR EACH ROW EXECUTE FUNCTION core.remember_engineering_presentation();
