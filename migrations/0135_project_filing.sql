-- Preserve immutable originals and their object keys. Only exact, reviewed
-- records match (document, parent, prior category, original name, byte count).
-- Do not refile later uploads based on a similar name or a customer match.
ALTER TABLE projects.project_documents ADD COLUMN original_file_name varchar(500);
--> statement-breakpoint
WITH reviewed(fingerprint, destination, title) AS (VALUES
  ('061e1f511334f283126c6f88f6d18a23d7230d3bd989487a6f6a007909915372', 'Other', 'Equipment by room - Q-216 v1.csv'),
  ('55bc46bdc12391d8f9b37736e23619c2628966117b41f9d9e4fa77000bcd44e7', 'Other', 'Legacy field comparison - Q-193 v2 - 2026-12-30.csv'),
  ('56de9b5d46054a58c4d87ac55529fbc9b18f78e891261351365bd7a3a548a8db', 'Other', 'Equipment by room - Q-220 v1.csv'),
  ('282fd6744fb8cd21c1dca779d4b22bff1b79950dedde1216d7b7365874c84777', 'Other', 'Equipment by room - Q-221 v2.csv'),
  ('a22e4f3bd720f19f75e36c740b9730eafd9990e57720f5518543b790ae54607d', 'Rack Design', 'Floor rack swap - CO-1 draft - 2026-12-07.txt'),
  ('6a7ce7cfa1960f62b07d7fb2dbfa5e21978115a2c2caa37869b75613beefecba', 'Other', 'K-array channel assignments - Media room and bar.pdf'),
  ('70d954b73b90c4f2b9bde9a1dad8949577e6e638a57345b523b260a97439cde4', 'Vendor Quote', 'K-array media room - Quote 4522 rev 4 - KZ14W I white - Copy 2.pdf'),
  ('f0474541cbbf017ebc409158d4486527a4e094db4128186a4d37184ac0799e33', 'Vendor Quote', 'K-array media room - Quote 4522 rev 4 - KZ14 I black.pdf'),
  ('0fe5d2b4c231145b85296a4cd0ec422a7d06a10865df31d6364afc7ad3e2adda', 'Vendor Quote', 'K-array media room - Quote 4522 rev 4 - KZ14W I white - Copy 1.pdf'),
  ('23c5a5dd06e0fcf28da39d8158da3a4527fe9d2519d1be25e145f923e6586391', 'Floor Plan', 'Floor plans - Basement through third floor.pdf'),
  ('00549923e90961e594569b88d07cd4f9b87f26906324c5d5e32ee678531f16bc', 'Rack Design', 'Basement rack - 27U rolling - Option 1 rev 2 - 2026-12-28.txt'),
  ('359c43316a252acd69912c2f16234d53f17ad02c141623a3dd823372a3176f13', 'Vendor Quote', 'K-array TV 2.1 - Quote 4575 rev 3 - KZ14RW I.pdf'),
  ('8d72b30316e48493e861e0b1ca37cbbb7998ec91d20f6bc33d82624b8fef737a', 'Report Source', 'Daily report - 2026-12-10 - Multiple visits.pdf'),
  ('c64e438da911ac2ad2b727b588e1b6949dce7b9d75908c2e398e7c053ef55402', 'Report Source', 'Daily report - 2026-12-10 - Multiple visits.txt'),
  ('b12d9b366f14327b4718a531feee97e6465d4df4c01e06e592f06114ce7eb26d', 'Vendor Quote', 'K-array TV 2.1 - Quote 4575 - KZ1RW I.pdf'),
  ('840c7e827056fce7ca10957683a337392a0f766b6e1ed5774daa3ed35165247f', 'Proposal', 'Signed proposal - Q-210 v5.pdf'),
  ('d10414401c7a6dcff8a8c35c1db37ac99b1ac60d23d76db95c4dd7c73b10964f', 'Other', 'Framed TV and soundbar - Black grille.jpg'),
  ('6ec9e1f5c66c95414e2f043f8a4b27e911bbd86637affcc87966581b4470529e', 'Other', 'Framed TV and soundbar - Gray grille.png'),
  ('1323d962a4c8ae0e47da77cded785756da597497a4fb843cc89b564b8bab0804', 'Report Source', 'Daily report - 2026-12-14 - Media room.pdf')
), changed AS (
  UPDATE projects.project_documents AS d
  SET original_file_name = d.file_name, file_name = r.title, category = r.destination
  FROM reviewed r
  WHERE d.original_file_name IS NULL AND
    encode(sha256(convert_to(concat_ws('|', d.id, d.project_id, d.category, d.file_name, d.file_size), 'UTF8')), 'hex') = r.fingerprint
  RETURNING d.id, d.category, d.project_id, r.fingerprint
)
INSERT INTO core.audit_log(actor_kind,actor_label,module,action,entity,entity_id,"before","after")
SELECT 'system','Reviewed project filing','projects','projects.file_document','project_document',id,
       jsonb_build_object('source',fingerprint),jsonb_build_object('projectId',project_id,'category',category)
FROM changed;
