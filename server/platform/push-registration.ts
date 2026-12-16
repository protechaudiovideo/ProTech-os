import { sql, type SQLWrapper } from 'drizzle-orm';

// The launch snapshot copied Preview browser endpoints. Their push messages would
// open the demo, even if the live and preview VAPID keys match. Only registrations
// made after the production database was prepared can be used by the live site.
export function registeredHere(createdAt: SQLWrapper) {
  return process.env.VERCEL_ENV === 'production'
    ? sql`${createdAt} > (select prepared_at from drizzle.live_snapshot where id = 1)`
    : sql`true`;
}
