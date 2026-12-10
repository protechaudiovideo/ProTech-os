-- Fictional Rack Builder rows for the data-move tests (example people and clients only).
-- Ids: users …a0x, devices …b0x, project …c01, rack …c11, versions …c2x, assets …d0x, imports …e0x.

INSERT INTO public.users (id, clerk_id, email, role, created_at) VALUES
  ('00000000-0000-4000-8000-0000000000a1', 'user_fixture_ben', 'Ben@Protech.example', 'admin', '2026-01-05 09:00:00+00'),
  ('00000000-0000-4000-8000-0000000000a2', 'user_fixture_mike', 'mike@protech.example', 'team', '2026-01-06 09:00:00+00'),
  ('00000000-0000-4000-8000-0000000000a3', 'user_fixture_gone', 'gone@oldco.example', 'team', '2026-01-07 09:00:00+00');

-- Two of the app's starter devices (RCK-069, production ids; one edited since) and two added by the team.
INSERT INTO public.devices (id, manufacturer, model, category, ru, width, depth_in, weight_lb, watts, btu_override, poe_draw_w, poe_budget_w, network_ports,
  power_capacity_w, outlet_count, rack_mountable, required_rack_kit, msrp, dealer_cost, product_url, artwork_url, artwork_provenance, notes, verified, aliases,
  archived, created_at, updated_at) VALUES
  ('00000000-0000-4000-8000-0000000000b1', 'Sonos', 'Port', 'control', 1, 'half', 5.5, 1.04, 9, NULL, NULL, NULL, 1, NULL, NULL, true, 'Sonos rack shelf', 449, 337.5,
   'https://www.sonos.com/en-us/shop/port', NULL, NULL, 'Checked against the spec sheet', true, '{}', false, '2026-01-05 09:00:00+00', '2026-02-01 10:00:00+00'),
  ('00000000-0000-4000-8000-0000000000b2', 'Control4', 'CORE 3', 'control', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
   'https://www.control4.com/solutions/products/controllers/', NULL, NULL, 'Unverified starter reference; RU unknown; fixture', false, '{}', false, '2026-01-05 09:00:00+00', '2026-01-05 09:00:00+00'),
  ('00000000-0000-4000-8000-0000000000b3', 'Fixture Audio', 'FA-1000', 'amplification', 2, 'full', 14.25, 22.5, 450, 1200, NULL, NULL, 1, NULL, NULL, true, NULL, 1299.99, 812.5,
   'https://audio.example/fa-1000', '/api/assets/00000000-0000-4000-8000-0000000000d3/content', 'ai', NULL, true, '{FA1000,"FA 1000"}', false, '2026-01-10 09:00:00+00', '2026-01-11 09:00:00+00'),
  ('00000000-0000-4000-8000-0000000000b4', 'Fixture Power', 'FP-8', 'power', 1, 'full', 9, 8, NULL, NULL, NULL, NULL, 2, 1800, 8, true, NULL, 449, 280.25,
   NULL, NULL, NULL, 'Old model', true, '{}', true, '2026-01-12 09:00:00+00', '2026-03-01 09:00:00+00');

INSERT INTO public.projects (id, revision, name, client_name, job_address, dtools_project_number, notes, status, archived, created_at, updated_at) VALUES
  ('00000000-0000-4000-8000-0000000000c1', 4, 'Lakeside rack', 'Lakeside Residence', '12 Example Rd', 'P-1001', '', 'design', false, '2026-02-01 09:00:00+00', '2026-03-01 09:00:00+00');

INSERT INTO public.project_racks (id, project_id, current_version, approved_version) VALUES
  ('00000000-0000-4000-8000-000000000c11', '00000000-0000-4000-8000-0000000000c1', 2, 1);

INSERT INTO public.rack_versions (id, rack_id, version, doc, device_snapshots, totals, findings, unverified_draft, source, actor_id, actor_email, created_at, approved_at, approved_by_id) VALUES
  ('00000000-0000-4000-8000-000000000c21', '00000000-0000-4000-8000-000000000c11', 1,
   '{"name": "Main rack", "rackUnits": 12, "placements": [{"deviceId": "00000000-0000-4000-8000-0000000000b3", "u": 2}]}',
   '[{"id": "00000000-0000-4000-8000-0000000000b3", "model": "FA-1000", "artworkUrl": "/api/assets/00000000-0000-4000-8000-0000000000d3/content"}]',
   '{"watts": 450, "weightLb": 22.5}', '[]', false, 'person', '00000000-0000-4000-8000-0000000000a1', 'Ben@Protech.example',
   '2026-02-10 09:00:00+00', '2026-02-11 09:00:00+00', '00000000-0000-4000-8000-0000000000a3'),
  ('00000000-0000-4000-8000-000000000c22', '00000000-0000-4000-8000-000000000c11', 2, '{"name": "Main rack", "rackUnits": 12, "placements": []}', '[]',
   '{"watts": 0}', '[{"code": "empty"}]', true, 'ai', '00000000-0000-4000-8000-0000000000a3', 'gone@oldco.example', '2026-03-01 09:00:00+00', NULL, NULL);

INSERT INTO public.change_notifications (id, project_id, rack_id, version, approved_version, actor_id, actor_email, created_at, read_at) VALUES
  ('00000000-0000-4000-8000-000000000c31', '00000000-0000-4000-8000-0000000000c1', '00000000-0000-4000-8000-000000000c11', 2, 1, '00000000-0000-4000-8000-0000000000a3', 'gone@oldco.example', '2026-03-01 09:00:00+00', NULL),
  ('00000000-0000-4000-8000-000000000c32', '00000000-0000-4000-8000-0000000000c1', '00000000-0000-4000-8000-000000000c11', 2, 1, '00000000-0000-4000-8000-0000000000a2', 'mike@protech.example', '2026-03-02 09:00:00+00', '2026-03-02 10:00:00+00');

INSERT INTO public.device_requests (id, user_id, name, ru, notes, status, device_id, resolution_notes, created_at) VALUES
  ('00000000-0000-4000-8000-000000000c41', '00000000-0000-4000-8000-0000000000a2', 'Fixture Audio FA-1000', 2, 'Need for Lakeside', 'approved', '00000000-0000-4000-8000-0000000000b3', 'Added', '2026-01-09 09:00:00+00'),
  ('00000000-0000-4000-8000-000000000c42', '00000000-0000-4000-8000-0000000000a3', 'Mystery box', 1.5, NULL, 'open', NULL, NULL, '2026-01-20 09:00:00+00');

INSERT INTO public.device_evidence (id, device_id, actor_id, source_url, checked_at, notes, verified, created_at) VALUES
  ('00000000-0000-4000-8000-000000000c51', '00000000-0000-4000-8000-0000000000b1', '00000000-0000-4000-8000-0000000000a1', 'https://www.sonos.com/en-us/shop/port', '2026-02-01 10:00:00+00', 'Spec sheet', true, '2026-02-01 10:00:00+00');

INSERT INTO public.assets (id, owner_id, name, size, content_type, object_path, status, source_url, shared, created_at) VALUES
  ('00000000-0000-4000-8000-0000000000d1', '00000000-0000-4000-8000-0000000000a1', 'lakeside-proposal.xlsx', 18234, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
   '/objects/verified/7b1f0c1e-0000-4000-8000-000000000001', 'ready', NULL, false, '2026-02-05 09:00:00+00'),
  ('00000000-0000-4000-8000-0000000000d2', '00000000-0000-4000-8000-0000000000a3', 'old-proposal.csv', 512, 'text/csv',
   '/objects/verified/7b1f0c1e-0000-4000-8000-000000000002', 'ready', NULL, false, '2026-01-25 09:00:00+00'),
  ('00000000-0000-4000-8000-0000000000d3', '00000000-0000-4000-8000-0000000000a1', 'fa-1000-front.png', 40960, 'image/png',
   '/objects/verified/7b1f0c1e-0000-4000-8000-000000000003', 'ready', 'https://audio.example/fa-1000.png', true, '2026-01-11 09:00:00+00');

INSERT INTO public.proposal_imports (id, owner_id, project_id, asset_id, rows, headers, warnings, plan_revision, doc, unplaced, snapshots, rack_id, created_at) VALUES
  ('00000000-0000-4000-8000-0000000000e1', '00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000c1', '00000000-0000-4000-8000-0000000000d1',
   '[{"id": "r1", "manufacturer": "Fixture Audio", "model": "FA-1000", "quantity": 1, "location": "Rack"}]', '["Manufacturer", "Model", "Qty", "Location"]', '[]', 2,
   '{"name": "Imported rack"}', '[]', '[]', '00000000-0000-4000-8000-000000000c11', '2026-02-06 09:00:00+00'),
  ('00000000-0000-4000-8000-0000000000e2', '00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000c1', '00000000-0000-4000-8000-0000000000d2',
   '[]', '[]', '["No rows"]', 0, NULL, '[]', NULL, NULL, '2026-02-07 09:00:00+00');

INSERT INTO public.proposal_mapping_presets (id, owner_id, name, mapping, created_at, updated_at) VALUES
  ('00000000-0000-4000-8000-0000000000e3', '00000000-0000-4000-8000-0000000000a1', 'D-Tools export', '{"model": "Model", "quantity": "Qty", "manufacturer": "Manufacturer"}', '2026-02-05 09:00:00+00', '2026-02-05 09:00:00+00');

INSERT INTO public.proposal_import_comparisons (id, source_import_id, candidate_import_id, status, decisions, confirmed_rows, created_at) VALUES
  ('00000000-0000-4000-8000-0000000000e4', '00000000-0000-4000-8000-0000000000e1', '00000000-0000-4000-8000-0000000000e2', 'pending', NULL, NULL, '2026-02-07 09:05:00+00');

INSERT INTO public.dtools_cloud_imports (import_id, project_id, cloud_project_id, fingerprint, modified_date) VALUES
  ('00000000-0000-4000-8000-0000000000e1', '00000000-0000-4000-8000-0000000000c1', '11111111-0000-4000-8000-000000000001', 'fp-fixture-1', '2026-02-06T08:59:00Z');

INSERT INTO public.artwork_jobs (id, owner_id, device_id, asset_id, request_key, status, accepted, error, output_asset_id, created_at, updated_at) VALUES
  ('00000000-0000-4000-8000-0000000000f1', '00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000b3', '00000000-0000-4000-8000-0000000000d1',
   '22222222-0000-4000-8000-000000000001', 'succeeded', true, NULL, '00000000-0000-4000-8000-0000000000d3', '2026-01-11 08:00:00+00', '2026-01-11 09:00:00+00');

INSERT INTO public.ai_usage (id, owner_id, kind, created_at) VALUES
  ('00000000-0000-4000-8000-0000000000f2', '00000000-0000-4000-8000-0000000000a1', 'artwork', '2026-01-11 08:00:00+00'),
  ('00000000-0000-4000-8000-0000000000f3', '00000000-0000-4000-8000-0000000000a3', 'pdf', '2026-01-25 09:00:00+00');

INSERT INTO public.rack_standards (id, revision, ventilation_gap_u, reserved_u, group_order, heavy_low, updated_at) VALUES
  ('00000000-0000-4000-8000-000000000002', 3, 2, '[1, 12]', '["power", "amplification", "networking"]', true, '2026-02-15 09:00:00+00');

INSERT INTO public.rack_templates (id, name, description, archived, doc, device_snapshots, created_by_id, created_at, updated_at) VALUES
  ('00000000-0000-4000-8000-0000000000f4', 'Small media rack', 'Amp and power', false, '{"rackUnits": 8, "placements": []}', NULL, '00000000-0000-4000-8000-0000000000a1', '2026-02-12 09:00:00+00', '2026-02-12 09:00:00+00');

INSERT INTO public.rack_layout_plans (id, owner_id, project_id, rack_id, base_version, source_version_id, source_snapshots, doc, unplaced, source, created_at, accepted_at) VALUES
  ('00000000-0000-4000-8000-0000000000f5', '00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000c1', '00000000-0000-4000-8000-000000000c11', 1,
   '00000000-0000-4000-8000-000000000c21', '[]', '{"rackUnits": 12}', '[{"deviceId": "00000000-0000-4000-8000-0000000000b4", "quantity": 1, "reason": "No space"}]', 'ai', '2026-02-20 09:00:00+00', '2026-02-20 09:10:00+00'),
  ('00000000-0000-4000-8000-0000000000f6', '00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000c1', '00000000-0000-4000-8000-000000000c11', 2,
   '00000000-0000-4000-8000-000000000c22', '[]', '{"rackUnits": 12}', '[]', 'person', '2026-03-02 09:00:00+00', NULL);

-- Starred devices (no id column: one row per user and device). The former employee's star is not copied.
INSERT INTO public.favorites (user_id, device_id) VALUES
  ('00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000b3'),
  ('00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000b1'),
  ('00000000-0000-4000-8000-0000000000a2', '00000000-0000-4000-8000-0000000000b3'),
  ('00000000-0000-4000-8000-0000000000a2', '00000000-0000-4000-8000-0000000000b4'),
  ('00000000-0000-4000-8000-0000000000a3', '00000000-0000-4000-8000-0000000000b3');
