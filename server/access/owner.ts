import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { roles, users } from '@shared/schema';
import { canSignIn } from '../auth/invite-acceptance';
import type { Db } from '../db';
import type { Principal } from './permissions';

/**
 * Pin the company owner by account ID where there is more than one administrator.
 * An explicit setting must resolve to an active, sign-in eligible administrator.
 * Never infer authority from a name, email, token label or role ordering.
 */
export async function getOperationsOwnerId(db: Db): Promise<string | null> {
  const configured = process.env.PROTECH_OWNER_USER_ID;
  const ownerId = configured?.trim();
  if (configured !== undefined && !z.string().uuid().safeParse(ownerId).success) return null;
  const matches = await db.select({
    id: users.id, isActive: users.isActive, authMethod: users.authMethod, inviteAcceptedAt: users.inviteAcceptedAt,
  }).from(users).innerJoin(roles, eq(roles.id, users.roleId)).where(and(
    eq(roles.isAdmin, true), eq(users.isActive, true), ownerId ? eq(users.id, ownerId) : undefined,
  )).limit(2);
  return matches.length === 1 && canSignIn(matches[0]!) ? matches[0]!.id : null;
}

/** Callers still enforce module permissions, token scopes and any signed-in-only action. */
export async function isOperationsOwner(db: Db, p: Principal): Promise<boolean> {
  return p.via !== 'device' && p.isAdmin && (await getOperationsOwnerId(db)) === p.userId;
}
