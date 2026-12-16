// Who should hear about something: the active people whose effective access to a module is at least a level
// (role level, per-user override, admins everywhere). Used by the notification feed (TOD-030) and the inbox.
import { eq, inArray } from 'drizzle-orm';
import { atLeast, type AccessLevel } from '@shared/modules';
import { rolePermissions, roles, userPermissionOverrides, users } from '@shared/schema';
import type { Db } from '../db';
import { computeAccess } from './permissions';

export async function usersWithAccess(db: Db, module: string, level: Exclude<AccessLevel, 'none'> = 'view'): Promise<string[]> {
  const people = await db
    .select({ id: users.id, roleId: users.roleId, isAdmin: roles.isAdmin })
    .from(users)
    .innerJoin(roles, eq(users.roleId, roles.id))
    .where(eq(users.isActive, true));
  if (!people.length) return [];
  const roleIds = [...new Set(people.map((p) => p.roleId))];
  const [perms, overrides] = await Promise.all([
    db.select().from(rolePermissions).where(inArray(rolePermissions.roleId, roleIds)),
    db.select().from(userPermissionOverrides).where(inArray(userPermissionOverrides.userId, people.map((p) => p.id))),
  ]);
  return people
    .filter((p) => {
      const access = computeAccess(p.isAdmin, perms.filter((r) => r.roleId === p.roleId), overrides.filter((o) => o.userId === p.id));
      return atLeast(access[module] ?? 'none', level);
    })
    .map((p) => p.id);
}
