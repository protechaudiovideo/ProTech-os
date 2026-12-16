// Ensures the built-in roles exist. Safe to run on every start: it never changes roles admins edited.
import { eq, sql } from 'drizzle-orm';
import { DEFAULT_ROLES, MODULES } from '@shared/modules';
import { roles, rolePermissions, users } from '@shared/schema';
import type { Db } from '../db';

export async function ensureBuiltInRoles(db: Db) {
  // One query on the usual path (every role there): this runs on each server start.
  const have = new Set((await db.select({ key: roles.key }).from(roles)).map((r) => r.key));
  for (const def of DEFAULT_ROLES) {
    if (have.has(def.key)) continue;
    const [existing] = await db.select().from(roles).where(eq(roles.key, def.key));
    if (existing) continue;
    const [role] = await db.insert(roles).values({ key: def.key, name: def.name, isAdmin: def.isAdmin, isBuiltIn: true }).returning();
    if (!def.isAdmin) {
      const rows = MODULES.map((m) => ({ roleId: role!.id, module: m.key, level: def.permissions[m.key as keyof typeof def.permissions] ?? 'none' }));
      await db.insert(rolePermissions).values(rows);
    }
  }
}

export async function userCount(db: Db): Promise<number> {
  const [row] = await db.select({ n: sql<number>`count(*)::int` }).from(users);
  return row?.n ?? 0;
}
