-- Fictional ProTech Projects rows for the data-move tests (loaded after projects-schema.sql).
-- No real people, clients, addresses or secrets: example.com-style emails, 555-01xx numbers, placeholder
-- hashes and tokens. The ids that the Inventory fixture (inventory-seed.sql) points at are the same
-- Projects item ids, so the Projects → Inventory links can be checked after both copies.
--
-- People: Ben (mixed-case email, matches a ProTech OS user), Mike (matches when the test adds him),
-- Sam (no ProTech OS user), and a user id that is not in the users table at all (a deleted account).

INSERT INTO public.users (id, email, password, first_name, last_name, role, status, last_login_at, created_at, updated_at) VALUES
  ('a0000000-0000-4000-8000-000000000001', 'Ben@ProTech.example', 'placeholder-not-a-hash', 'Ben', 'Owner', 'admin', 'active', '2025-06-01 08:00:00', '2025-01-02 09:00:00', '2025-06-01 08:00:00'),
  ('a0000000-0000-4000-8000-000000000002', 'sam@subcontractor.example', 'placeholder-not-a-hash', 'Sam', 'Fielder', 'user', 'active', NULL, '2025-02-10 10:00:00', '2025-02-10 10:00:00'),
  ('a0000000-0000-4000-8000-000000000003', 'mike@protech.example', 'placeholder-not-a-hash', 'Mike', 'Tech', 'manager', 'disabled', NULL, '2025-03-01 07:30:00', '2025-03-01 07:30:00');

INSERT INTO public.sessions (sid, sess, expire) VALUES
  ('fixture-session-1', '{"cookie": {"path": "/"}, "userId": "a0000000-0000-4000-8000-000000000001"}', '2026-01-01 00:00:00');

INSERT INTO public.user_roles (id, user_id, role, created_at, updated_at) VALUES
  ('a1000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000001', 'Admin', '2025-01-02 09:00:00', '2025-01-02 09:00:00');

INSERT INTO public.mcp_credentials (id, name, prefix, token_hash, scopes, owner_id, expires_at, revoked_at, created_at) VALUES
  ('a2000000-0000-4000-8000-000000000001', 'Bot', 'fixture0', '0000000000000000000000000000000000000000000000000000000000000000', '{read,write}', 'a0000000-0000-4000-8000-000000000001', NULL, NULL, '2025-04-01 12:00:00+00');
INSERT INTO public.mcp_audit (credential_id, event, tool, outcome, created_at) VALUES
  ('a2000000-0000-4000-8000-000000000001', 'tool_call', 'list_projects', 'success', '2025-04-02 12:00:00+00');
INSERT INTO public.mcp_rate_limits (key, window_start, count) VALUES ('fixture-window', '2025-04-02 12:00:00+00', 3);

-- Dropdown lists, plus the reserved app_setting row that holds the package-sync switch.
INSERT INTO public.dropdown_options (id, type, value, color, sort_order, is_active, created_at, updated_at) VALUES
  ('d0000000-0000-4000-8000-000000000001', 'status', 'Not Ordered', NULL, 1, true, '2025-01-02 09:00:00', '2025-01-02 09:00:00'),
  ('d0000000-0000-4000-8000-000000000002', 'status', 'Inventory', 'blue', 2, true, '2025-01-02 09:00:00', '2025-03-04 10:00:00'),
  ('d0000000-0000-4000-8000-000000000003', 'status', 'Van', 'green', 7, true, '2025-01-02 09:00:00', '2025-01-02 09:00:00'),
  ('d0000000-0000-4000-8000-000000000004', 'status', 'Returned', 'red', 9, true, '2025-01-02 09:00:00', '2025-01-02 09:00:00'),
  ('d0000000-0000-4000-8000-000000000005', 'pickup_location', 'Locker', NULL, 2, true, '2025-01-02 09:00:00', '2025-01-02 09:00:00'),
  ('d0000000-0000-4000-8000-000000000006', 'vendor', 'Old Supplier', NULL, 9, false, '2025-01-02 09:00:00', '2025-05-05 09:00:00'),
  ('system-package-sync-enabled', 'app_setting', 'package_sync_enabled', NULL, 0, false, '2025-02-01 09:00:00', '2025-02-01 09:00:00');

INSERT INTO public.feature_settings (id, enabled, updated_at) VALUES
  ('inventory_app', true, '2025-01-02 09:00:00'),
  ('inventory_webhook', true, '2025-01-02 09:00:00'),
  ('package_tracker_app', true, '2025-01-02 09:00:00'),
  ('ai_checklist', false, '2025-05-20 16:00:00'),
  ('manuals', true, '2025-01-02 09:00:00');

-- Projects: one whose client is a ProTech OS customer (the test adds it), one whose client is not, and
-- an internal job with no client details at all.
INSERT INTO public.projects (id, name, project_date, notes, scope_of_work, client_name, site_address, client_phone, client_email, company_cam_url,
  wifi_current_name, wifi_current_password, wifi_change_requested, wifi_new_name, wifi_new_password, calendar_last_sync_at, status, created_by_id,
  dtools_project_id, dtools_project_number, dtools_last_sync_at, created_at, updated_at) VALUES
  ('b0000000-0000-4000-8000-000000000001', 'Lakeside Theater', '2025-05-01', 'Gate code in the office', 'Install 7.2 theater', 'Lakeside Residence', '12 Lake Rd, Springfield',
   '(215) 555-0101', 'Owner@Lakeside.example', 'https://app.companycam.example/projects/1', 'Lakeside-Guest', 'fixture-wifi-pass', true, 'Lakeside-AV', 'fixture-wifi-new',
   NULL, 'Active', 'a0000000-0000-4000-8000-000000000001', 'dtools-fixture-1001', 'P-1001', '2025-05-02 06:00:00', '2025-05-01 09:00:00.123456', '2025-06-03 11:00:00'),
  ('b0000000-0000-4000-8000-000000000002', 'Hillcrest Office', '2025-04-10', NULL, NULL, 'Hillcrest Dental', '400 Hill St, Springfield',
   '(610) 555-0199', 'office@hillcrest.example', NULL, NULL, NULL, false, NULL, NULL,
   NULL, 'Completed', 'a0000000-0000-4000-8000-000000000002', NULL, NULL, NULL, '2025-04-10 08:00:00', '2025-06-02 15:00:00'),
  ('b0000000-0000-4000-8000-000000000003', 'Shop stock check', NULL, NULL, NULL, NULL, NULL,
   NULL, NULL, NULL, NULL, NULL, false, NULL, NULL,
   NULL, 'Active', NULL, NULL, NULL, NULL, '2025-06-01 07:00:00', '2025-06-04 07:00:00');

INSERT INTO public.project_documents (id, project_id, file_name, storage_key, category, mime_type, file_size, uploaded_by, uploaded_by_name, created_at) VALUES
  ('b1000000-0000-4000-8000-000000000001', 'b0000000-0000-4000-8000-000000000001', 'floor-plan.pdf', 'project-documents/b0000000-0000-4000-8000-000000000001/1714550000000-floor-plan.pdf',
   'Floor Plan', 'application/pdf', 20480, 'a0000000-0000-4000-8000-000000000001', 'Ben Owner', '2025-05-01 10:00:00');

INSERT INTO public.technician_checklists (id, project_id, sections, source_scope, source_hash, status, generation_version, revision, generation_error, generated_at, updated_by, created_at, updated_at) VALUES
  ('b2000000-0000-4000-8000-000000000001', 'b0000000-0000-4000-8000-000000000001',
   '[{"id": "s1", "title": "Theater", "why": "Install 7.2 theater", "whyInferred": false, "tasks": [{"id": "t1", "text": "Mount the screen", "completed": true}, {"id": "t2", "text": "Run speaker wire", "completed": false}]}]',
   'Install 7.2 theater', 'fixture-hash', 'draft', 'v2', 'fixture-revision-1', NULL, '2025-05-02 06:05:00', 'a0000000-0000-4000-8000-000000000003', '2025-05-02 06:05:00', '2025-05-03 09:00:00');

-- Items. I1 and I2 have reserved copies in Inventory (items.source_item_id); I3 was deducted from Inventory
-- stock (ledger D1) but the outbox never heard back; I5 has a pending deduction (explicit link to stock).
INSERT INTO public.items (id, project_id, "group", location, system, item_type, item_name, item_description, qty_required, qty_ordered, qty_from_locker,
  pickup_location_1, pickup_location_2, last_updated_status_1, last_updated_status_2, status_1_updated_at, status_2_updated_at, in_bin_ready, bin_label,
  install_location, installed, serial_mac_ip, cost_per_unit, discount, extended_cost, warranty_return_window, invoice_po_number, comments,
  inventory_reserved_note, backend, brand, category, who_supplies_item, vendor, order_date, estimated_arrival_date, actual_arrival_date, model_part_sku,
  tested_provisioned, updated_by_user_id, created_at, updated_at) VALUES
  ('c0000000-0000-4000-8000-000000000001', 'b0000000-0000-4000-8000-000000000001', 'AUDIO', 'Theater', 'Audio', 'Equipment', 'Sonos Amp', 'Amplifier', 1, 1, 0,
   'Locker', NULL, 'Van', NULL, '2025-06-03 10:00:00', NULL, 'Yes', 'B1', 'Rack', 'No', 'MAC 00:00:5e:00:53:01', 499.00, 0.00, 499.00, '30 days', 'PO-1', NULL,
   'Reserved for Lakeside Theater. Not available', NULL, 'Sonos', 'Speakers', 'ProTech', 'SnapAV', '2025-05-02', '2025-05-06', '2025-05-06', 'SONOS-AMP',
   'No', 'a0000000-0000-4000-8000-000000000001', '2025-05-01 09:05:00', '2025-06-03 10:00:00'),
  ('c0000000-0000-4000-8000-000000000002', 'b0000000-0000-4000-8000-000000000001', 'VIDEO', 'Theater', 'Video', 'Equipment', 'Wall mount', NULL, 2, 2, 0,
   NULL, NULL, 'Locker', NULL, NULL, NULL, 'No', NULL, NULL, 'No', NULL, 89.99, 10.00, 169.98, NULL, NULL, 'Client wants black',
   'Reserved for Lakeside Theater. Not available. Origin unknown. Location unconfirmed', NULL, 'Sanus', 'Mounts', 'ProTech', 'SnapAV', NULL, NULL, NULL, 'MOUNT-75',
   'No', 'a0000000-0000-4000-8000-000000000002', '2025-05-01 09:06:00', '2025-06-01 08:00:00'),
  ('c0000000-0000-4000-8000-000000000003', 'b0000000-0000-4000-8000-000000000002', 'AUDIO', 'Front desk', 'Audio', 'Equipment', 'Sonos Amp', NULL, 1, 1, 0,
   NULL, NULL, 'Van', NULL, '2025-06-02 15:00:00', NULL, 'Yes', NULL, NULL, 'Yes', NULL, 499.00, 0.00, 499.00, NULL, NULL, NULL,
   NULL, NULL, 'Sonos', NULL, 'ProTech', NULL, NULL, NULL, NULL, 'SONOS-AMP',
   'Yes', 'a0000000-0000-4000-8000-0000000000ff', '2025-04-10 08:10:00', '2025-06-02 15:00:00'),
  ('c0000000-0000-4000-8000-000000000004', 'b0000000-0000-4000-8000-000000000002', 'NETWORK', 'Front desk', 'Network', 'Sundries', 'Cat6 Cable', '500 ft', 500, 0, 0,
   NULL, NULL, 'Inventory', NULL, NULL, NULL, 'N/A', NULL, NULL, 'N/A', NULL, 0.35, 0.00, 175.00, NULL, NULL, NULL,
   NULL, NULL, NULL, NULL, 'ProTech', NULL, NULL, NULL, NULL, NULL,
   'N/A', NULL, '2025-04-10 08:11:00', '2025-04-10 08:11:00'),
  ('c0000000-0000-4000-8000-000000000005', 'b0000000-0000-4000-8000-000000000003', NULL, NULL, NULL, 'Equipment', 'Sonos Amp', NULL, 2, 0, 0,
   NULL, NULL, 'Van', NULL, '2025-06-04 07:00:00', NULL, 'No', NULL, NULL, 'No', NULL, 499.00, 0.00, 998.00, NULL, NULL, NULL,
   NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'SONOS-AMP',
   'No', 'a0000000-0000-4000-8000-000000000001', '2025-06-01 07:05:00', '2025-06-04 07:00:00');

INSERT INTO public.item_activity_log (id, item_id, user_id, user_name, field_name, old_value, new_value, change_type, created_at) VALUES
  ('c1000000-0000-4000-8000-000000000001', 'c0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000001', 'Ben Owner', 'lastUpdatedStatus1', 'Locker', 'Van', 'update', '2025-06-03 10:00:00'),
  ('c1000000-0000-4000-8000-000000000002', 'c0000000-0000-4000-8000-000000000003', 'a0000000-0000-4000-8000-000000000002', 'Sam Fielder', 'lastUpdatedStatus1', 'Inventory', 'Van', 'update', '2025-06-02 15:00:00'),
  ('c1000000-0000-4000-8000-000000000003', 'c0000000-0000-4000-8000-000000000004', NULL, NULL, 'itemName', NULL, 'Cat6 Cable', 'create', '2025-04-10 08:11:00');

INSERT INTO public.item_comments (id, item_id, user_id, user_name, content, created_at) VALUES
  ('c2000000-0000-4000-8000-000000000001', 'c0000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-000000000003', 'Mike Tech', 'Black finish confirmed', '2025-05-20 12:00:00');

INSERT INTO public.product_manuals (id, name, file_name, file_url, file_size, uploaded_by, created_at) VALUES
  ('c3000000-0000-4000-8000-000000000001', 'Sonos Amp', 'Sonos_Amp.pdf', '/os-manuals/manuals/1714550000000-abc123-Sonos_Amp.pdf', 102400, 'a0000000-0000-4000-8000-000000000001', '2025-05-01 11:00:00'),
  ('c3000000-0000-4000-8000-000000000002', 'Sanus mount guide', 'https://manuals.example.com/mount.pdf', 'https://manuals.example.com/mount.pdf', NULL, NULL, '2025-05-01 11:05:00');

INSERT INTO public.item_manuals (id, item_id, manual_id, match_score, created_at) VALUES
  ('c4000000-0000-4000-8000-000000000001', 'c0000000-0000-4000-8000-000000000001', 'c3000000-0000-4000-8000-000000000001', 0.92, '2025-05-01 11:01:00'),
  ('c4000000-0000-4000-8000-000000000002', 'c0000000-0000-4000-8000-000000000002', 'c3000000-0000-4000-8000-000000000002', NULL, '2025-05-01 11:06:00');

INSERT INTO public.dtools_import_settings (id, enabled, baseline_established_at, next_check_at, last_checked_at, last_successful_at, last_error, updated_at) VALUES
  ('dtools-auto-import', false, '2025-03-01 00:00:00', '2025-06-05 12:00:00', '2025-06-05 00:00:00', '2025-06-05 00:00:00', NULL, '2025-06-05 00:00:00');
INSERT INTO public.dtools_import_baseline (dtools_project_id, last_seen_at, baseline_at, last_system_state, last_stage_group, last_stage, last_is_archived, last_is_actual_project, auto_import_eligible, import_consumed) VALUES
  ('dtools-fixture-1001', '2025-06-05 00:00:00', '2025-03-01 00:00:00', 'Active', 'Install', 'Rough-in', false, true, false, true),
  ('dtools-fixture-1002', '2025-06-05 00:00:00', '2025-03-01 00:00:00', 'Active', 'Sales', 'Proposal', false, false, false, false);
INSERT INTO public.dtools_import_runs (id, trigger, status, started_at, completed_at, projects_seen, candidates, imported, skipped, error, details) VALUES
  ('d1000000-0000-4000-8000-000000000001', 'manual', 'succeeded', '2025-05-02 06:00:00', '2025-05-02 06:00:05', 2, 1, 1, 0, NULL, '{"imported": ["dtools-fixture-1001"]}');

INSERT INTO public.admin_audit_logs (id, actor_id, actor_name, target_user_id, target_user_name, action, details, created_at) VALUES
  ('d2000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000001', 'Ben Owner', 'a0000000-0000-4000-8000-000000000003', 'Mike Tech', 'disable', NULL, '2025-05-10 09:00:00'),
  ('d2000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-000000000002', 'Sam Fielder', NULL, NULL, 'feature_toggle', 'ai_checklist: off', '2025-05-20 16:00:00'),
  ('d2000000-0000-4000-8000-000000000003', 'unknown', NULL, NULL, NULL, 'scope_refresh', 'dtools-fixture-1001', '2025-05-21 16:00:00');

-- The Inventory outbox: O1 (I3) was applied by Inventory but its answer was lost, so it is still pending;
-- O2 (I5) is a new event; O3 (I1) was delivered.
INSERT INTO public.inventory_deduction_outbox (id, project_item_id, event_kind, deduct_cycle, pending_departure, project_id, from_status, to_status, payload,
  attempts, next_attempt_at, last_error, last_http_status, delivered_at, result, created_at, updated_at) VALUES
  ('e0000000-0000-4000-8000-000000000001', 'c0000000-0000-4000-8000-000000000003', 'deduct', 1,
   '{"projectItemId": "c0000000-0000-4000-8000-000000000003", "projectId": "b0000000-0000-4000-8000-000000000002", "projectName": "Hillcrest Office", "itemName": "Sonos Amp", "modelPartSku": "SONOS-AMP", "quantity": 1, "fromStatus": "Inventory", "toStatus": "Van", "actorName": "Sam Fielder", "occurredAt": "2025-06-02T15:00:00.000Z"}',
   'b0000000-0000-4000-8000-000000000002', 'Inventory', 'Van',
   '{"eventKind": "deduct", "deductCycle": 1, "eventId": "e0000000-0000-4000-8000-000000000001", "projectItemId": "c0000000-0000-4000-8000-000000000003", "projectId": "b0000000-0000-4000-8000-000000000002", "projectName": "Hillcrest Office", "itemName": "Sonos Amp", "modelPartSku": "SONOS-AMP", "quantity": 1, "fromStatus": "Inventory", "toStatus": "Van", "actorName": "Sam Fielder", "occurredAt": "2025-06-02T15:00:00.000Z"}',
   1, '2025-06-02 15:01:00+00', 'Network error or timeout', NULL, NULL, NULL, '2025-06-02 15:00:00+00', '2025-06-02 15:00:10+00'),
  ('e0000000-0000-4000-8000-000000000002', 'c0000000-0000-4000-8000-000000000005', 'deduct', 1,
   '{"projectItemId": "c0000000-0000-4000-8000-000000000005", "projectId": "b0000000-0000-4000-8000-000000000003", "projectName": "Shop stock check", "itemName": "Sonos Amp", "modelPartSku": "SONOS-AMP", "quantity": 2, "fromStatus": "Inventory", "toStatus": "Van", "actorName": "Ben Owner", "occurredAt": "2025-06-04T07:00:00.000Z"}',
   'b0000000-0000-4000-8000-000000000003', 'Inventory', 'Van',
   '{"eventKind": "deduct", "deductCycle": 1, "eventId": "e0000000-0000-4000-8000-000000000002", "projectItemId": "c0000000-0000-4000-8000-000000000005", "projectId": "b0000000-0000-4000-8000-000000000003", "projectName": "Shop stock check", "itemName": "Sonos Amp", "modelPartSku": "SONOS-AMP", "quantity": 2, "fromStatus": "Inventory", "toStatus": "Van", "actorName": "Ben Owner", "occurredAt": "2025-06-04T07:00:00.000Z"}',
   0, '2025-06-04 07:00:00+00', NULL, NULL, NULL, NULL, '2025-06-04 07:00:00+00', '2025-06-04 07:00:00+00'),
  ('e0000000-0000-4000-8000-000000000003', 'c0000000-0000-4000-8000-000000000001', 'deduct', 1,
   NULL, 'b0000000-0000-4000-8000-000000000001', 'Locker', 'Van',
   '{"eventKind": "deduct", "deductCycle": 1, "eventId": "e0000000-0000-4000-8000-000000000003", "projectItemId": "c0000000-0000-4000-8000-000000000001", "projectId": "b0000000-0000-4000-8000-000000000001", "projectName": "Lakeside Theater", "itemName": "Sonos Amp", "modelPartSku": "SONOS-AMP", "quantity": 1, "fromStatus": "Locker", "toStatus": "Van", "actorName": "Ben Owner", "occurredAt": "2025-06-03T10:00:00.000Z"}',
   1, '2025-06-03 10:00:00+00', NULL, 200, '2025-06-03 10:00:02+00', 'needs_match', '2025-06-03 10:00:00+00', '2025-06-03 10:00:02+00');

-- Package sync: explicit links and their state. Neither table has an id column; each row is identified by
-- its (package_id, project_item_id) pair, so the copy pages over the pair: one package links several items,
-- one item several packages, and one package id has a quote and a comma in it.
INSERT INTO public.package_item_links (package_id, project_item_id, set_by, created_at) VALUES
  ('pkg-fixture-1', 'c0000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-000000000001', '2025-05-15 09:00:00+00'),
  ('pkg-fixture-1', 'c0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000002', '2025-05-15 09:05:00+00'),
  ('pkg-fixture-2', 'c0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000001', '2025-05-18 10:00:00+00'),
  ('pkg-fixture-2', 'c0000000-0000-4000-8000-000000000005', 'a0000000-0000-4000-8000-0000000000ff', '2025-06-01 07:10:00+00'),
  ('pkg-fixture-3', 'c0000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-000000000003', '2025-05-20 12:30:00+00'),
  ('pkg "quoted", 4', 'c0000000-0000-4000-8000-000000000003', 'a0000000-0000-4000-8000-000000000001', '2025-04-12 08:00:00+00');
INSERT INTO public.package_sync_state (package_id, project_item_id, last_package_status, last_target_status, applied_at) VALUES
  ('pkg-fixture-1', 'c0000000-0000-4000-8000-000000000002', 'delivered', 'Delivered', '2025-05-16 09:00:00+00'),
  ('pkg-fixture-1', 'c0000000-0000-4000-8000-000000000001', 'in_transit', 'In Transit', '2025-05-16 09:00:00+00'),
  ('pkg-fixture-2', 'c0000000-0000-4000-8000-000000000001', 'delivered', 'Delivered', '2025-05-19 09:00:00+00'),
  ('pkg-fixture-2', 'c0000000-0000-4000-8000-000000000005', 'label_created', NULL, NULL),
  ('pkg "quoted", 4', 'c0000000-0000-4000-8000-000000000003', 'delivered', 'Delivered', '2025-04-14 09:00:00+00');
INSERT INTO public.package_sync_log (id, run_id, trigger, project_id, package_id, project_item_id, decision, reason, from_status, to_status, created_at) VALUES
  ('e1000000-0000-4000-8000-000000000001', 'run-fixture-1', 'sweep', 'b0000000-0000-4000-8000-000000000001', 'pkg-fixture-1', 'c0000000-0000-4000-8000-000000000002', 'applied', 'explicit link', 'Ordered/Not Shipped', 'Delivered', '2025-05-16 09:00:00+00');
