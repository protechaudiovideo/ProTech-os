import { and, between, eq, inArray, isNull } from 'drizzle-orm';
import { properties, salesInquiries, serviceTickets, type InquiryRow } from '@shared/schema';
import { OPEN_STATUSES } from '@shared/service';
import type { Db } from '../../db';
import { normAddress } from '../matching';
import { sameIssue } from './evidence';

// The caller has already checked the service permission and exact client.
// Use only open tickets that came through intake and still belong to that
// client and site. Do not append private content to the broader timeline.
export async function matchingTickets(db: Db, row: InquiryRow, customerId: string, siteId?: string) {
  if (!row.facts.message) return [];
  const window = 72 * 3600_000;
  const prior = await db
    .select({ id: serviceTickets.id, facts: salesInquiries.facts, channel: salesInquiries.channel })
    .from(salesInquiries)
    .innerJoin(serviceTickets, eq(serviceTickets.id, salesInquiries.ticketId))
    .where(
      and(
        eq(salesInquiries.customerId, customerId),
        eq(salesInquiries.state, 'service'),
        between(salesInquiries.receivedAt, new Date(+row.receivedAt - window), new Date(+row.receivedAt + window)),
        eq(serviceTickets.customerId, customerId),
        siteId ? eq(serviceTickets.siteId, siteId) : isNull(serviceTickets.siteId),
        inArray(serviceTickets.status, [...OPEN_STATUSES]),
        isNull(serviceTickets.closedAt),
        isNull(serviceTickets.resolvedAt),
      ),
    )
    .for('update');
  if (!prior.length) return [];
  // A ticket can predate creation of a Service site. In a household with
  // multiple properties, both originals must then identify the same address.
  const multiple =
    !siteId &&
    (
      await db
        .select({ id: properties.id })
        .from(properties)
        .where(and(eq(properties.customerId, customerId), eq(properties.isBilling, false)))
        .limit(2)
    ).length > 1;
  const matches = prior.filter((other) => {
    if (multiple && (!row.facts.address1 || !other.facts.address1)) return false;
    for (const key of ['address1', 'address2', 'city', 'state', 'postalCode'] as const) {
      const a = normAddress(row.facts[key]),
        b = normAddress(other.facts[key]);
      if (a !== b && ((a && b) || (multiple && key === 'address2'))) return false;
    }
    return sameIssue(row, other);
  });
  return [...new Set(matches.map((m) => m.id))];
}
