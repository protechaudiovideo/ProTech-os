-- Fictional Timeclock (TimeTrack Pro) rows for the data-move tests (loaded after timeclock-schema.sql, whose
-- pg_dump header empties search_path, so every name is schema-qualified). No real people, addresses, bank
-- details or tokens: password hashes, Google/QuickBooks tokens, bot token hashes and bank details are placeholders.

-- Workers, in the order the app's table returns them (it reads its users unordered and takes the first active
-- admin for the company-wide reminder times). The first admin row is archived, so "office" is the app's admin
-- account; "ben" is a second admin that sorts before it by username but comes after it in the table.
INSERT INTO public.users (id, username, email, password, first_name, last_name, role, employment_type, login_enabled, vendor_company, end_date,
  display_name, digest_excluded_emails, hourly_rate, follow_up_reminders, clock_out_reminder_snoozed_until, clock_in_reminder_snoozed_until,
  clock_in_reminder_time, clock_out_reminder_time, reminders_muted_until, drive_time_allowance, notify_clock_events, notify_reminders,
  notify_approvals, notify_calendar_digest, notify_drive_alerts, is_active) VALUES
  ('tc-old-admin', 'oldadmin', 'old.admin@protech.example', 'placeholder-not-a-hash', 'Old', 'Admin', 'admin', 'employee', false, NULL, '2025-12-31',
   'Old Admin', '{}', NULL, false, NULL, NULL, '07:00', '15:00', NULL, 60, true, true, true, true, true, false),
  ('tc-office', 'office', 'Office@ProTech.example', 'placeholder-not-a-hash', 'Front', 'Office', 'admin', 'employee', true, NULL, NULL,
   'Front Office', '{}', NULL, false, NULL, NULL, '08:30', '16:45', NULL, 30, false, true, true, false, false, true),
  ('tc-ben', 'ben', 'Ben@ProTech.example', 'placeholder-not-a-hash', 'Ben', 'Owner', 'admin', 'employee', true, NULL, NULL,
   'Ben', '{calendar@protech.example}', NULL, false, NULL, NULL, '10:00', '18:00', NULL, 45, true, true, true, true, true, true),
  ('tc-pat', 'pat', 'pat.pm@protech.example', 'placeholder-not-a-hash', 'Pat', 'Manager', 'project_manager', 'employee', true, NULL, NULL,
   'Pat M.', '{}', 32.5, false, NULL, NULL, '09:00', '17:00', NULL, 45, true, true, true, true, true, true),
  ('tc-casey', 'casey', 'casey@protech.example', 'placeholder-not-a-hash', 'Casey', 'Tech', 'technician', 'employee', true, NULL, NULL,
   'Casey T.', '{}', 25, true, NULL, '2026-12-01 14:00:00', '09:00', '17:00', NULL, 45, true, true, true, true, true, true),
  ('tc-remote', 'remote', 'remote@elsewhere.example', 'placeholder-not-a-hash', 'Robin', 'Remote', 'manager', 'employee', true, NULL, NULL,
   NULL, '{}', 28, false, NULL, NULL, '09:00', '17:00', '2026-12-05 05:00:00', 45, true, false, true, true, true, true),
  ('tc-noemail', 'shopkiosk', NULL, 'placeholder-not-a-hash', 'Shop', 'Kiosk', 'technician', 'employee', true, NULL, NULL,
   NULL, '{}', NULL, false, NULL, NULL, '09:00', '17:00', NULL, 45, true, true, true, true, true, true),
  -- A tracking-only subcontractor: no login, no password, no role; never matched to a ProTech OS person.
  ('tc-sub', 'wiringco', 'crew@wiringco.example', NULL, 'Wiring', 'Crew', NULL, 'subcontractor', false, 'Fictional Wiring LLC', NULL,
   'Wiring Co crew', '{}', NULL, false, NULL, NULL, '09:00', '17:00', NULL, 45, true, true, true, true, true, true);

INSERT INTO public.projects (id, name, client_name, address, status) VALUES
  -- Matches a ProTech OS customer by name + address.
  ('tc-prj-lakeside', 'Lakeside Residence', 'Lakeside Residence', '12 Lake View Road, Exampletown', 'active'),
  -- No ProTech OS customer: listed for review.
  ('tc-prj-hilltop', 'Hilltop Cafe', 'Hilltop Cafe', '400 Summit Ave', 'active'),
  -- An internal job: no client, nothing to match.
  ('tc-prj-shop', 'Shop', NULL, NULL, 'archived');

INSERT INTO public.time_entries (id, user_id, clock_in_time, clock_out_time, location_type, project_id, notes, break_minutes, break_start_time,
  is_manual, latitude, longitude, address) VALUES
  ('tc-te-01', 'tc-casey', '2026-11-30 13:00:00', '2026-11-30 21:30:00', 'on-site', 'tc-prj-lakeside', 'Rack install', 30, NULL, false, 40.6012345, -75.4712345, '12 Lake View Road'),
  ('tc-te-02', 'tc-casey', '2026-12-01 13:05:00', '2026-12-01 17:00:00', 'warehouse', NULL, NULL, 0, NULL, true, NULL, NULL, NULL),
  ('tc-te-03', 'tc-remote', '2026-12-01 14:00:00', '2026-12-01 22:00:00', 'remote', NULL, 'Programming', 15, NULL, false, NULL, NULL, NULL),
  ('tc-te-04', 'tc-sub', '2026-12-02 12:00:00', '2026-12-02 20:00:00', 'on-site', 'tc-prj-hilltop', NULL, 0, NULL, true, NULL, NULL, NULL),
  -- Still clocked in, on a break.
  ('tc-te-05', 'tc-pat', '2026-12-09 13:00:00', NULL, 'service-call', 'tc-prj-hilltop', NULL, 0, '2026-12-09 17:00:00', false, NULL, NULL, NULL);

INSERT INTO public.clock_in_requests (id, user_id, requested_clock_in_time, requested_clock_out_time, break_minutes, location_type, project_id, notes,
  latitude, longitude, address, time_entry_id, status, created_at, reviewed_at, reviewed_by, rejection_reason) VALUES
  ('tc-cir-01', 'tc-casey', '2026-12-01 13:00:00', NULL, NULL, 'warehouse', NULL, 'Forgot to clock in', NULL, NULL, NULL, 'tc-te-02', 'approved',
   '2026-12-01 13:30:00', '2026-12-01 14:00:00', 'tc-office', NULL),
  ('tc-cir-02', 'tc-remote', '2026-12-03 13:00:00', '2026-12-03 21:00:00', 30, 'remote', NULL, 'Record a day', NULL, NULL, NULL, NULL, 'rejected',
   '2026-12-04 09:00:00', '2026-12-04 10:00:00', 'tc-office', 'Was on PTO');

INSERT INTO public.clock_out_requests (id, user_id, time_entry_id, requested_clock_out_time, original_clock_out_time, address, notes, status,
  created_at, reviewed_at, reviewed_by, rejection_reason) VALUES
  ('tc-cor-01', 'tc-casey', 'tc-te-01', '2026-11-30 21:30:00', '2026-11-30 23:00:00', NULL, 'Left at 4:30', 'pending', '2026-12-01 08:00:00', NULL, NULL, NULL);

INSERT INTO public.paychecks (id, user_id, period_start, period_end, hourly_rate, total_minutes, overtime_minutes, pto_minutes, total_pay, notes,
  created_at, created_by, auto_generated, wise_transfer_id, wise_status, wise_currency) VALUES
  ('tc-pay-01', 'tc-casey', '2026-11-08 05:00:00', '2026-11-22 04:59:59', 25, 4800, 120, 0, 2075.00, NULL,
   '2026-11-22 12:00:00', 'tc-office', true, NULL, NULL, 'USD'),
  ('tc-pay-02', 'tc-remote', '2026-11-08 05:00:00', '2026-11-22 04:59:59', 28, 4410, 0, 480, 2282.33, 'Includes one PTO day',
   '2026-11-22 12:00:00', 'tc-office', false, 'fixture-transfer-1', 'outgoing_payment_sent', 'USD');

INSERT INTO public.pto_allowances (id, user_id, year, leave_type, minutes) VALUES
  ('tc-ptoa-01', 'tc-remote', 2026, 'pto', 4800),
  ('tc-ptoa-02', 'tc-remote', 2026, 'sick', 2400);

INSERT INTO public.pto_requests (id, user_id, date, leave_type, source_event_id, minutes, notes, status, review_note, reviewed_by, reviewed_at, created_at) VALUES
  ('tc-ptor-01', 'tc-remote', '2026-11-13', 'pto', NULL, 480, 'Family day', 'approved', NULL, 'tc-office', '2026-11-10 12:00:00', '2026-11-09 12:00:00');

-- account_details may hold bank numbers in old rows (A-TCK-19): never copied.
INSERT INTO public.wise_recipients (id, user_id, wise_recipient_id, name, email, currency, account_type, account_details, created_at) VALUES
  ('tc-wise-01', 'tc-remote', 900001, 'Robin Remote', 'remote@elsewhere.example', 'USD', 'aba', 'fixture-bank-details-not-real', '2026-06-01 12:00:00');

-- Google tokens: never copied (reconnect when Calendar is connected in ProTech OS).
INSERT INTO public.user_calendar_credentials (id, user_id, access_token, refresh_token, expires_at, scope, google_email) VALUES
  ('tc-cal-01', 'tc-ben', 'fixture-google-access-not-real', 'fixture-google-refresh-not-real', '2026-12-01 00:00:00', 'calendar.readonly', 'calendar@protech.example');

-- QuickBooks: the tokens are never copied; the employee map and sync log are kept as history (TCK-179).
INSERT INTO public.quickbooks_tokens (id, realm_id, access_token, refresh_token, access_token_expires_at, refresh_token_expires_at, created_at, updated_at) VALUES
  ('tc-qbt-01', 'fixture-realm', 'fixture-qb-access-not-real', 'fixture-qb-refresh-not-real', '2026-01-01 00:00:00', '2026-04-01 00:00:00', '2025-12-01 00:00:00', '2025-12-01 00:00:00');
INSERT INTO public.quickbooks_employee_map (id, user_id, qb_employee_id, qb_employee_name, created_at) VALUES
  ('tc-qbm-01', 'tc-casey', '55', 'Casey Tech', '2025-12-01 00:00:00');
INSERT INTO public.quickbooks_sync_log (id, period_start, period_end, status, entries_synced, regular_minutes, overtime_minutes, error_message, synced_by, created_at) VALUES
  ('tc-qbl-01', '2025-11-30 05:00:00', '2025-12-14 04:59:59', 'success', 12, 4800, 60, NULL, 'tc-office', '2025-12-15 12:00:00');

INSERT INTO public.app_settings (key, value, updated_at) VALUES
  ('require_time_change_approval', 'false', '2026-03-01 12:00:00'),
  ('paycheck-calculation:tc-pay-01', '{"calculatedOvertimeMinutes":120,"overtimeSource":"calculated"}', '2026-11-22 12:00:00'),
  ('overtime-warning:32:2026-11-29:tc-casey', 'sent', '2026-12-03 18:00:00'),
  ('time-change-audit:00000000-0000-4000-8000-000000000001', '{"event":{"version":1,"id":"00000000-0000-4000-8000-000000000001","timeEntryId":"tc-te-01","action":"updated","actor":{"id":"tc-office","username":"office","displayName":"Front Office","role":"admin"},"source":"application","occurredAt":"2026-12-01T09:00:00.000Z","technician":"Casey T.","before":null,"after":null,"beforeProject":null,"afterProject":null},"status":"delivered","attempts":1,"nextAttemptAt":"2026-12-01T09:00:00.000Z","deliveredAt":"2026-12-01T09:00:01.000Z"}', '2026-12-01 09:00:01');

-- The app's own bot credentials (replaced by ProTech OS bot tokens) and their idempotency records are not copied;
-- the audit list is.
INSERT INTO public.mcp_service_accounts (id, name, token_prefix, token_hash, scopes, created_at, created_by) VALUES
  ('tc-mcp-01', 'GrokBot', 'ttmcp_fix', 'fixture-hash-not-real', '{admin:read,admin:write}', '2026-05-01 09:00:00', 'tc-ben');
INSERT INTO public.mcp_audit_events (id, service_account_id, tool_name, action, target_type, target_id, reason, input_hash, before_data, after_data,
  outcome, error_message, created_at) VALUES
  ('tc-mcpe-01', 'tc-mcp-01', 'update_time_entry', 'update', 'time_entry', 'tc-te-01', 'Fix clock-out', 'fixture-input-hash',
   '{"clockOutTime":"2026-11-30T23:00:00.000Z"}', '{"clockOutTime":"2026-11-30T21:30:00.000Z"}', 'success', NULL, '2026-12-01 10:00:00');
INSERT INTO public.mcp_idempotency_records (id, service_account_id, idempotency_key, input_hash, result, created_at) VALUES
  ('tc-mcpi-01', 'tc-mcp-01', 'fixture-key-1', 'fixture-input-hash', '{"ok":true}', '2026-12-01 10:00:00');

INSERT INTO public.session (sid, sess, expire) VALUES
  ('fixture-session', '{"cookie": {}, "userId": "tc-ben"}', '2036-01-01 00:00:00');
