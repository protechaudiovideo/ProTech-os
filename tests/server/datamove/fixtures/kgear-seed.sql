-- Fictional KGEAR Calculator rows for the data-move tests (loaded after kgear-schema.sql).
-- No real people, addresses or passwords: password hashes are placeholders.

INSERT INTO public.users (id, username, email, first_name, last_name, password_hash, role, created_at) VALUES
  (1, 'admin', 'admin@kgear.local', 'Admin', 'User', 'placeholder-not-a-hash', 'admin', '2025-03-01 09:00:00+00'),
  -- Mixed case on purpose: people are matched by lowercased email.
  (2, 'Ben@ProTech.example', 'Ben@ProTech.example', 'Ben', 'Owner', 'placeholder-not-a-hash', 'dealer', '2025-03-02 10:15:00+00'),
  (3, 'sam@soundco.example', 'sam@soundco.example', 'Sam', 'Dealer', 'placeholder-not-a-hash', 'dealer', '2025-04-11 16:40:00+00'),
  -- An early account made before the email column existed.
  (4, 'olduser', NULL, '', '', 'placeholder-not-a-hash', 'dealer', '2025-02-20 08:00:00+00');

INSERT INTO public.projects (id, user_id, name, data, created_at, updated_at) VALUES
  (1, 2, 'Riverside Bar', '{"zones": [{"name": "Main Bar", "appType": "bar-restaurant", "speakers": [{"speakerId": "gh8", "count": "6"}, {"speakerId": "gs12", "count": "2"}]}]}', '2025-03-05 12:00:00+00', '2025-03-07 08:30:00+00'),
  (2, 2, 'Patio Refresh', '{"zones": [{"name": "Patio", "appType": "outdoor", "speakers": [{"speakerId": "gh4", "count": "4"}]}, {"name": "Lounge", "appType": "background-music", "speakers": [{"speakerId": "gc6", "count": "8"}]}]}', '2025-04-01 14:00:00+00', '2025-04-01 14:00:00+00'),
  (3, 3, 'SoundCo Demo Room', '{"zones": [{"name": "Demo", "appType": "dj-dance", "speakers": [{"speakerId": "gh12", "count": "2"}]}]}', '2025-04-12 09:00:00+00', '2025-05-02 11:11:00+00'),
  (5, 2, 'Gym "Studio B"', '{"zones": [{"name": "Studio B", "appType": "live-band", "speakers": [{"speakerId": "gf82", "count": "3"}]}]}', '2025-06-09 18:45:00+00', '2025-06-10 07:05:00+00'),
  (6, 1, 'Admin test', '{"zones": []}', '2025-03-01 09:05:00+00', '2025-03-01 09:05:00+00'),
  (7, 4, 'Old account project', '{"zones": [{"name": "Zone 1", "appType": "speech-paging", "speakers": [{"speakerId": "gc3", "count": "10"}]}]}', '2025-02-21 08:00:00+00', '2025-02-21 08:00:00+00');

INSERT INTO public.password_reset_tokens (id, user_id, token, expires_at, used, created_at) VALUES
  (1, 3, 'fixture-token-not-real', '2025-04-12 10:00:00+00', true, '2025-04-12 09:00:00+00');

SELECT pg_catalog.setval('public.users_id_seq', 4, true);
SELECT pg_catalog.setval('public.projects_id_seq', 7, true);
SELECT pg_catalog.setval('public.password_reset_tokens_id_seq', 1, true);
