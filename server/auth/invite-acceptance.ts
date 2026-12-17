// A link is a one-use grant for a particular account. Merely creating a
// user, opening an email or starting OAuth never activates an invitation.
import { and, eq, gt, isNull, sql } from 'drizzle-orm';
import { accountLinks, users } from '@shared/schema';
import { audit } from '../core/audit';
import type { Db } from '../db';
import { sha256 } from '../lib/crypto';
import { verifyPassword } from './password';
import { badRequest, notFound } from '../lib/http';
import { destroyUserSessions } from './sessions';

type Account = Pick<typeof users.$inferSelect, 'isActive' | 'authMethod' | 'inviteAcceptedAt'>;
type Method = 'password' | 'google';

/** Null method preserves pre-policy accounts. Sessions and API tokens also check activation. */
export function canSignIn(user: Account, method?: Method) {
  if (!user.isActive) return false;
  if (user.authMethod === null) return true;
  return !!user.inviteAcceptedAt && (!method || user.authMethod === method);
}

export function canUseLink(user: Account, purpose: string, method?: Method) {
  if (!user.isActive) return false;
  if (purpose === 'reset') return method !== 'google' && canSignIn(user, 'password');
  if (purpose !== 'invite') return false;
  return user.authMethod === null || (!user.inviteAcceptedAt && (!method || user.authMethod === method));
}

const invalidLink = () => notFound('This link is no longer valid. Ask an admin for a new one.');

export async function findLink(db: Db, token: string, method?: Method) {
  const [row] = await db.select({
    id: accountLinks.id, purpose: accountLinks.purpose, userId: users.id, name: users.name, email: users.email,
    authMethod: users.authMethod, isActive: users.isActive, inviteAcceptedAt: users.inviteAcceptedAt,
  }).from(accountLinks).innerJoin(users, eq(users.id, accountLinks.userId))
    .where(and(eq(accountLinks.tokenHash, sha256(token)), isNull(accountLinks.usedAt), gt(accountLinks.expiresAt, new Date())));
  if (!row || !canUseLink(row, row.purpose, method)) throw invalidLink();
  return row;
}

type Proof = { method: 'password'; passwordHash: string; password: string } | { method: 'google'; email: string; sub: string };

/** Recheck under lock after hashing or the Google round trip. Lock user before link
 *  to serialize with admin resend/revoke. A failed check leaves the original grant untouched. */
export async function acceptLink(db: Db, linkId: string, userId: string, proof: Proof) {
  return db.transaction(async tx => {
    const [user] = await tx.select().from(users).where(eq(users.id, userId)).for('update');
    if (!user) throw invalidLink();
    if (proof.method === 'google') {
      if (user.email.toLowerCase() !== proof.email || (user.googleSub && user.googleSub !== proof.sub)) throw invalidLink();
      const [linked] = await tx.select({ id: users.id }).from(users).where(eq(users.googleSub, proof.sub));
      if (linked && linked.id !== user.id) throw invalidLink();
    }
    const [link] = await tx.update(accountLinks).set({ usedAt: new Date() })
      .where(and(eq(accountLinks.id, linkId), eq(accountLinks.userId, userId), isNull(accountLinks.usedAt),
        gt(accountLinks.expiresAt, sql`clock_timestamp()`)))
      .returning({ purpose: accountLinks.purpose });
    if (!link || !canUseLink(user, link.purpose, proof.method)) throw invalidLink();

    if (proof.method === 'password' && await verifyPassword(user.passwordHash, proof.password)) {
      throw badRequest('Choose a different password.', 'password_reuse');
    }
    const now = new Date();
    await tx.update(users).set({
      ...(proof.method === 'google' ? { googleSub: proof.sub } : { passwordHash: proof.passwordHash, passwordChangedAt: now }),
      ...(link.purpose === 'invite' ? { inviteAcceptedAt: now } : {}),
      updatedAt: now,
    }).where(eq(users.id, userId));
    await destroyUserSessions(tx, userId);
    await audit(tx, null, { module: 'core', action: `account.${link.purpose}_completed`, entity: 'user', entityId: userId, after: { method: proof.method } });
    return userId;
  });
}
