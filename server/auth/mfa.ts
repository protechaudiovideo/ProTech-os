import type { Request, Response } from 'express';
import { parseCookie, stringifySetCookie } from 'cookie';
import { and, eq, gt, lt, sql } from 'drizzle-orm';
import { z } from 'zod';
import { mfaChallenges, mfaFactors, users } from '@shared/schema';
import type { Db } from '../db';
import { isProduction } from '../env';
import { audit } from '../core/audit';
import { randomToken, safeEqual, sha256 } from '../lib/crypto';
import { HttpError, badRequest, parseBody } from '../lib/http';
import { seal, unseal } from '../lib/seal';
import { canSignIn } from './invite-acceptance';
import { hashPassword, passwordExpiry, passwordProblem, verifyPassword } from './password';
import { createVerifiedSession, destroySession, destroyUserSessions } from './sessions';
import { clearFailures, isLocked, recordFailure } from './throttle';
import { newRecoveryCodes, newSecret, recoveryHash, verifyTotp } from './totp';

const COOKIE = 'pt_challenge';
const TTL = 600;
const expired = () => new HttpError(401, 'Verification expired. Sign in again.', 'mfa_expired');
const idFrom = (req: Request) => {
  const token = parseCookie(req.headers.cookie ?? '')[COOKIE];
  return token && sha256(token);
};
function cookie(res: Response, value: string) {
  res.append('Set-Cookie', stringifySetCookie({
    name: COOKIE, value, httpOnly: true, secure: isProduction(), sameSite: 'lax',
    path: '/api/auth', maxAge: value ? TTL : 0,
  }));
}

export async function cancelChallenge(db: Db, req: Request, res: Response) {
  const id = idFrom(req);
  if (id) {
    await db.delete(mfaChallenges).where(eq(mfaChallenges.id, id));
    cookie(res, '');
  }
}

type Proof = { method: 'password'; hash: string } | { method: 'google'; sub: string };
export async function beginChallenge(db: Db, req: Request, res: Response, userId: string, proof: Proof) {
  if (req.sessionId) await destroySession(db, res, req.sessionId);
  await cancelChallenge(db, req, res);
  const token = randomToken();
  await db.transaction(async tx => {
    // Serialize with reset/deactivation. A previously checked password must still be current.
    const [u] = await tx.select().from(users).where(eq(users.id, userId)).for('update');
    if (!u || !canSignIn(u, proof.method) ||
        (proof.method === 'password' ? u.passwordHash !== proof.hash : u.googleSub !== proof.sub)) throw expired();
    const [factor] = await tx.select({ id: mfaFactors.userId }).from(mfaFactors).where(eq(mfaFactors.userId, userId));
    await tx.delete(mfaChallenges).where(lt(mfaChallenges.expiresAt, new Date()));
    await tx.insert(mfaChallenges).values({
      id: sha256(token), userId, method: proof.method, expiresAt: new Date(Date.now() + TTL * 1000),
      pendingSecret: factor ? null : seal(newSecret(), userId),
    });
  });
  cookie(res, token);
}

function decrypt(secret: string, userId: string) {
  const value = unseal<string | null>(secret, null, userId);
  if (!value) throw new HttpError(503, 'Authenticator unavailable. Contact an administrator.');
  return value;
}

export async function challengeState(db: Db, req: Request) {
  const id = idFrom(req);
  if (!id) return null;
  const [row] = await db.select({ c: mfaChallenges, u: users }).from(mfaChallenges)
    .innerJoin(users, eq(users.id, mfaChallenges.userId))
    .where(and(eq(mfaChallenges.id, id), gt(mfaChallenges.expiresAt, new Date())));
  if (!row || !canSignIn(row.u, row.c.method)) return null;
  const { c, u } = row;
  return {
    mode: c.pendingSecret ? 'enroll' : 'verify', email: u.email,
    issuer: process.env.VERCEL_ENV === 'preview' ? 'ProTech OS Demo' : 'ProTech OS',
    passwordChangeRequired: c.method === 'password' && passwordExpiry(u.passwordChangedAt) <= new Date(),
    ...(req.query.enroll === '1' && c.pendingSecret ? { secret: decrypt(c.pendingSecret, u.id) } : {}),
  };
}

export async function finishChallenge(db: Db, req: Request, res: Response) {
  const input = parseBody(z.object({
    code: z.string().trim().min(1).max(64), newPassword: z.string().max(200).optional(),
    replaceAuthenticator: z.boolean().optional(),
  }), req);
  const id = idFrom(req);
  if (!id) throw expired();
  const [subject] = await db.select({ id: mfaChallenges.userId }).from(mfaChallenges).where(eq(mfaChallenges.id, id));
  if (!subject) throw expired();
  const userId = subject.id;
  const result = await db.transaction(async tx => {
    // Always lock user first. Parallel submissions and separate sign-in attempts
    // share one replay counter, failure limit and set of single-use backup codes.
    const [u] = await tx.select().from(users).where(eq(users.id, userId)).for('update');
    const [c] = await tx.select().from(mfaChallenges)
      .where(and(eq(mfaChallenges.id, id), gt(mfaChallenges.expiresAt, sql`clock_timestamp()`))).for('update');
    if (!u || !c || !canSignIn(u, c.method)) throw expired();
    const throttle = 'mfa:' + userId;
    if (await isLocked(tx, [throttle])) throw new HttpError(429, 'Too many attempts. Try again in 15 minutes.', 'locked');
    const [factor] = await tx.select().from(mfaFactors).where(eq(mfaFactors.userId, userId));
    const pending = c.pendingSecret;
    if (pending ? Boolean(factor) !== c.replacing : !factor) throw expired();

    const hash = recoveryHash(input.code);
    const recovery = !pending && factor?.recoveryHashes.some(v => safeEqual(v, hash));
    const step = recovery ? null : verifyTotp(decrypt(pending ?? factor!.secret, userId), input.code, pending ? null : factor!.lastStep);
    if (!recovery && step === null) {
      await recordFailure(tx, throttle);
      return null; // commit the failed attempt
    }
    if (input.replaceAuthenticator && !recovery) throw badRequest('Enter a recovery code to replace your authenticator.');

    const rotate = c.method === 'password' && passwordExpiry(u.passwordChangedAt) <= new Date();
    const now = new Date();
    if (rotate) {
      const password = input.newPassword ?? '';
      const problem = passwordProblem(password);
      if (problem) throw badRequest(problem, 'weak_password');
      if (await verifyPassword(u.passwordHash, password)) throw badRequest('Choose a different password.', 'password_reuse');
      await tx.update(users).set({ passwordHash: await hashPassword(password), passwordChangedAt: now, updatedAt: now })
        .where(eq(users.id, userId));
      await destroyUserSessions(tx, userId);
      await audit(tx, null, {module:'core', action:'account.password_rotated', entity:'user', entityId:userId});
    }
    await clearFailures(tx, throttle);
    await tx.delete(mfaChallenges).where(eq(mfaChallenges.id, id));
    let recoveryCodes: string[] | undefined;
    if (pending) {
      recoveryCodes = newRecoveryCodes();
      const values = { secret: pending, lastStep: step!, recoveryHashes: recoveryCodes.map(recoveryHash) };
      await tx.insert(mfaFactors).values({ userId, ...values }).onConflictDoUpdate({ target: mfaFactors.userId, set: values });
      await destroyUserSessions(tx, userId);
      await audit(tx, null, {module:'core', action:c.replacing ? 'account.mfa_replaced' : 'account.mfa_enrolled', entity:'user', entityId:userId});
    } else if (recovery) {
      await tx.update(mfaFactors).set({ recoveryHashes: factor!.recoveryHashes.filter(v => v !== hash) })
        .where(eq(mfaFactors.userId, userId));
      await audit(tx, null, {module:'core', action:'account.recovery_used', entity:'user', entityId:userId});
      if (input.replaceAuthenticator) {
        // Rotate the challenge, keep the current factor until the replacement is proven.
        const token = randomToken();
        await tx.insert(mfaChallenges).values({ id: sha256(token), userId, method: c.method, replacing: true,
          pendingSecret: seal(newSecret(), userId), expiresAt: new Date(Date.now() + TTL * 1000) });
        cookie(res, token);
        return { mfaRequired: true };
      }
    } else {
      await tx.update(mfaFactors).set({ lastStep: step! }).where(eq(mfaFactors.userId, userId));
    }
    await tx.update(users).set({ lastLoginAt: now }).where(eq(users.id, userId));
    await createVerifiedSession(tx, req, res, userId, c.method === 'password' ? passwordExpiry(rotate ? now : u.passwordChangedAt) : null);
    cookie(res, '');
    return { ok: true, recoveryCodes };
  });
  if (!result) throw badRequest('Invalid or already used code. Try the next code.', 'invalid_mfa');
  return result;
}
