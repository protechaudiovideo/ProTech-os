-- Ben (Dec 9): technicians can save their own KGEAR projects (KGEAR edit). Only the built-in Technician role,
-- and only if its KGEAR level is still the original "view".
UPDATE core.role_permissions rp
SET level = 'edit'
FROM core.roles r
WHERE rp.role_id = r.id
  AND r.key = 'technician'
  AND r.is_built_in = true
  AND rp.module = 'kgear'
  AND rp.level = 'view';
