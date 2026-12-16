// A fixed-window rate limit kept in Postgres (works across serverless instances). Used by public
// endpoints such as the client intake link (audit A-INT-09).
import { sql } from 'drizzle-orm';
import { loginAttempts } from '@shared/schema';
import type { Db } from '../db';
import { HttpError } from './http';

export async function rateLimit(db: Db, key: string, limit: number, windowMs: number) {
  const now = new Date();
  const windowStart = new Date(now.getTime() - windowMs);
  const [row] = await db
    .insert(loginAttempts)
    .values({ key: `rl:${key}`, count: 1, windowStart: now })
    .onConflictDoUpdate({
      target: loginAttempts.key,
      set: {
        count: sql`case when ${loginAttempts.windowStart} < ${windowStart} then 1 else ${loginAttempts.count} + 1 end`,
        windowStart: sql`case when ${loginAttempts.windowStart} < ${windowStart} then ${now} else ${loginAttempts.windowStart} end`,
      },
    })
    .returning({ count: loginAttempts.count });
  if ((row?.count ?? 0) > limit) throw new HttpError(429, 'Too many requests. Please wait a few minutes and try again.', 'rate_limited');
}
