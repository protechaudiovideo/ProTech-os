-- Only future changes enqueue source references. No private text or photos in the queue.
CREATE TABLE core.engineering_observations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  incident text NOT NULL UNIQUE,
  revision uuid NOT NULL DEFAULT gen_random_uuid(),
  status text NOT NULL DEFAULT 'candidate' CHECK (status IN ('candidate','confirmed','retired')),
  issue text NOT NULL,
  parts jsonb NOT NULL,
  evidence text NOT NULL DEFAULT '',
  reference text NOT NULL DEFAULT '',
  updated_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE core.engineering_signals (
  kind text NOT NULL, ref text NOT NULL,
  observation_id uuid REFERENCES core.engineering_observations(id) ON DELETE SET NULL,
  pending boolean NOT NULL DEFAULT true, changed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (kind, ref)
);
--> statement-breakpoint
CREATE INDEX engineering_signals_pending ON core.engineering_signals(changed_at) WHERE pending;
--> statement-breakpoint
CREATE INDEX engineering_signals_sources ON core.engineering_signals(observation_id);
--> statement-breakpoint
CREATE FUNCTION core.engineering_signal() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' THEN
    DELETE FROM core.engineering_signals WHERE kind=TG_ARGV[0] AND ref=OLD.id::text;
  ELSE
    INSERT INTO core.engineering_signals(kind,ref) VALUES (TG_ARGV[0],NEW.id::text)
    ON CONFLICT (kind,ref) DO UPDATE SET pending=true,changed_at=now();
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER engineering_report AFTER INSERT OR UPDATE OF sections OR DELETE ON core.daily_reports
FOR EACH ROW EXECUTE FUNCTION core.engineering_signal('Daily report');
--> statement-breakpoint
CREATE TRIGGER engineering_ticket AFTER INSERT OR UPDATE OF title,description,resolution,job_id OR DELETE ON core.service_tickets
FOR EACH ROW EXECUTE FUNCTION core.engineering_signal('Service ticket');
--> statement-breakpoint
CREATE TRIGGER engineering_work AFTER INSERT OR UPDATE OF note OR DELETE ON core.service_work_logs
FOR EACH ROW EXECUTE FUNCTION core.engineering_signal('Service note');
--> statement-breakpoint
CREATE TRIGGER engineering_note AFTER INSERT OR UPDATE OF comments OR DELETE ON projects.items
FOR EACH ROW EXECUTE FUNCTION core.engineering_signal('Materials note');
--> statement-breakpoint
CREATE TRIGGER engineering_return AFTER INSERT OR UPDATE OF details,status,order_line_id OR DELETE ON purchasing.native_returns
FOR EACH ROW EXECUTE FUNCTION core.engineering_signal('Return');
--> statement-breakpoint
CREATE TRIGGER engineering_answer AFTER INSERT OR UPDATE OF outcome OR DELETE ON core.engineering_field
FOR EACH ROW EXECUTE FUNCTION core.engineering_signal('Field answer');
--> statement-breakpoint
CREATE TRIGGER engineering_test AFTER INSERT OR UPDATE OF outcome OR DELETE ON core.engineering_tests
FOR EACH ROW EXECUTE FUNCTION core.engineering_signal('Bench test');
--> statement-breakpoint
CREATE TRIGGER engineering_substitution AFTER INSERT OR UPDATE OF data ON purchasing.order_events
FOR EACH ROW WHEN (NEW.kind IN ('changed','mismatch')) EXECUTE FUNCTION core.engineering_signal('Vendor change');
--> statement-breakpoint
CREATE TRIGGER engineering_substitution_deleted AFTER DELETE ON purchasing.order_events
FOR EACH ROW WHEN (OLD.kind IN ('changed','mismatch')) EXECUTE FUNCTION core.engineering_signal('Vendor change');
