-- Ben (Dec 9): Technicians get Projects edit, as they updated items in the Replit app as "User".
-- Only the built-in Technician role, and only if its Projects level is still the original "none".
UPDATE core.role_permissions rp
SET level = 'edit'
FROM core.roles r
WHERE rp.role_id = r.id
  AND r.key = 'technician'
  AND r.is_built_in = true
  AND rp.module = 'projects'
  AND rp.level = 'none';
