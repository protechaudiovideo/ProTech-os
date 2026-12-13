// Parking tickets ↔ Ben's inbox (PKT-040..PKT-043). A ticket waiting for Ben posts one approval item:
// "Pay ticket #… $… (plate …, due …)?" with Approve / Dispute / Don't pay. Answering there does what the ticket page's
// buttons do (decideTicket), for a signed-in admin only. Each request is its own item (a newer request, e.g. after a
// change or a higher PPA amount, makes the older one "no longer needed"); deciding on the ticket page settles it.
import { and, eq, like, sql } from 'drizzle-orm';
import { inboxItems, type ParkingTicket } from '@shared/schema';
import { dollars, payAmountCents } from '@shared/parking-tickets';
import type { Db } from '../db';
import { forbidden } from '../lib/http';
import { expireInboxItems, postInboxItem, registerInboxHandler, type InboxActor } from '../inbox/store';
import { decideTicket, setParkingHooks } from './service';

export const PARKING_HANDLER = 'parkingtickets.decide';
const prefix = (id: string) => `parking:approval:${id}:`;

async function assertAdmin(db: Db, actor: InboxActor) {
  if (actor.kind !== 'person' || !actor.id) throw forbidden('Only Ben (an admin) can approve or decline this.');
  const [row] = (await db.execute<{ is_admin: boolean }>(sql`select r.is_admin from core.users u join core.roles r on r.id = u.role_id where u.id = ${actor.id}`)).rows;
  if (!row?.is_admin) throw forbidden('Only Ben (an admin) can approve or decline this.');
}

registerInboxHandler(PARKING_HANDLER, async ({ db, item, outcome, actor, answer }) => {
  await assertAdmin(db, actor);
  const decision = outcome === 'approved' ? 'approve' : /dispute/i.test(answer) ? 'dispute' : 'void';
  const note = /^(approve|decline|dispute|don.?t pay|do not pay)$/i.test(answer.trim()) ? null : answer.slice(0, 1000);
  await decideTicket(db, String(item.data.ticketId), decision, { id: actor.id, name: actor.label, kind: 'person' }, note);
});

export function approvalTitle(t: ParkingTicket) {
  const amount = t.ppaAmountCents ?? payAmountCents(t);
  const bits = [t.plate ? `plate ${t.plate}${t.plateState ? ` ${t.plateState}` : ''}` : null, t.dueDate ? `due ${t.dueDate}` : null].filter(Boolean);
  return `Pay ticket #${t.citationNumber ?? '?'} ${dollars(amount)}${bits.length ? ` (${bits.join(', ')})` : ''}?`;
}

export async function postApprovalItem(db: Db, t: ParkingTicket) {
  const key = `${prefix(t.id)}${(t.approvalRequestedAt ?? t.updatedAt).getTime()}`;
  await expireInboxItems(db, and(like(inboxItems.dedupeKey, `${prefix(t.id)}%`), sql`${inboxItems.dedupeKey} <> ${key}`)!, 'Replaced by a newer request for this ticket');
  const [job] = t.jobId ? (await db.execute<{ customer_id: string | null }>(sql`select customer_id from core.projects where id = ${t.jobId}`)).rows : [];
  const lines = [
    [t.violationText, t.violationCode ? `(${t.violationCode})` : null].filter(Boolean).join(' '),
    t.location ? `At ${t.location}${t.issueDate ? ` on ${t.issueDate}${t.issueTime ? ` ${t.issueTime}` : ''}` : ''}.` : null,
    `Photographed by ${t.takenByName ?? 'someone'}${t.vehicle ? ` (${t.vehicle})` : ''}.`,
    t.ppaAmountCents != null ? `The PPA site now shows ${dollars(t.ppaAmountCents)} (the ticket said ${dollars(payAmountCents(t))}). ${t.ppaNote ?? ''}` : null,
    t.reviewedByName ? `Checked by ${t.reviewedByName}.` : null,
    'Approve sends it to Penny to pay on the PPA site. ProTech OS keeps no card.',
  ].filter(Boolean);
  return postInboxItem(db, {
    type: 'parking_ticket', dedupeKey: key, customerId: job?.customer_id ?? null, coreProjectId: t.jobId ?? null, clientLabel: 'Parking tickets',
    title: approvalTitle(t).slice(0, 300), body: lines.join('\n').slice(0, 4000),
    options: ['Approve', 'Dispute', "Don't pay"], evidenceUrl: `/parking-tickets/${t.id}`, source: 'parkingtickets', createdBy: 'Parking tickets',
    onAnswer: PARKING_HANDLER, data: { ticketId: t.id },
  });
}

/** The ticket was decided or changed elsewhere: settle (or drop) its open item without running the handler. */
export async function settleApprovalItems(db: Db, t: Pick<ParkingTicket, 'id'>, why: string, byLabel = 'ProTech OS') {
  const status = /approve/i.test(why) ? 'approved' : /dispute|don.?t pay|not paying/i.test(why) ? 'declined' : 'expired';
  if (status === 'expired') return expireInboxItems(db, like(inboxItems.dedupeKey, `${prefix(t.id)}%`), why);
  return db.update(inboxItems)
    .set({ status, answer: why, answeredByLabel: byLabel, answeredAt: new Date(), remindAt: null, updatedAt: new Date() })
    .where(and(like(inboxItems.dedupeKey, `${prefix(t.id)}%`), eq(inboxItems.status, 'open')))
    .returning({ id: inboxItems.id });
}

setParkingHooks({
  onApprovalNeeded: async (db, t) => { await postApprovalItem(db, t); },
  onApprovalGone: async (db, t, why) => { await settleApprovalItems(db, t, why); },
});
