// Effective access = per-user override if set, else the role's level, else 'none'.
// Admin roles get 'manage' on every module. Checked on the server for every request (plan §5).
import { eq } from 'drizzle-orm';
import { MODULES, type AccessLevel, isAccessLevel } from '@shared/modules';
import { roles, rolePermissions, userPermissionOverrides, users } from '@shared/schema';
import { canSignIn } from '../auth/invite-acceptance';
import type { Db } from '../db';

export interface Principal {
  userId: string;
  name: string;
  email: string;
  authMethod?: typeof users.$inferSelect.authMethod;
  roleId: string;
  roleName: string;
  /** The role's stable key (admin, project_manager, technician, virtual_assistant, or a custom role's key). */
  roleKey?: string;
  isAdmin: boolean;
  /** module key -> level */
  access: Record<string, AccessLevel>;
  /** how the request was authenticated; 'device' is a Mission Control screen (D-30b), see server/missioncontrol/devices.ts */
  via: 'session' | 'token' | 'device';
  /** token scopes when via = 'token' */
  scopes?: string[];
  tokenName?: string;
  /** bot token id when via = 'token' */
  tokenId?: string;
  /** device link id when via = 'device' */
  deviceId?: string;
}

export async function loadPrincipal(db: Db, userId: string, via: 'session' | 'token' = 'session'): Promise<Principal | null> {
  const [row] = await db
    .select({
      userId: users.id,
      name: users.name,
      email: users.email,
      isActive: users.isActive,
      authMethod: users.authMethod,
      inviteAcceptedAt: users.inviteAcceptedAt,
      roleId: roles.id,
      roleName: roles.name,
      roleKey: roles.key,
      isAdmin: roles.isAdmin,
    })
    .from(users)
    .innerJoin(roles, eq(users.roleId, roles.id))
    .where(eq(users.id, userId));
  if (!row || !canSignIn(row)) return null;

  const [rolePerms, overrides] = await Promise.all([
    db.select().from(rolePermissions).where(eq(rolePermissions.roleId, row.roleId)),
    db.select().from(userPermissionOverrides).where(eq(userPermissionOverrides.userId, userId)),
  ]);
  return {
    userId: row.userId,
    name: row.name,
    email: row.email,
    authMethod: row.authMethod,
    roleId: row.roleId,
    roleName: row.roleName,
    roleKey: row.roleKey,
    isAdmin: row.isAdmin,
    access: computeAccess(row.isAdmin, rolePerms, overrides),
    via,
  };
}

export function computeAccess(
  isAdmin: boolean,
  rolePerms: Array<{ module: string; level: string }>,
  overrides: Array<{ module: string; level: string }>,
): Record<string, AccessLevel> {
  const access: Record<string, AccessLevel> = {};
  for (const m of MODULES) {
    if (isAdmin) {
      access[m.key] = 'manage';
      continue;
    }
    const o = overrides.find((x) => x.module === m.key)?.level;
    const r = rolePerms.find((x) => x.module === m.key)?.level;
    access[m.key] = isAccessLevel(o) ? o : isAccessLevel(r) ? r : 'none';
  }
  return access;
}
