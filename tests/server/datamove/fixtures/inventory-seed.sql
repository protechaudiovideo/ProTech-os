-- Fictional ProTech Inventory rows for the data-move tests (loaded after inventory-schema.sql).
-- No real people, numbers or secrets: example.com-style emails, 555-01xx numbers, placeholder hashes,
-- tokens and keys. Projects item and project ids (c0…, b0…, e0…) are the ones in projects-seed.sql, so
-- the Projects → Inventory links (reserved copies, the deduction ledger, explicit links, review flags) can
-- be checked after both copies.

INSERT INTO public.users (id, name, email, password_hash, role, is_disabled, created_at, last_login_at, reset_token, reset_token_expiry) VALUES
  ('11111111-0000-4000-8000-000000000001', 'Ben Owner', 'ben@protech.example', 'placeholder-not-a-hash', 'admin', false, '2025-01-05 09:00:00', '2025-06-01 08:00:00', NULL, NULL),
  ('11111111-0000-4000-8000-000000000002', 'Taylor Tech', 'taylor@contractor.example', 'placeholder-not-a-hash', 'technician', false, '2025-02-01 09:00:00', NULL, 'fixture-reset-token', '2025-02-02 09:00:00');

INSERT INTO public.session (sid, sess, expire) VALUES
  ('fixture-session-1', '{"cookie": {"path": "/"}, "userId": "11111111-0000-4000-8000-000000000001"}', '2026-01-01 00:00:00');

INSERT INTO public.mcp_tokens (id, user_id, name, token_hash, created_at, expires_at, revoked_at, oauth_grant_id) VALUES
  ('12000000-0000-4000-8000-000000000001', '11111111-0000-4000-8000-000000000001', 'Bot', 'fixture-token-hash-1', '2025-03-01 09:00:00', '2026-03-01 09:00:00', NULL, NULL);
INSERT INTO public.oauth_clients (id, name, redirect_uris, token_endpoint_auth_method, secret_hash, created_at) VALUES
  ('13000000-0000-4000-8000-000000000001', 'Fixture client', '["https://client.example.com/callback"]', 'none', NULL, '2025-03-01 09:00:00');
INSERT INTO public.conversations (id, title, created_at) VALUES (1, 'Unused template chat', '2025-01-05 09:00:00');
INSERT INTO public.messages (id, conversation_id, role, content, created_at) VALUES (1, 1, 'user', 'hello', '2025-01-05 09:00:00');

-- Settings: the Slack URL and the ClickSend key are placeholders.
INSERT INTO public.app_settings (id, allowed_email_domain, lock_timeout_seconds, slack_webhook_url, slack_enabled, slack_channel_name, icon_color,
  sms_enabled, clicksend_username, clicksend_api_key, clicksend_number) VALUES
  (1, 'protech.example', 60, 'https://hooks.example.invalid/fixture', true, '#inventory', '#1f6feb', false, 'fixture-user', 'fixture-key-not-real', '2155550100');

-- Locations: a van, the warehouse, and the special "Projects" location that holds reserved stock.
INSERT INTO public.locations (id, type, name, slug, icon_color, sort_order) VALUES
  ('21000000-0000-4000-8000-000000000001', 'van', 'Van Stock', 'van-stock', '#22c55e', 0),
  ('21000000-0000-4000-8000-000000000002', 'warehouse', 'Warehouse', 'warehouse', NULL, 1),
  ('21000000-0000-4000-8000-000000000003', 'warehouse', 'Projects', 'projects', '#f59e0b', 2);

INSERT INTO public.folders (id, location_id, parent_folder_id, name, slug, icon, icon_color, sort_order) VALUES
  ('22000000-0000-4000-8000-000000000001', '21000000-0000-4000-8000-000000000001', NULL, 'Networking', 'networking', 'wifi', NULL, 0),
  ('22000000-0000-4000-8000-000000000002', '21000000-0000-4000-8000-000000000002', NULL, 'Shelf A', 'shelf-a', NULL, NULL, 0),
  ('22000000-0000-4000-8000-000000000003', '21000000-0000-4000-8000-000000000002', '22000000-0000-4000-8000-000000000002', 'Bin 2', 'bin-2', NULL, '#ef4444', 1),
  ('22000000-0000-4000-8000-000000000004', '21000000-0000-4000-8000-000000000003', NULL, 'Lakeside Theater', 'lakeside-theater', NULL, NULL, 0);

INSERT INTO public.folder_groups (id, folder_id, name, sort_order) VALUES
  ('23000000-0000-4000-8000-000000000001', '22000000-0000-4000-8000-000000000002', 'Amps', 0);
INSERT INTO public.folder_sections (id, folder_id, name, sort_order) VALUES
  ('24000000-0000-4000-8000-000000000001', '22000000-0000-4000-8000-000000000001', 'Top shelf', 0);

-- Stock. inv4 and inv5 are the reserved copies of Projects items I1 and I2 (source_item_id); inv4 came
-- from Shelf A, inv5's origin is unknown.
INSERT INTO public.items (id, folder_id, group_id, origin_folder_id, name, category, quantity, low_stock_threshold, low_stock_length_ft, wire_length_ft,
  consumable_status, wire_notes, cost, sale_price, tags, image_url, barcode, group_name, variant_label, condition, is_ordered, low_stock_dismissed,
  source_item_id, project_status, sundry_tracking_mode, sort_order, updated_at, created_at) VALUES
  ('25000000-0000-4000-8000-000000000001', '22000000-0000-4000-8000-000000000002', '23000000-0000-4000-8000-000000000001', NULL, 'Sonos Amp', 'device', 5, 2, NULL, NULL,
   NULL, NULL, 499.00, 699.00, '{amp,sonos}', '/uploads/1714550000000-sonos-amp.jpg', '0123456789012', 'Amps', 'Black', 'brand_new', false, false,
   NULL, NULL, 'status', 0, '2025-06-02 15:00:05', '2025-01-10 09:00:00'),
  ('25000000-0000-4000-8000-000000000002', '22000000-0000-4000-8000-000000000001', NULL, NULL, 'Cat6 Cable', 'wire', 0, NULL, 100.00, 850.50,
   NULL, 'Blue, plenum', 0.35, NULL, '{cable}', NULL, NULL, NULL, NULL, NULL, false, false,
   NULL, NULL, 'status', 1, '2025-05-01 09:00:00', '2025-01-10 09:00:00'),
  ('25000000-0000-4000-8000-000000000003', '22000000-0000-4000-8000-000000000001', NULL, NULL, 'Keystone jacks', 'consumable', 0, NULL, NULL, NULL,
   'low', NULL, 1.20, NULL, NULL, NULL, NULL, NULL, NULL, NULL, true, false,
   NULL, NULL, 'status', 2, '2025-05-01 09:00:00', '2025-01-10 09:00:00'),
  ('25000000-0000-4000-8000-000000000004', '22000000-0000-4000-8000-000000000004', NULL, '22000000-0000-4000-8000-000000000002', 'Sonos Amp', 'device', 1, NULL, NULL, NULL,
   NULL, NULL, 499.00, NULL, NULL, NULL, NULL, NULL, NULL, 'brand_new', false, false,
   'c0000000-0000-4000-8000-000000000001', 'van', 'status', 0, '2025-06-03 10:00:01', '2025-05-20 09:00:00'),
  ('25000000-0000-4000-8000-000000000005', '22000000-0000-4000-8000-000000000004', NULL, NULL, 'Wall mount', 'equipment', 2, NULL, NULL, NULL,
   NULL, NULL, 89.99, NULL, NULL, NULL, NULL, NULL, NULL, NULL, false, false,
   'c0000000-0000-4000-8000-000000000002', 'locker', 'status', 1, '2025-06-01 08:00:01', '2025-05-20 09:00:00'),
  ('25000000-0000-4000-8000-000000000006', '22000000-0000-4000-8000-000000000003', NULL, NULL, 'Wall mount', 'equipment', 4, 2, NULL, NULL,
   NULL, NULL, 89.99, 149.00, NULL, NULL, NULL, NULL, NULL, 'used', false, true,
   NULL, NULL, 'quantity', 0, '2025-05-01 09:00:00', '2025-01-10 09:00:00');

INSERT INTO public.audit_logs (id, user_id, action, entity_type, entity_id, entity_name, location_path, before_values, after_values, created_at) VALUES
  ('26000000-0000-4000-8000-000000000001', '11111111-0000-4000-8000-000000000001', 'update', 'item', '25000000-0000-4000-8000-000000000001', 'Sonos Amp', 'Warehouse › Shelf A', '{"quantity": 6}', '{"quantity": 5}', '2025-06-02 15:00:05'),
  ('26000000-0000-4000-8000-000000000002', '11111111-0000-4000-8000-000000000002', 'create', 'item', '25000000-0000-4000-8000-000000000003', 'Keystone jacks', 'Van Stock › Networking', NULL, '{"name": "Keystone jacks", "category": "consumable"}', '2025-01-10 09:00:00'),
  ('26000000-0000-4000-8000-000000000003', NULL, 'project_deduction_applied', 'project_deduction', '27000000-0000-4000-8000-000000000001', 'Sonos Amp', NULL, '{"quantity": 6}', '{"quantity": 5, "projectItemId": "c0000000-0000-4000-8000-000000000003"}', '2025-06-02 15:00:05');

-- The deduction ledger: D1 is I3's applied cycle 1 (the event the Projects outbox still has pending);
-- D2 is I1's cycle 1, which needed a match.
INSERT INTO public.project_inventory_deductions (id, project_item_id, deduct_cycle, project_id, project_name, item_name, model_part_sku, from_status, to_status,
  requested_qty, inventory_item_id, qty_before, qty_after, result, reason, actor_name, source_event_id, attempts, restored_qty, restored_at, restore_event_id,
  restore_audit_id, restore_event_ids, created_at, updated_at) VALUES
  ('27000000-0000-4000-8000-000000000001', 'c0000000-0000-4000-8000-000000000003', 1, 'b0000000-0000-4000-8000-000000000002', 'Hillcrest Office', 'Sonos Amp', 'SONOS-AMP',
   'Inventory', 'Van', 1, '25000000-0000-4000-8000-000000000001', 6, 5, 'applied', 'explicit_link', 'Sam Fielder', 'e0000000-0000-4000-8000-000000000001', 1,
   NULL, NULL, NULL, NULL, '["fixture-revert-1"]', '2025-06-02 15:00:05', '2025-06-02 15:00:05'),
  ('27000000-0000-4000-8000-000000000002', 'c0000000-0000-4000-8000-000000000001', 1, 'b0000000-0000-4000-8000-000000000001', 'Lakeside Theater', 'Sonos Amp', 'SONOS-AMP',
   'Locker', 'Van', 1, NULL, NULL, NULL, 'needs_match', 'No matching item; candidates: []', 'Ben Owner', 'e0000000-0000-4000-8000-000000000003', 1,
   NULL, NULL, NULL, NULL, NULL, '2025-06-03 10:00:01', '2025-06-03 10:00:01');

INSERT INTO public.project_item_inventory_links (project_item_id, inventory_item_id, set_by, created_at) VALUES
  ('c0000000-0000-4000-8000-000000000003', '25000000-0000-4000-8000-000000000001', 'Ben Owner', '2025-06-01 09:00:00'),
  ('c0000000-0000-4000-8000-000000000005', '25000000-0000-4000-8000-000000000001', 'Ben Owner', '2025-06-03 09:00:00');

-- Review flags: an open reserved-stock conflict on I2 and a resolved revert flag on I3.
INSERT INTO public.project_deduction_flags (id, project_item_id, kind, ledger_id, source_event_id, from_status, to_status, actor_name, details, created_at, resolved_at) VALUES
  ('28000000-0000-4000-8000-000000000001', 'c0000000-0000-4000-8000-000000000002', 'reserved_conflict', NULL, 'reserved_conflict:fixture-1', 'Inventory', 'Van', 'Ben Owner',
   '{"itemId": "25000000-0000-4000-8000-000000000005", "reservingProjectName": "Lakeside Theater", "projectName": "Hillcrest Office", "itemName": "Wall mount", "requestedQuantity": 1, "stockChanged": false}',
   '2025-06-01 08:00:02', NULL),
  ('28000000-0000-4000-8000-000000000002', 'c0000000-0000-4000-8000-000000000003', 'revert', '27000000-0000-4000-8000-000000000001', 'fixture-revert-1', 'Van', 'Inventory', 'Sam Fielder',
   '{"projectId": "b0000000-0000-4000-8000-000000000002", "projectName": "Hillcrest Office", "itemName": "Sonos Amp", "quantity": 1, "stockRestored": false}',
   '2025-06-02 16:00:00', '2025-06-02 17:00:00');

INSERT INTO public.alert_outbox (flag_id, payload, status, attempts, next_attempt_at, last_error, sent_at, created_at) VALUES
  ('28000000-0000-4000-8000-000000000001', '{"flagId":"28000000-0000-4000-8000-000000000001","projectName":"Hillcrest Office","itemName":"Wall mount"}', 'sent', 1,
   '2025-06-01 08:00:02+00', NULL, '2025-06-01 08:00:03+00', '2025-06-01 08:00:02+00');

INSERT INTO public.sms_approved_numbers (id, phone, label, created_at) VALUES
  ('29000000-0000-4000-8000-000000000001', '+12155550142', 'Shop phone', '2025-02-01 09:00:00');
INSERT INTO public.sms_logs (id, message_id, sender_phone, message_body, status, rejection_reason, parsed_intent, result, audit_log_id, created_at) VALUES
  ('2a000000-0000-4000-8000-000000000001', 'fixture-msg-1', '+12155550142', 'add 2 keystone jacks to the van', 'accepted', NULL,
   '{"action": "add", "quantity": 2, "rawItemText": "keystone jacks", "location": "van", "confidence": "high", "needsClarification": false}',
   '{"itemId": "25000000-0000-4000-8000-000000000003", "after": 2}', '26000000-0000-4000-8000-000000000002', '2025-03-01 12:00:00'),
  ('2a000000-0000-4000-8000-000000000002', NULL, '+12155550177', 'hello?', 'rejected', 'sender not approved', NULL, NULL, NULL, '2025-03-02 12:00:00');

INSERT INTO public.voice_aliases (id, spoken_name, canonical_name, created_at) VALUES
  ('2b000000-0000-4000-8000-000000000001', 'sonos amp', 'Sonos Amp', '2025-02-01 09:00:00');

SELECT pg_catalog.setval('public.conversations_id_seq', 1, true);
SELECT pg_catalog.setval('public.messages_id_seq', 1, true);
