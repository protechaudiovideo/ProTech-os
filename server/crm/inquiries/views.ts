import { and, asc, desc, eq, sql } from 'drizzle-orm';
import type { z } from 'zod';
import { salesInquiries as messages, type InquiryRow } from '@shared/schema';
import type { InquiryDetail, InquiryList, InquiryListRow, listInput } from '@shared/inquiries';
import { worksTickets } from '@shared/service';
import { atLeast } from '@shared/modules';
import type { Db } from '../../db';
import type { Principal } from '../../access/permissions';
import { hasScope } from '../../access/middleware';
import { notFound } from '../../lib/http';
import { sha256 } from '../../lib/crypto';
import { inquiryAppointment } from './bookings';
import { candidates, identify, publicCandidate } from './match';

export const canRouteService = (p: Principal) => worksTickets(p) && hasScope(p, 'service', 'edit');
const canReadService = (p: Principal) => atLeast(p.access.service ?? 'none', 'view') && hasScope(p, 'service', 'view');
export const gmailLink = (sourceId: string) => `https://mail.google.com/mail/u/0/#all/${encodeURIComponent(sourceId)}`;

const fields = {
  id: messages.id,
  channel: messages.channel,
  receivedAt: messages.receivedAt,
  state: messages.state,
  reason: messages.reason,
  name: sql<
    string | null
  >`coalesce(${messages.facts}->>'name', ${messages.facts}->>'phone', ${messages.facts}->>'email')`,
  work: sql<string | null>`${messages.facts}->>'work'`,
  customerId: messages.customerId,
  leadId: messages.leadId,
  projectId: messages.projectId,
  ticketId: messages.ticketId,
};
const summary = (r: Omit<InquiryListRow, 'receivedAt'> & { receivedAt: Date }, p: Principal): InquiryListRow => ({
  ...r,
  receivedAt: r.receivedAt.toISOString(),
  ticketId: canReadService(p) ? r.ticketId : null,
});

export function rowSummary(r: InquiryRow, p: Principal): InquiryListRow {
  const { id, channel, receivedAt, state, reason, customerId, leadId, projectId, ticketId, facts: f } = r;
  return summary(
    {
      id,
      channel,
      receivedAt,
      state,
      reason,
      customerId,
      leadId,
      projectId,
      ticketId,
      name: f.name ?? f.phone ?? f.email ?? null,
      work: f.work ?? null,
    },
    p,
  );
}

export async function listInquiries(db: Db, p: Principal, q: z.infer<typeof listInput>): Promise<InquiryList> {
  const where = and(
    q.state === 'all' ? undefined : eq(messages.state, q.state),
    q.channel ? eq(messages.channel, q.channel) : undefined,
    q.leadId ? eq(messages.leadId, q.leadId) : undefined,
    q.projectId ? eq(messages.projectId, q.projectId) : undefined,
    q.sourceId ? eq(messages.sourceId, q.sourceId) : undefined,
  );
  const [rows, [count]] = await Promise.all([
    db
      .select(fields)
      .from(messages)
      .where(where)
      .orderBy(q.state === 'review' ? asc(messages.receivedAt) : desc(messages.receivedAt), messages.id)
      .limit(q.limit)
      .offset(q.offset),
    db
      .select({ total: sql<number>`count(*)::int` })
      .from(messages)
      .where(where),
  ]);
  return { items: rows.map((r) => summary(r, p)), total: count.total };
}

export async function currentChoices(db: Db, p: Principal, row: InquiryRow, extraId?: string) {
  const matches = row.state === 'review' ? await identify(db, row.facts) : null;
  const ids = [...(matches?.candidates ?? [])];
  if (row.customerId) ids.push(row.customerId);
  if (extraId && row.state === 'review') ids.push(extraId);
  const people = await candidates(db, ids);
  const confirmed = row.customerId ?? (matches?.exact.length === 1 ? matches.exact[0] : undefined);
  const appointmentCheck =
    row.state === 'review' || row.state === 'lead' ? await inquiryAppointment(db, p, row, confirmed) : null;
  const version = sha256(JSON.stringify([row, people, appointmentCheck]));
  return { people, version, appointmentCheck, identifiers: matches?.identifiers ?? [] };
}

export async function inquiryDetail(db: Db, p: Principal, id: string, extraId?: string): Promise<InquiryDetail> {
  const [row] = await db.select().from(messages).where(eq(messages.id, id));
  if (!row) throw notFound('Inquiry not found.');
  const { people, version, appointmentCheck } = await currentChoices(db, p, row, extraId);
  const group = row.leadId
    ? eq(messages.leadId, row.leadId)
    : row.projectId
      ? eq(messages.projectId, row.projectId)
      : row.ticketId && row.customerId && canReadService(p)
        ? and(eq(messages.ticketId, row.ticketId), eq(messages.customerId, row.customerId))
        : null;
  const related = group
    ? await db.select(fields).from(messages).where(group).orderBy(desc(messages.receivedAt), messages.id).limit(50)
    : [];
  return {
    ...rowSummary(row, p),
    sourceId: row.sourceId,
    origin: row.origin,
    facts: row.facts,
    originalUrl: row.origin === 'gmail' ? gmailLink(row.sourceId) : null,
    canService: canRouteService(p),
    appointmentCheck,
    version,
    candidates: people.map(publicCandidate),
    related: related.map((r) => summary(r, p)),
  };
}
