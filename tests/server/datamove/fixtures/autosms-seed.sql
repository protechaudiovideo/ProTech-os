-- Fictional Auto SMS rows for the data-move tests: 555-01xx numbers and example names only. The ClickSend and
-- Slack values are made-up placeholders; the tests prove they never reach ProTech OS. Times are
-- `timestamp without time zone` in UTC, as the app wrote them.

INSERT INTO public.settings (id, company_name, sender_name, default_timezone, clicksend_username, clicksend_api_key, clicksend_from_number,
  global_send_enabled, send_mode, quiet_hours_start, quiet_hours_end, calendar_sync_enabled, calendar_ids, calendar_filters, calendar_filter_mode,
  sync_window_days, job_interval_minutes, last_sync_at, slack_webhook_url)
VALUES ('set-0001', 'ProTech Audio & Video', 'Ben', 'America/New_York', 'fixture-clicksend-user', 'FIXTURE-NOT-A-REAL-KEY', '+15550100100',
  true, 'manual_approval', 20, 9, true, ARRAY['cal-main@example.invalid'], ARRAY['Consult', 'Service Call'], 'include',
  21, 10, '2026-04-01 13:45:00', 'https://hooks.example.invalid/fixture-webhook');

-- The first seed: templates made at 2026-02-18 10:00, demo events in the same minute.
INSERT INTO public.templates (id, name, event_type, body, is_active, is_reply_template, reply_type, priority, created_at) VALUES
  ('tpl-0001', 'Consultation Confirmation', 'consultation', 'Hi {first_name}, confirming your consultation on {date} at {time}. Reply YES or NO.', true, false, NULL, 10, '2026-02-18 10:00:00.100'),
  ('tpl-0002', 'Confirmation Received', 'consultation', 'Thanks {first_name}! See you on {date}.', true, true, 'yes', 5, '2026-02-18 10:00:00.200'),
  ('tpl-0003', 'Service Call Confirmation', 'service_call', 'Hi {first_name}, service call tomorrow, {date}, between {time_window}.', true, false, NULL, 10, '2026-03-01 08:00:00');

INSERT INTO public.scheduling_rules (id, event_type, offset_hours, offset_minutes, is_active, template_id) VALUES
  ('rule-0001', 'consultation', 24, 0, true, 'tpl-0001'),
  ('rule-0002', 'service_call', 24, 30, false, 'tpl-0003');

INSERT INTO public.events (id, calendar_event_id, raw_title, raw_description, raw_location, first_name, last_name, full_name, phone, phone_normalized,
  event_type, event_start, event_end, status, template_override_id, notes, address, created_at, updated_at) VALUES
  -- Real appointments
  ('evt-0001', 'gcal-abc-1', 'Consult - Casey Rivers', 'Phone: (555) 010-0123', '12 Example Rd', 'Casey', 'Rivers', 'Casey Rivers', '(555) 010-0123', '+15550100123',
   'consultation', '2026-04-03 18:00:00', '2026-04-03 19:00:00', 'confirmed', NULL, NULL, '12 Example Rd', '2026-03-20 09:00:00', '2026-04-02 18:05:00'),
  ('evt-0002', NULL, 'Service Call - John Smith (kitchen speakers)', NULL, NULL, 'John', 'Smith', 'John Smith', '555-010-0177', '+15550100177',
   'service_call', '2026-04-05 14:00:00', NULL, 'scheduled', 'tpl-0003', 'Added by hand', NULL, '2026-03-25 11:00:00', '2026-03-25 11:00:00'),
  -- SMS-067: the Replit seed's demonstration events (no calendar event, made with the first templates)
  ('evt-demo1', NULL, 'Consultation - John Smith', 'Phone: (555) 010-0001', '1 Demo St', 'John', 'Smith', 'John Smith', '(555) 010-0001', '+15550100001',
   'consultation', '2026-02-20 15:00:00', NULL, 'sent', NULL, NULL, NULL, '2026-02-18 10:00:01', '2026-02-19 15:00:00'),
  ('evt-demo2', NULL, 'Consultation - Mike Davis', NULL, NULL, 'Mike', 'Davis', 'Mike Davis', NULL, NULL,
   'consultation', '2026-02-25 15:00:00', NULL, 'missing_phone', NULL, NULL, NULL, '2026-02-18 10:00:02', '2026-02-18 10:00:02');

INSERT INTO public.messages (id, event_id, template_id, phone, direction, body, status, provider_message_id, error_details, send_offset, dedupe_key,
  scheduled_at, sent_at, created_at) VALUES
  ('msg-0001', 'evt-0001', 'tpl-0001', '+15550100123', 'outbound', 'Hi Casey, confirming your consultation on Fri, Apr 3 at 2:00 PM. Reply YES or NO.', 'sent', 'cs-fixture-1', NULL, '24h', 'evt-0001:24:0',
   '2026-04-02 18:00:00', '2026-04-02 18:00:05', '2026-04-02 18:00:00'),
  ('msg-0002', 'evt-0001', NULL, '+15550100123', 'inbound', 'YES', 'delivered', NULL, NULL, NULL, NULL, NULL, NULL, '2026-04-02 18:05:00'),
  ('msg-0003', NULL, NULL, '+15550100100', 'outbound', 'Test message from Auto SMS', 'failed', NULL, 'Invalid recipient', NULL, NULL, NULL, NULL, '2026-03-02 09:00:00'),
  ('msg-demo1', 'evt-demo1', 'tpl-0001', '+15550100001', 'outbound', 'Hi John, confirming your consultation...', 'dry_run', NULL, NULL, '24h', 'evt-demo1:24:0',
   '2026-02-19 15:00:00', NULL, '2026-02-19 15:00:00');

INSERT INTO public.inbound_messages (id, phone, body, reply_type, matched_event_id, matched_message_id, processed, created_at) VALUES
  ('in-0001', '+15550100123', 'YES', 'yes', 'evt-0001', 'msg-0001', true, '2026-04-02 18:05:00'),
  ('in-0002', '+15550100199', 'STOP', 'stop', NULL, NULL, true, '2026-03-10 12:00:00'),
  ('in-demo1', '+15550100001', 'NO', 'no', 'evt-demo1', 'msg-demo1', true, '2026-02-19 16:00:00');

-- The same number twice (typed by hand, then a STOP reply) and one number already in +1 form.
INSERT INTO public.opt_outs (id, phone, reason, created_at) VALUES
  ('opt-0001', '(555) 010-0199', 'Asked by phone', '2026-03-09 10:00:00'),
  ('opt-0002', '+15550100199', 'STOP reply', '2026-03-10 12:00:00'),
  ('opt-0003', '+15550100188', NULL, '2026-03-11 08:00:00');
