// Login throttle kept in Postgres so it holds across serverless instances (audit A-ORG-08, A-PRJ-05).
import { eq, sql } from 'drizzle-orm';
import { loginAttempts } from '@shared/schema';
import type { Db } from '../db';

const WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILURES = { email: 8, ip: 30 };
const LOCK_MS = 15 * 60 * 1000;

export async function isLocked(db: Db, keys: string[]): Promise<boolean> {
  for (const key of keys) {
    const [row] = await db.select().from(loginAttempts).where(eq(loginAttempts.key, key));
    if (row?.lockedUntil && row.lockedUntil > new Date()) return true;
  }
  return false;
}

export async function recordFailure(db: Db, key: string) {
  const kind = key.startsWith('ip:') ? 'ip' : 'email';
  const now = new Date();
  const windowStart = new Date(now.getTime() - WINDOW_MS);
  const [row] = await db
    .insert(loginAttempts)
    .values({ key, count: 1, windowStart: now })
    .onConflictDoUpdate({
      target: loginAttempts.key,
      set: {
        count: sql`case when ${loginAttempts.windowStart} < ${windowStart} then 1 else ${loginAttempts.count} + 1 end`,
        windowStart: sql`case when ${loginAttempts.windowStart} < ${windowStart} then ${now} else ${loginAttempts.windowStart} end`,
      },
    })
    .returning();
  if (row && row.count >= MAX_FAILURES[kind]) {
    await db.update(loginAttempts).set({ lockedUntil: new Date(now.getTime() + LOCK_MS) }).where(eq(loginAttempts.key, key));
  }
}

export async function clearFailures(db: Db, key: string) {
  await db.delete(loginAttempts).where(eq(loginAttempts.key, key));
}
