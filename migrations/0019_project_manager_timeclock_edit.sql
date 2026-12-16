-- Ben (Dec 10, item 18a / D-34): Project Managers get Timeclock edit instead of manage, so only Admin sees payroll,
-- paychecks and Wise, as in the Replit app. Only the built-in Project Manager role, and only if its Timeclock level
-- is still the original "manage".
UPDATE core.role_permissions rp
SET level = 'edit'
FROM core.roles r
WHERE rp.role_id = r.id
  AND r.key = 'project_manager'
  AND r.is_built_in = true
  AND rp.module = 'timeclock'
  AND rp.level = 'manage';
--> statement-breakpoint
-- Their Timeclock worker rows were made as "admin" while they had manage; give them the app's own
-- "project_manager" role (Reports and adjusting anyone's time, no payroll), so nothing else changes for them.
UPDATE timeclock.users tu
SET role = 'project_manager'
FROM core.users u
JOIN core.roles r ON r.id = u.role_id
WHERE tu.core_user_id = u.id
  AND r.key = 'project_manager'
  AND r.is_built_in = true
  AND tu.role = 'admin';
