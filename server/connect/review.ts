import { randomUUID } from 'node:crypto';
import { and, eq, isNotNull, sql } from 'drizzle-orm';
import type { RecapDetail } from '@shared/connect';
import { connectRecaps, connectReviews, inboxItems, type ConnectSession } from '@shared/schema';
import type { Db } from '../db';
import { env } from '../env';
import { isOperationsOwner } from '../access/owner';
import type { Principal } from '../access/permissions';
import { sha256 } from '../lib/crypto';
import { badRequest, conflict, forbidden, notFound } from '../lib/http';
import { activeRoster, connectAudit, eligible, findSite, hostEmail, sameSite } from './access';

export const REVIEW_SOURCE = 'connect-review';
type Source = { meetingId: string; summary: string; actions: string[]; playback: boolean };

// Bind each selection to its actual source and wording, independent of order
// or duplicate lines. Never accept arbitrary follow-up text from the browser.
function candidates(recap: Source) {
  const result = new Map<string, string>();
  for (const line of recap.actions) {
    const text = line.trim();
    if (!text) continue;
    const normalized = text.normalize('NFC').toLowerCase().replace(/\s+/g, ' ');
    const id = sha256(JSON.stringify([recap.meetingId, normalized]));
    if (!result.has(id)) result.set(id, text);
  }
  return result;
}

export async function reviewDetail(db: Db, session: ConnectSession, recap: Source): Promise<RecapDetail> {
  const rows = await db.select({ id: connectReviews.candidateId }).from(connectReviews)
    .where(and(eq(connectReviews.sessionId, session.id), isNotNull(connectReviews.inboxId)));
  const selected = new Set(rows.map(row => row.id));
  return {
    summary: recap.summary, playback: recap.playback,
    actions: Array.from(candidates(recap), ([id, text]) => ({ id, text, reviewed: selected.has(id) })),
  };
}

// Called under the session lock, after the provider permission check. The
// public Inbox relation contains only a generic reminder with a random key.
// Nothing from the transcript goes to the meeting automation or a notification.
export async function submitReview(db: Db, p: Principal, session: ConnectSession, recap: Source, candidateId: string) {
  if (!eligible(p) || !hostEmail(p.email) || p.userId !== session.ownerId || p.email.toLowerCase() !== session.ownerEmail ||
      !(await isOperationsOwner(db, p))) throw forbidden('Only the signed-in company owner can request this review.');
  if (!candidates(recap).has(candidateId)) throw conflict('The proposed action changed. Open the recap again.');
  const [source] = await db.select({ id: connectRecaps.meetingId }).from(connectRecaps).where(and(
    eq(connectRecaps.sessionId, session.id), eq(connectRecaps.meetingId, recap.meetingId),
    eq(connectRecaps.ownerEmail, session.ownerEmail), eq(connectRecaps.status, 'ready'),
  ));
  if (!source || !sameSite(session, await findSite(db, session.jobId)) || !(await activeRoster(db, session))) throw notFound();

  const [claim] = await db.insert(connectReviews).values({ candidateId, sessionId: session.id })
    .onConflictDoNothing().returning({ id: connectReviews.candidateId });
  if (!claim) {
    const [existing] = await db.select().from(connectReviews).where(eq(connectReviews.candidateId, candidateId));
    if (existing?.sessionId === session.id && existing.inboxId) return;
    throw conflict('Check the current recap association before retrying.');
  }
  const [item] = await db.insert(inboxItems).values({
    type: 'action_item', source: REVIEW_SOURCE, dedupeKey: REVIEW_SOURCE + ':' + randomUUID(),
    title: 'Review a private follow-up', options: ['Reviewed'],
    body: 'Open “Why?” for the selected action in its recap. Marking it reviewed only closes this reminder.',
  }).returning({ id: inboxItems.id });
  await db.update(connectReviews).set({ inboxId: item!.id }).where(eq(connectReviews.candidateId, candidateId));
  await connectAudit(db, session.id, p.userId, 'review.requested', { candidateId });
}

// One atomic cleanup, including items already settled. The private audit
// remains. No stale Inbox link can survive a source removal or correction.
export async function clearReviews(db: Db, sessionId: string) {
  await db.execute(sql`with removed as (
    delete from core.connect_reviews where session_id = ${sessionId} returning inbox_id
  ) delete from core.inbox_items where source = ${REVIEW_SOURCE} and id in (select inbox_id from removed)`);
}

// ownerId is derived only by ownerSession, never accepted as input. Compute
// the private link at read time so a corrected site, detached source or
// revoked member also disappears from the Inbox and its counts. Opening it
// checks the Fireflies source again in Connect before showing any content.
export function reviewPath(ownerId?: string) {
  const allowed = (env().CONNECT_ALLOWED_EMAILS ?? '').toLowerCase().split(',').map(v => v.trim()).filter(Boolean);
  const hosts = allowed.filter(hostEmail);
  if (!ownerId || !hosts.length) return sql<string | null>`null::text`;
  return sql<string | null>`case when ${inboxItems.source} = ${REVIEW_SOURCE} then (
    select '/projects/' || s.job_id || '?connect=' || s.id || '&candidate=' || r.candidate_id
    from core.connect_reviews r
    join core.connect_sessions s on s.id=r.session_id and s.owner_id=${ownerId}
    join core.connect_members m on m.session_id=s.id and m.user_id=s.owner_id and m.role='owner' and m.email=s.owner_email
    join core.connect_recaps recap on recap.session_id=s.id and recap.status='ready' and recap.owner_email=s.owner_email
    join intake.job_sites j on j.job_id=s.job_id and j.customer_id=s.customer_id and j.property_id=s.property_id and j.property_key=s.property_key
    join core.customers c on c.id=s.customer_id and c.removed_at is null and c.merged_into_id is null
    where r.inbox_id=core.inbox_items.id and s.recap='ready' and s.owner_email in (${sql.join(hosts.map(h => sql`${h}`), sql`,`)})
      and s.recording_at + s.retention_days * interval '24 hours' > now()
      and exists (select from core.connect_members a where a.session_id=s.id and a.role='participant')
      and not exists (
        select from core.connect_members a join core.users u on u.id=a.user_id join core.roles role on role.id=u.role_id
        left join core.role_permissions rp on rp.role_id=u.role_id and rp.module='crm'
        left join core.user_permission_overrides up on up.user_id=u.id and up.module='crm'
        where a.session_id=s.id and (
          a.revoked_at is not null or a.consent is distinct from s.scope or a.email<>lower(u.email)
          or a.email not in (${sql.join(allowed.map(e => sql`${e}`), sql`,`)})
          or not u.is_active or (u.auth_method is not null and u.invite_accepted_at is null)
          or (not role.is_admin and coalesce(up.level, rp.level, 'none')='none')
        )
      )
  ) end`;
}

// No arbitrary free-text answers, outbound handler, approval or task updates.
export async function closeReview(db: Db, id: string, ownerId: string | undefined, input: { answer?: string; outcome?: string | null }) {
  if (!ownerId) throw notFound();
  return db.transaction(async tx => {
    // Match detach and revoke lock order (session before Inbox item).
    const [review] = (await tx.execute<{ sessionId: string; candidateId: string }>(sql`
      select r.session_id as "sessionId", r.candidate_id as "candidateId"
      from core.connect_reviews r join core.connect_sessions s on s.id=r.session_id
      where r.inbox_id=${id} and s.owner_id=${ownerId} for update of s
    `)).rows;
    if (!review) throw notFound();
    const [item] = await tx.select().from(inboxItems).where(and(eq(inboxItems.id, id), isNotNull(reviewPath(ownerId)))).for('update');
    if (!item) throw notFound();
    if (input.answer !== 'Reviewed' || input.outcome) throw badRequest('Choose Reviewed to close this reminder.');
    if (item.status !== 'open') return { item, already: true };
    const [settled] = await tx.update(inboxItems).set({
      status: 'answered', answer: 'Reviewed', answeredAt: new Date(), updatedAt: new Date(),
    }).where(eq(inboxItems.id, id)).returning();
    await connectAudit(tx, review.sessionId, ownerId, 'review.closed', { candidateId: review.candidateId });
    return { item: settled!, already: false };
  });
}
