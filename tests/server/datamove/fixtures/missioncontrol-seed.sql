-- Fictional Mission Control rows for the data-move tests (example clients only).

INSERT INTO public.questions (id, question_id, section, client, name, q, opts, sort_order, created_at) VALUES
  (3, 'q-lakeside-tv', 'open', 'Lakeside', 'TV mount height', 'Mount the family room TV at 42 or 48 inches?', '["42 inches", "48 inches"]', 0, '2026-04-01 12:00:00+00'),
  (4, 'q-hilltop-rack', 'older', 'Hilltop', 'Rack location', 'Basement or closet for the rack?', '["Basement", "Closet", "Ask the client"]', 1, '2026-04-01 12:00:00+00');
SELECT pg_catalog.setval(pg_get_serial_sequence('public.questions', 'id'), 4, true);

-- Answered ids are permanent; one was answered long ago and is no longer pushed, one in the Grok chat.
INSERT INTO public.answered (question_id, answer, answered_at) VALUES
  ('q-hilltop-rack', 'Basement', '2026-04-01 13:00:00.250+00'),
  ('q-old-2025-07', '48 inches', '2025-07-04 09:00:00+00'),
  ('q-chat-1', 'Answered in Grok chat', '2026-03-15 18:00:00+00');

INSERT INTO public.answer_attempts (id, question_id, client, name, answer, text, attempt_no, status, http_status, error, created_at) VALUES
  (7, 'q-hilltop-rack', 'Hilltop', 'Rack location', 'Basement', 'Mission Control: Hilltop: Rack location — Basement', 1, 'failed', 502, 'Webhook returned 502', '2026-04-01 12:59:00+00'),
  (8, 'q-hilltop-rack', 'Hilltop', 'Rack location', 'Basement', 'Mission Control: Hilltop: Rack location — Basement', 2, 'sent', 200, NULL, '2026-04-01 13:00:00+00');
SELECT pg_catalog.setval(pg_get_serial_sequence('public.answer_attempts', 'id'), 8, true);

INSERT INTO public.tasks (id, title, client, priority, due, note, sort_order, created_at) VALUES
  ('t-1', 'Order the Lakeside rack', 'Lakeside', 1, '2026-04-03 00:00:00+00', 'Date-only due date', 0, '2026-04-01 12:00:00+00'),
  ('t-2', 'Call the Hilltop electrician', NULL, 40, NULL, NULL, 1, '2026-04-01 12:00:00+00');

INSERT INTO public.sessions (sid, sess, expire) VALUES ('fixture-session-hash', '{"user": {"id": "fixture"}}', '2027-01-01 00:00:00');
INSERT INTO public.users (id, username, first_name, last_name, email, profile_image_url) VALUES ('99999', 'fixture-user', 'Fixture', 'User', 'fixture@example.invalid', NULL);
