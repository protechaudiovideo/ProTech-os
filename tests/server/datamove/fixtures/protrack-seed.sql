-- Fictional ProTrack rows for the data-move tests (loaded after protrack-schema.sql, whose pg_dump header
-- empties search_path, so every name is schema-qualified). No real people, mailboxes, tracking numbers,
-- tokens or cookies: password hashes, Gmail tokens, Amazon cookies and push keys are placeholders.

INSERT INTO public.users (id, email, password_hash, first_name, last_name, profile_image_url, role, email_scan_enabled, email_scan_interval,
  last_email_scan, gmail_access_token, gmail_refresh_token, gmail_token_expiry, gmail_email, amazon_session_cookies, amazon_email,
  amazon_connected, last_amazon_sync, amazon_sync_enabled, unifi_session_cookies, unifi_connected, created_at, updated_at) VALUES
  -- Mixed case on purpose: people are matched by lowercased email. The Gmail connection and Amazon cookies are never copied.
  ('pt-user-ben', 'Ben@ProTech.example', 'placeholder-not-a-hash', 'Ben', 'Owner', NULL, 'admin', true, '30min',
   '2026-11-30 14:00:00', 'fixture-gmail-access-not-real', 'fixture-gmail-refresh-not-real', '2026-11-30 15:00:00', 'orders@protech.example',
   'fixture-amazon-cookie-not-real', 'orders@protech.example', true, '2026-10-01 12:00:00', true, 'fixture-unifi-cookie-not-real', false,
   '2025-01-10 09:00:00', '2026-11-30 14:00:00'),
  ('pt-user-casey', 'casey@protech.example', 'placeholder-not-a-hash', 'Casey', 'Tech', NULL, 'technician', false, 'manual',
   NULL, NULL, NULL, NULL, NULL, NULL, NULL, false, NULL, false, NULL, false, '2025-02-01 08:00:00', '2025-02-01 08:00:00'),
  -- Left the company: no ProTech OS user. Still copied (packages and audit rows point at it), without a link.
  ('pt-user-former', 'former.tech@protech.example', 'placeholder-not-a-hash', 'Former', 'Tech', 'https://example.com/avatar.png', 'technician', false, 'manual',
   NULL, NULL, NULL, NULL, NULL, NULL, NULL, false, NULL, false, NULL, false, '2025-03-01 08:00:00', '2025-06-01 08:00:00'),
  -- A row without an email (made by an old sign-up path).
  ('pt-user-noemail', NULL, NULL, 'Warehouse', 'Tablet', NULL, 'technician', false, 'manual',
   NULL, NULL, NULL, NULL, NULL, NULL, NULL, false, NULL, false, NULL, false, '2025-04-01 08:00:00', '2025-04-01 08:00:00');

INSERT INTO public.packages (id, user_id, tracking_number, carrier, name, description, status, estimated_delivery, actual_delivery, current_location,
  from_email, email_subject, amazon_tracking_url, po_number, delivery_location, name_manually_edited, photos, is_archived, processed_location,
  processed_by, last_updated, created_at) VALUES
  ('pkg-01', 'pt-user-ben', '1Z999AA10000000001', 'ups', 'Rack shelves', 'Two 2U shelves', 'processed', '2026-11-20 00:00:00', '2026-11-19 15:30:00', 'Allentown, PA',
   true, 'Your order has shipped', NULL, 'PO-1001', 'Shop', true, '{/objects/uploads/photo-0001,/objects/uploads/photo-0002}', false, 'locker',
   'pt-user-casey', '2026-11-19 16:00:00', '2026-11-15 10:00:00'),
  ('pkg-02', 'pt-user-casey', '9400100000000000000002', 'usps', NULL, NULL, 'in_transit', NULL, NULL, NULL,
   false, NULL, NULL, NULL, NULL, false, '{}', false, NULL, NULL, '2026-11-28 09:00:00', '2026-11-27 09:00:00'),
  -- The same tracking number twice: ProTech OS allows one package per number (A-TRK-07). The older one is copied,
  -- the newer one is reported, never forced in.
  ('pkg-03', 'pt-user-ben', '771000000003', 'fedex', 'Speaker wire', NULL, 'delivered', NULL, '2026-11-25 12:00:00', NULL,
   true, 'Shipment update', NULL, 'PO-1002', NULL, false, '{}', true, NULL, NULL, '2026-11-25 12:00:00', '2026-11-22 08:00:00'),
  ('pkg-04', 'pt-user-former', '771000000003', 'fedex', 'Speaker wire (again)', NULL, 'delivered', NULL, '2026-11-25 12:00:00', NULL,
   true, 'Shipment update', NULL, 'PO-1002', NULL, false, '{/objects/uploads/photo-0004}', false, NULL, NULL, '2026-11-26 12:00:00', '2026-11-24 08:00:00'),
  -- Cleared tracking numbers are blank and may repeat.
  ('pkg-05', 'pt-user-noemail', '', 'amazon', 'Amazon order 111-0000000-0000005', NULL, 'pending', NULL, NULL, NULL,
   true, 'Ordered: "HDMI cable"', 'https://www.amazon.com/progress-tracker/package?orderId=111-0000000-0000005', NULL, NULL, false, '{}', false, NULL, NULL,
   '2026-12-01 09:00:00', '2026-12-01 09:00:00'),
  ('pkg-06', 'pt-user-ben', '', 'other', 'Handwritten box', 'Dropped off by a vendor', 'canceled', NULL, NULL, NULL,
   false, NULL, NULL, NULL, NULL, true, '{}', true, NULL, NULL, '2026-12-02 09:00:00', '2026-12-02 09:00:00');

INSERT INTO public.tracking_events (id, package_id, status, location, latitude, longitude, description, "timestamp", created_at) VALUES
  ('ev-01', 'pkg-01', 'in_transit', 'Philadelphia, PA', NULL, NULL, 'Departed facility', '2026-11-17 22:00:00', '2026-11-17 22:05:00'),
  ('ev-02', 'pkg-01', 'delivered', 'Allentown, PA', '40.6', '-75.5', 'Delivered', '2026-11-19 15:30:00', '2026-11-19 15:35:00'),
  ('ev-03', 'pkg-03', 'delivered', NULL, NULL, NULL, 'Delivered', '2026-11-25 12:00:00', '2026-11-25 12:01:00'),
  ('ev-04', 'pkg-04', 'delivered', NULL, NULL, NULL, 'Delivered', '2026-11-25 12:00:00', '2026-11-26 12:01:00');

INSERT INTO public.labels (id, user_id, name, color, created_at) VALUES
  ('lbl-01', 'pt-user-ben', 'ADI', '#ef4444', '2025-05-01 09:00:00'),
  ('lbl-02', 'pt-user-casey', 'Lakeside job', '#6366f1', '2026-11-01 09:00:00');

INSERT INTO public.package_labels (id, package_id, label_id) VALUES
  ('pl-01', 'pkg-01', 'lbl-01'),
  ('pl-02', 'pkg-01', 'lbl-02'),
  -- The same link twice (the app had no unique rule): copied once.
  ('pl-03', 'pkg-01', 'lbl-01'),
  ('pl-04', 'pkg-04', 'lbl-02');

INSERT INTO public.unassigned_photos (id, user_id, photo_url, notes, created_at) VALUES
  ('up-01', 'pt-user-casey', '/objects/uploads/photo-0100', 'Box with no label', '2026-12-03 10:00:00');

INSERT INTO public.audit_logs (id, user_id, action, entity_type, entity_id, details, ip_address, created_at) VALUES
  ('al-01', 'pt-user-ben', 'gmail_connect', 'gmail', NULL, 'Connected Gmail account', '192.0.2.10', '2025-01-10 09:05:00'),
  ('al-02', 'pt-user-casey', 'process', 'package', 'pkg-01', 'Processed into locker', '192.0.2.11', '2026-11-19 16:00:00'),
  ('al-03', 'pt-user-former', 'create', 'package', 'pkg-04', 'Added package 771000000003', NULL, '2026-11-24 08:00:00');

INSERT INTO public.app_settings (id, slack_notifications_enabled, slack_out_for_delivery_notifications, slack_delivered_notifications,
  slack_pickup_notifications, slack_archive_notifications, slack_photo_notifications, slack_processed_notifications,
  slack_new_package_notifications, photo_required_for_processing, updated_at) VALUES
  ('default', true, false, true, true, false, true, true, false, false, '2026-06-01 12:00:00');

-- Not copied: logins, the app's own MCP credentials and their log, web push, UniFi automation.
INSERT INTO public.sessions (sid, sess, expire) VALUES
  ('fixture-session', '{"cookie": {}, "userId": "pt-user-ben"}', '2027-01-01 00:00:00');
INSERT INTO public.mcp_credentials (id, user_id, name, token_hash, prefix, scopes, created_at) VALUES
  ('mcp-01', 'pt-user-ben', 'GrokBot', 'fixture-hash-not-real', 'ptmcp_fix', '{protrack:read}', '2026-05-01 09:00:00');
INSERT INTO public.mcp_activity (id, credential_id, user_id, tool, outcome, created_at) VALUES
  ('mcpa-01', 'mcp-01', 'pt-user-ben', 'list_packages', 'ok', '2026-05-02 09:00:00');
INSERT INTO public.push_subscriptions (id, user_id, endpoint, p256dh, auth, created_at) VALUES
  ('push-01', 'pt-user-casey', 'https://push.example/fixture', 'fixture-key', 'fixture-auth', '2026-05-01 09:00:00');
INSERT INTO public.unifi_automation (key, owner_user_id, enabled, updated_at) VALUES
  ('global', 'pt-user-ben', false, '2026-05-01 09:00:00');
