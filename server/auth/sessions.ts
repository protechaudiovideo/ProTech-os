import type { Request, Response } from 'express';
import { and, eq, gt, lt } from 'drizzle-orm';
import { parseCookie, stringifySetCookie } from 'cookie';
import { sessions, mfaChallenges } from '@shared/schema';
import type { Db } from '../db';
import { isProduction } from '../env';
import { randomToken, sha256 } from '../lib/crypto';
import { clientIp } from '../lib/http';

export const SESSION_COOKIE = 'pt_session';
const SESSION_DAYS = 30;
const RENEW_AFTER_MS = 60 * 60 * 1000;

type Verification =
  | { googleVerifiedAt: Date }
  | { mfaVerifiedAt: Date; passwordExpiresAt: Date };

export async function createVerifiedSession(db: Db, req: Request, res: Response, userId: string, proof: Verification) {
  const token = randomToken();
  const expiresAt = new Date(Date.now() + SESSION_DAYS * 864e5);
  await db.insert(sessions).values({
    id: sha256(token),
    userId,
    ...proof,
    expiresAt,
    ip: clientIp(req),
    userAgent: String(req.headers['user-agent'] ?? '').slice(0, 300),
  });
  setCookie(res, token, expiresAt);
}

export async function readSession(db: Db, req: Request, res: Response): Promise<{ id: string; userId: string } | null> {
  const token = parseCookie(req.headers.cookie ?? '')[SESSION_COOKIE];
  if (!token) return null;
  const id = sha256(token);
  const [s] = await db.select().from(sessions).where(and(eq(sessions.id, id), gt(sessions.expiresAt, new Date())));
  if (!s || (!s.mfaVerifiedAt && !s.googleVerifiedAt) || (s.passwordExpiresAt && s.passwordExpiresAt.getTime() <= Date.now())) {
    clearCookie(res);
    return null;
  }
  // Rolling expiry, written at most once an hour.
  if (Date.now() - s.lastSeenAt.getTime() > RENEW_AFTER_MS) {
    const expiresAt = new Date(Date.now() + SESSION_DAYS * 864e5);
    await db.update(sessions).set({ lastSeenAt: new Date(), expiresAt }).where(eq(sessions.id, id));
    setCookie(res, token, expiresAt);
  }
  return { id, userId: s.userId };
}

export async function destroySession(db: Db, res: Response, sessionId: string | undefined) {
  if (sessionId) await db.delete(sessions).where(eq(sessions.id, sessionId));
  clearCookie(res);
}

/** Signs a user out everywhere (password change, deactivation). */
export async function destroyUserSessions(db: Db, userId: string) {
  await db.delete(mfaChallenges).where(eq(mfaChallenges.userId, userId));
  await db.delete(sessions).where(eq(sessions.userId, userId));
}

export async function purgeExpiredSessions(db: Db) {
  await db.delete(mfaChallenges).where(lt(mfaChallenges.expiresAt, new Date()));
  await db.delete(sessions).where(lt(sessions.expiresAt, new Date()));
}

function setCookie(res: Response, token: string, expires: Date) {
  res.append(
    'Set-Cookie',
    stringifySetCookie({ name: SESSION_COOKIE, value: token, httpOnly: true, secure: isProduction(), sameSite: 'lax', path: '/', expires }),
  );
}

function clearCookie(res: Response) {
  res.append(
    'Set-Cookie',
    stringifySetCookie({ name: SESSION_COOKIE, value: '', httpOnly: true, secure: isProduction(), sameSite: 'lax', path: '/', expires: new Date(0) }),
  );
}
