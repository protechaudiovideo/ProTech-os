import { sql, type SQL } from 'drizzle-orm';

// Package Track stores UTC in timestamp columns without a zone. Convert to an instant
// before asking for the Eastern day so the database session cannot shift a delivery.
export function deliveryDay(utc: SQL) {
  return sql`((${utc}) at time zone 'UTC' at time zone 'America/New_York')::date`;
}

// Legacy date-only estimates are midnight UTC. New calendar estimates use noon UTC.
// Keep the written day for those estimates. Actual scans are always instants.
export function estimateDay(utc: SQL) {
  return sql`case when (${utc})::time = time '00:00:00' then (${utc})::date else ${deliveryDay(utc)} end`;
}
