-- Short-lived search index of committed record changes. No backfill and no
-- dependencies on the source row, which may already have been deleted.
CREATE TABLE core.app_activity (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  at timestamptz NOT NULL DEFAULT clock_timestamp(),
  module text NOT NULL,
  entity text NOT NULL,
  entity_id text NOT NULL,
  action text NOT NULL CHECK (action IN ('create', 'update', 'delete')),
  actor_user_id uuid,
  actor_kind text NOT NULL CHECK (actor_kind IN ('user','bot','device','system')),
  actor_label text NOT NULL,
  owner_user_id text,
  label text NOT NULL,
  changes jsonb NOT NULL DEFAULT '[]'::jsonb
);
--> statement-breakpoint
CREATE INDEX app_activity_time ON core.app_activity (at DESC, id DESC);
--> statement-breakpoint
CREATE INDEX app_activity_by_app ON core.app_activity (module, at DESC, id DESC);
--> statement-breakpoint
CREATE INDEX app_activity_by_user ON core.app_activity (module, actor_user_id, at DESC, id DESC);
--> statement-breakpoint
-- Unattributed writes (e.g. scheduled jobs) remain System. A query's leading
-- UUID marker is attribution only, never permission to see the record.
CREATE FUNCTION core.record_app_change(
  app text, kind text, record_key text, title text, owner_key text, operation text, delta jsonb[]
) RETURNS void LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE
  marker text[] := regexp_match(left(current_query(), 80),
    '^/\*pt-activity:(user|device|bot):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\*/ ', 'i');
  actor_id uuid;
  actor_name text;
  source text := coalesce(marker[1], 'system');
BEGIN
  -- Worker profiles are provisioned when the module opens. The actual user
  -- creation is logged in core.users. Keep later Timeclock edits.
  IF app = 'timeclock' AND kind = 'employee' AND operation = 'create'
     AND owner_key IS NOT NULL THEN RETURN; END IF;
  IF app = 'projects' AND kind = 'dropdown_option' AND operation = 'create'
     AND current_setting('protech.seeding_options', true) = 'on' THEN RETURN; END IF;
  IF app = 'origin' AND kind IN ('speaker','amplifier') AND operation = 'create'
     AND current_setting('protech.seeding_origin', true) = 'on' THEN RETURN; END IF;
  -- Background job checkpoints and private report filters share this store.
  IF app = 'timeclock' AND kind = 'company_setting'
    AND record_key NOT LIKE 'company:%' AND record_key <> 'require_time_change_approval'
    THEN RETURN; END IF;
  IF source = 'user' THEN
    SELECT u.id, u.name INTO actor_id, actor_name FROM core.users u WHERE u.id = marker[2]::uuid;
  ELSIF source = 'bot' THEN
    SELECT t.user_id, t.name INTO actor_id, actor_name FROM core.api_tokens t WHERE t.id = marker[2]::uuid;
  ELSIF source = 'device' THEN
    SELECT d.name INTO actor_name FROM missioncontrol.device_links d WHERE d.id = marker[2]::uuid;
  END IF;
  IF owner_key IS NOT NULL AND app = 'protrack' THEN
    SELECT u.core_user_id::text INTO owner_key FROM protrack.users u WHERE u.id = owner_key;
  ELSIF owner_key IS NOT NULL AND app = 'timeclock' AND kind <> 'employee' THEN
    SELECT u.core_user_id::text INTO owner_key FROM timeclock.users u WHERE u.id = owner_key;
  END IF;
  INSERT INTO core.app_activity(module, entity, entity_id, action, label,
    actor_kind, actor_user_id, actor_label, owner_user_id, changes)
  VALUES (app, kind, left(record_key,160), operation,
    coalesce(nullif(trim(left(title,140)), ''), initcap(replace(kind, '_', ' '))),
    source, actor_id, coalesce(nullif(trim(left(actor_name,80)), ''), initcap(source)), owner_key,
    to_jsonb(delta[1:12]));
END
$$;
--> statement-breakpoint
-- Each entry opts in one business table. Only the nominated label, key and
-- owner columns may be copied. We compare other columns in place and emit
-- field names only, except for the short operational values listed below.
-- Generate typed comparisons once during the migration. In particular, never
-- deserialize whole rows containing files, credentials, transcripts or photos.
DO $install$
DECLARE
  spec record;
  target regclass;
  fn text;
  comparisons text;
  label_expr text;
  owner_expr text;
  deleted_expr text;
BEGIN
  FOR spec IN SELECT * FROM (VALUES
    -- module, relation, entity, record key, display label, owner
    ('projects','projects.projects','project','id','name','created_by_id'),
    ('projects','projects.items','item','id','item_name',null),
    ('projects','projects.item_comments','comment','id',null,null),
    ('projects','projects.item_manuals','manual_assignment','id',null,null),
    ('projects','projects.product_manuals','manual','id','name',null),
    ('projects','projects.project_documents','document','id',null,null),
    ('projects','projects.project_notes','note','id',null,'author_id'),
    ('projects','projects.project_accounts','account','id',null,null),
    ('projects','projects.field_reports','field_report','id','title','author_id'),
    ('projects','projects.daily_checklists','daily_checklist','project_id',null,null),
    ('projects','projects.technician_checklists','checklist','id',null,null),
    ('projects','projects.package_item_links','package_link','project_item_id',null,null),
    ('projects','projects.equipment_deadlines','equipment_deadline','id',null,null),
    ('projects','projects.dropdown_options','dropdown_option','id','value',null),
    ('projects','core.job_lifecycle','schedule','job_id',null,null),
    ('projects','core.job_handovers','handover','job_id',null,null),
    ('projects','core.job_punch_items','punch_item','id',null,'owner_id'),
    ('projects','core.daily_reports','daily_report','id',null,'author_id'),
    ('projects','core.daily_report_issues','issue','id',null,'owner_id'),
    ('projects','core.daily_report_notes','daily_note','id',null,'author_id'),
    ('projects','core.daily_report_days','report_day','job_id',null,'lead_id'),
    ('projects','core.field_visits','field_visit','id',null,'manager_id'),
    ('projects','core.field_evidence','site_check','id',null,'author_id'),
    ('projects','core.change_orders','change_order','id','title',null),
    ('projects','core.change_order_items','change_item','id',null,null),
    ('conduit','projects.conduit_plans','conduit_plan','project_id',null,null),
    ('inventory','inventory.items','item','id','name',null),
    ('inventory','inventory.locations','location','id','name',null),
    ('inventory','inventory.folders','folder','id','name',null),
    ('inventory','inventory.folder_groups','group','id','name',null),
    ('inventory','inventory.folder_sections','section','id','name',null),
    ('inventory','inventory.project_item_inventory_links','project_link','project_item_id',null,null),
    ('inventory','inventory.project_deduction_flags','deduction_flag','id',null,null),
    ('inventory','inventory.voice_aliases','voice_alias','id',null,null),
    ('inventory','inventory.app_settings','settings','id',null,null),
    ('protrack','protrack.packages','package','id','name','user_id'),
    ('protrack','protrack.labels','label','id','name','user_id'),
    ('protrack','protrack.package_labels','package_label','package_id',null,null),
    ('protrack','protrack.unassigned_photos','photo','id',null,'user_id'),
    ('protrack','protrack.app_settings','settings','id',null,null),
    ('crm','core.customers','client','id','display_name','created_by_id'),
    ('crm','core.properties','property','id','label',null),
    ('crm','core.contacts','contact','id','name',null),
    ('crm','core.projects','job','id','name','created_by_id'),
    ('crm','core.leads','lead','id','title','owner_user_id'),
    ('crm','core.follow_ups','follow_up','id',null,'assignee_user_id'),
    ('crm','core.calendar_bookings','appointment','id','title','created_by_id'),
    ('crm','core.sales_inquiries','inquiry','id',null,null),
    ('crm','core.meeting_notes','meeting','id',null,null),
    ('crm','core.client_documents','client_document','id','title',null),
    ('proposals','proposals.quotes','quote','id','number',null),
    ('proposals','proposals.opportunities','opportunity','id','name',null),
    ('proposals','proposals.projects','proposal_project','id','name',null),
    ('proposals','proposals.clients','client','id','name',null),
    ('proposals','proposals.products','product','id','name',null),
    ('proposals','proposals.change_orders','change_order','id','number',null),
    ('proposals','proposals.tasks','task','id','title',null),
    ('proposals','proposals.templates','template','id','name',null),
    ('proposals','proposals.library_items','library_item','id','name',null),
    ('proposals','proposals.consultations','consultation','id',null,null),
    ('proposals','proposals.transcripts','transcript','id',null,null),
    ('proposals','proposals.publications','publication','id','quote_number',null),
    ('proposals','proposals.signature_requests','signature_request','id',null,null),
    ('proposals','proposals.payment_requests','payment_request','id','reference',null),
    ('proposals','core.products','catalog_product','id','name',null),
    ('proposals','core.network_plans','network_plan','quote_id',null,null),
    ('proposals','core.engineering_reviews','engineering_review','id',null,'author_id'),
    ('sign','sign.documents','document','id','title','created_by_id'),
    ('sign','sign.recipients','recipient','id',null,null),
    ('sign','sign.contacts','contact','id','name',null),
    ('sign','sign.templates','template','id','name',null),
    ('sign','sign.fields','signature_field','id',null,null),
    ('intake','intake.intakes','intake','id','name','created_by_id'),
    ('photos','core.photos','photo','id',null,'taken_by_id'),
    ('drive','core.drive_items','file','id',null,'uploaded_by_id'),
    ('drive','core.drive_folders','folder','id',null,'created_by_id'),
    ('purchasing','purchasing.orders','order','id','number',null),
    ('purchasing','purchasing.order_lines','order_line','id','item_name',null),
    ('purchasing','purchasing.shipments','shipment','id',null,null),
    ('purchasing','purchasing.requests','request','id','item_name','requested_by_id'),
    ('purchasing','purchasing.returns','return','id','item_name',null),
    ('purchasing','purchasing.native_returns','vendor_return','id',null,null),
    ('purchasing','purchasing.job_flags','job_confirmation','project_id',null,null),
    ('purchasing','purchasing.room_requirements','room_requirement','id',null,null),
    ('purchasing','purchasing.product_checks','product_check','id',null,'actor_id'),
    ('purchasing','purchasing.custody','custody','id',null,null),
    ('purchasing','core.lifecycle_purchase_requests','purchase_request','id',null,'requested_by_id'),
    ('autosms','autosms.events','appointment','id',null,null),
    ('autosms','autosms.templates','template','id','name',null),
    ('autosms','autosms.scheduling_rules','schedule','id',null,null),
    ('autosms','autosms.opt_outs','opt_out','id',null,null),
    ('autosms','autosms.settings','settings','id',null,null),
    ('timeclock','timeclock.time_entries','time_entry','id',null,'user_id'),
    ('timeclock','timeclock.users','employee','id','display_name','core_user_id'),
    ('timeclock','timeclock.projects','project','id','name',null),
    ('timeclock','timeclock.pto_requests','time_off_request','id',null,'user_id'),
    ('timeclock','timeclock.pto_allowances','time_off_allowance','id',null,'user_id'),
    ('timeclock','timeclock.clock_in_requests','clock_in_request','id',null,'user_id'),
    ('timeclock','timeclock.clock_out_requests','clock_out_request','id',null,'user_id'),
    ('timeclock','timeclock.paychecks','paycheck','id',null,'user_id'),
    ('timeclock','timeclock.pay_runs','pay_run','id',null,'user_id'),
    ('timeclock','timeclock.pay_profiles','pay_profile','id',null,'user_id'),
    ('timeclock','timeclock.paid_lunches','lunch','worker_id',null,'worker_id'),
    ('timeclock','timeclock.field_days','workday','id',null,'worker_id'),
    ('timeclock','timeclock.dispatch_revisions','dispatch','stop_id',null,'worker_id'),
    ('missioncontrol','core.inbox_items','decision','id',null,'created_by_id'),
    ('missioncontrol','missioncontrol.questions','question','id',null,null),
    ('missioncontrol','missioncontrol.tasks','task','id',null,null),
    ('missioncontrol','missioncontrol.answered','answer','question_id',null,null),
    ('service','core.service_tickets','ticket','id','number','assigned_user_id'),
    ('service','core.service_sites','site','id','name','created_by_id'),
    ('service','core.site_equipment','equipment','id','name',null),
    ('service','core.service_work_logs','work_log','id',null,'user_id'),
    ('service','core.service_plans','plan','id',null,'enrolled_by_id'),
    ('service','core.service_contracts','membership','id','number',null),
    ('service','core.service_interactions','interaction','id',null,null),
    ('service','core.service_invitations','invitation','id',null,'actor_id'),
    ('service','core.service_returns','return','ticket_id',null,null),
    ('service','core.service_time_assignments','time_assignment','entry_id',null,null),
    ('rackbuilder','rackbuilder.projects','project','id','name',null),
    ('rackbuilder','rackbuilder.project_racks','rack','id',null,null),
    ('rackbuilder','rackbuilder.devices','device','id','model',null),
    ('rackbuilder','rackbuilder.device_requests','device_request','id','name','user_id'),
    ('rackbuilder','rackbuilder.rack_layout_plans','rack_plan','id',null,'owner_id'),
    ('rackbuilder','rackbuilder.rack_templates','template','id','name','created_by_id'),
    ('rackbuilder','rackbuilder.rack_standards','standard','id',null,null),
    ('rackbuilder','rackbuilder.proposal_mapping_presets','mapping','id','name','owner_id'),
    ('origin','origin.saved_configs','design','id','name','user_id'),
    ('origin','origin.amplifier_specs','amplifier','id','model',null),
    ('origin','origin.speaker_specs','speaker','id','name',null),
    ('kgear','kgear.projects','design','id','name','user_id'),
    ('layout','layout.plans','plan','id','name','created_by_id'),
    ('layout','layout.plan_files','plan_file','id',null,'uploaded_by_id'),
    ('parkingtickets','core.parking_tickets','ticket','id',null,'taken_by_id'),
    ('onboarding','onboarding.people','person','user_id',null,'user_id'),
    ('onboarding','onboarding.tasks','task','id','title','user_id'),
    ('onboarding','onboarding.help_requests','help_request','id',null,'user_id'),
    ('onboarding','onboarding.enrollments','enrollment','id',null,'user_id'),
    ('onboarding','onboarding.equipment_items','equipment','id',null,'user_id'),
    ('onboarding','onboarding.templates','template','id','name',null),
    ('onboarding','onboarding.documents','document','id','title',null),
    ('onboarding','onboarding.content_versions','lesson','id','title',null),
    ('onboarding','onboarding.submissions','submission','id',null,'user_id'),
    ('onboarding','onboarding.readiness_decisions','readiness','id',null,'user_id'),
    ('onboarding','onboarding.practical_assessments','assessment','id',null,'trainee_id'),
    ('balances','balances.payments','vendor_payment','id',null,null),
    ('balances','balances.sites','vendor','id',null,null),
    ('invoices','core.invoices','invoice','id','number','created_by_id'),
    ('invoices','core.invoice_schedules','schedule','job_id',null,'created_by_id'),
    ('invoices','core.invoice_milestones','milestone','id','label',null),
    ('payments','core.payments','payment','id',null,'recorded_by_id'),
    ('payments','core.payment_refunds','refund','id',null,'created_by_id'),
    ('accounting','core.accounting_records','accounting_record','id',null,null),
    ('accounting','core.accounting_settings','settings','id',null,null),
    ('projects','projects.feature_settings','feature','id','id',null),
    ('timeclock','timeclock.app_settings','company_setting','key','key',null),
    ('sign','sign.settings','settings','id',null,null),
    ('purchasing','purchasing.settings','settings','id',null,null),
    ('onboarding','onboarding.settings','settings','key',null,null),
    ('parkingtickets','core.parking_settings','settings','key',null,null),
    ('proposals','core.engineering_settings','engineering_settings','environment',null,null),
    ('proposals','core.client_portal_settings','portal_settings','id',null,null),
    ('invoices','core.money_settings','settings','key',null,null),
    ('core','core.lifecycle_settings','job_setting','key',null,null),
    ('core','core.integration_settings','integration','key','key',null),
    ('core','core.notification_preferences','notification_preference','category','category','user_id'),
    ('core','core.roles','role','id','name',null),
    ('core','core.role_permissions','permission','role_id','module',null),
    ('core','core.user_permission_overrides','user_permission','user_id','module','user_id'),
    ('core','core.users','user','id','name','id'),
    ('core','core.business_rules','business_rule','key',null,null),
    ('core','core.automation_rules','automation_rule','key',null,null),
    ('core','core.staff_feedback','feedback','id',null,'author_id')
  ) AS entries(app, relation, entity, id_col, label_col, owner_col)
  LOOP
    target := spec.relation::regclass;
    fn := 'capture_' || replace(spec.relation, '.', '_');
    -- Fail during the migration if a source column is wrong, never on a
    -- subsequent employee's save. Compare columns present at installation
    -- only, so new columns require a deliberate coverage review.
    IF EXISTS (
      SELECT 1 FROM unnest(ARRAY[spec.id_col, spec.label_col, spec.owner_col]) c
      WHERE c IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM pg_attribute WHERE attrelid = target AND attname = c AND NOT attisdropped
      )
    ) THEN RAISE EXCEPTION 'Invalid activity column for %', target;
    END IF;
    label_expr := CASE WHEN spec.label_col IS NULL THEN 'NULL' ELSE format('row_data.%I::text', spec.label_col) END;
    owner_expr := CASE WHEN spec.owner_col IS NULL THEN 'NULL' ELSE format('row_data.%I::text', spec.owner_col) END;
    deleted_expr := CASE WHEN EXISTS (
      SELECT 1 FROM pg_attribute WHERE attrelid = target AND attname = 'deleted_at' AND NOT attisdropped
    ) THEN 'IF OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL THEN op := ''delete''; END IF;' ELSE '' END;
    SELECT string_agg(
      format('CASE WHEN OLD.%1$I IS DISTINCT FROM NEW.%1$I THEN jsonb_build_object(''field'', %2$L%3$s) END',
        attname, attname,
        CASE WHEN attname IN (
          'in_app','push','quantity','qty_required','qty_ordered','qty_from_locker','qty_staged','qty_installed',
          'placed_quantity','received_quantity','low_stock_threshold','wire_length_ft',
          'status','last_updated_status_1','last_updated_status_2','stage','priority','carrier',
          'is_archived','archived','installed','in_bin_ready','is_ordered','is_active','done',
          'project_date','due_date','estimated_delivery','actual_delivery','estimated_arrival_date',
          'actual_arrival_date','order_date','test_days','lead_days','level','enabled','is_admin'
        ) THEN format(', ''before'', left(OLD.%1$I::text,80), ''after'', left(NEW.%1$I::text,80)', attname)
        ELSE '' END),
      ', ' ORDER BY attnum
    ) INTO comparisons
    FROM pg_attribute
    WHERE attrelid = target AND attnum > 0 AND NOT attisdropped
      AND attname NOT IN ('id','created_at','updated_at','last_updated','revision','rev','version',
        'updated_by','updated_by_id','updated_by_name','updated_by_user_id','last_login_at',
        'view_count','last_viewed_at','first_viewed_at','viewed_at','last_reminder_at','reminders_sent',
        'last_sync_at','dtools_last_sync_at','calendar_last_sync_at','last_run_at','last_run_detail',
        'last_run_summary','last_attempt_at','attempts','next_attempt_at','last_error','last_error_at',
        'next_attempt','attempt_started_at','lock_expires_at','lock_id','lock_purpose','locked_until',
        'checked_at','token_alert_at','token_alert_detail','inbound_cursor','read_usage','read_attempts',
        'voice_id','code_attempts','code_expires','last_event','provider_status','status_1_updated_at',
        'status_2_updated_at','event_digest','payload_digest','request_hash','request_id','request_key')
      AND (spec.relation <> 'balances.sites' OR attname IN ('hold','hold_until','hold_credentials'))
      AND (spec.relation <> 'core.accounting_records' OR attname IN ('status','waiting_for','kind','direction'))
      AND (spec.relation <> 'timeclock.users' OR attname IN
        ('role','employment_type','login_enabled','end_date','display_name','hourly_rate','is_active',
         'drive_time_allowance','core_user_id','vendor_company','first_name','last_name'))
      AND (spec.relation <> 'sign.recipients' OR attname IN ('role','name','email','signing_order','status','signed_at'))
      AND atttypid <> 'json'::regtype;

    EXECUTE format($body$
      CREATE FUNCTION core.%I() RETURNS trigger LANGUAGE plpgsql AS $trigger$
      DECLARE
        row_data record;
        op text := CASE TG_OP WHEN 'INSERT' THEN 'create' WHEN 'DELETE' THEN 'delete' ELSE 'update' END;
        delta jsonb[] := '{}';
      BEGIN
        IF TG_OP = 'UPDATE' THEN
          delta := array_remove(ARRAY[%s]::jsonb[], NULL);
          IF cardinality(delta) = 0 THEN RETURN NULL; END IF;
          %s
        END IF;
        IF TG_OP = 'DELETE' THEN row_data := OLD; ELSE row_data := NEW; END IF;
        PERFORM core.record_app_change(%L, %L, row_data.%I::text, %s, %s, op, delta);
        RETURN NULL;
      END
      $trigger$
    $body$, fn, comparisons, deleted_expr, spec.app, spec.entity, spec.id_col, label_expr, owner_expr);
    EXECUTE format('CREATE TRIGGER app_activity AFTER INSERT OR UPDATE OR DELETE ON %s
                    FOR EACH ROW EXECUTE FUNCTION core.%I()', target, fn);
  END LOOP;
END
$install$;
