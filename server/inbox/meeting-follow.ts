// Reconcile only our own tracked commitments. A new reply, view or elapsed
// deadline alone is never evidence that somebody did what they promised.
import { and, eq, gt, inArray, isNull, lte, sql } from 'drizzle-orm';
import { clientDocuments, inboxItems, meetingNotes, salesInquiries, type InboxItem } from '@shared/schema';
import { audit } from '../core/audit';
import type { Db } from '../db';

const WEEK = 7 * 86_400_000;
const system = and(
  eq(inboxItems.source, 'meeting-flow'),
  eq(inboxItems.createdByKind, 'system'),
  isNull(inboxItems.createdById),
  isNull(inboxItems.handler),
);
const waiting = and(
  system,
  eq(inboxItems.status, 'answered'),
  eq(inboxItems.type, 'action_item'),
  sql`${inboxItems.data}->>'lane' = 'waiting'`,
);
type Evidence = { kind: string; id: string; time: Date; text?: string; plans?: boolean; quoteId?: string };
const hasPlans = /\b(?:floor[ -]?plans?|blueprints?)\b/i;
const proposal = /\b(?:review|accept|approve|sign|decide on)\b.*\b(?:proposal|quote|estimate)\b/i;
const uncertain =
  /\?|\b(?:not|never|pending|unsure|undecided|incorrect|instead|would|might|could|if|maybe|waiting|considering|still|need to|will|haven['’]t|don['’]t|didn['’]t|won['’]t|can['’]t|isn['’]t)\b/i;

function proof(row: InboxItem, task: string, e: Evidence) {
  if (
    /\b(?:and|then|also|vendor|supplier|manufacturer|distributor|installer|technician|engineer|electrician)\b/i.test(
      task,
    )
  )
    return false;
  if (e.quoteId) {
    // Accept/decline supersede a request to review. A declined quote does not prove acceptance.
    return (
      e.quoteId === row.data.quoteId &&
      proposal.test(task) &&
      (e.kind === 'accepted' || /\b(?:review|decide on)\b/i.test(task))
    );
  }
  if (proposal.test(task)) return false;
  const text = e.text ?? '';
  if (!text || uncertain.test(text)) return false;
  if (hasPlans.test(task)) {
    return (
      !!e.plans &&
      hasPlans.test(text) &&
      /\b(?:attached|enclosed)\b/i.test(text) &&
      /\b(?:send|provide|share|forward|email|submit)\b/i.test(task)
    );
  }
  // Explicit past-tense statement about the same subject, e.g. "We discussed
  // the paint colors". Do not interpret loose keyword overlap as completion.
  const verb = /\b(discuss|confirm|select|choose|verify|decide on|identify|provide|share)\b/i.exec(task);
  if (!verb) return false;
  const topic = task
    .slice(verb.index + verb[0].length)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/^(?:the|a|an) /, '');
  if (topic.length < 8 || !topic.includes(' ')) return false;
  // A direct named answer to the exact subject ("Our cabinet finish is Walnut").
  // Keep promises, questions, qualified answers and multiple choices open.
  if (e.kind !== 'meeting' && /^(?:confirm|identify|provide|share|verify)$/i.test(verb[0])) {
    const fact = /^(?:our |my |the )?([a-z0-9 ]+) is (.{2,70})[.!]?$/i.exec(text.trim());
    const value = fact?.[2]?.replace(/[.!]$/, '') ?? '';
    if (
      fact?.[1]?.toLowerCase() === topic &&
      /^[A-Z0-9][A-Za-z0-9&-]*(?: [A-Z0-9][A-Za-z0-9&-]*){0,3}$/.test(value) &&
      !/\b(?:unknown|tbd|unconfirmed|unavailable|uncertain|unresolved|changing|none|cancelled|canceled|unspecified|undetermined|or|and|to|be|determined|decided)\b/i.test(
        value,
      )
    )
      return true;
  }
  const past: Record<string, string> = {
    identify: 'identified',
    provide: 'provided',
    share: 'shared',
    discuss: 'discussed',
    confirm: 'confirmed',
    select: 'selected',
    choose: 'chose',
    verify: 'verified',
    'decide on': 'decided on',
  };
  const phrase = past[verb[0].toLowerCase()];
  return text.split(/[.!?\n]/).some((sentence) => {
    const normalized = sentence
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .trim();
    const speaker = e.kind === 'meeting' ? '(?:the )?(?:client|customer)' : '(?:i|we)';
    return new RegExp('^' + speaker + ' (?:have )?' + phrase + ' (?:the )?' + topic + '$').test(normalized);
  });
}

async function evidence(db: Db, customerId: string, since: Date, now: Date) {
  const results: Evidence[] = [];
  const replies = await db
    .select()
    .from(salesInquiries)
    .where(
      and(
        eq(salesInquiries.customerId, customerId),
        inArray(salesInquiries.state, ['lead', 'project']),
        inArray(salesInquiries.origin, ['gmail', 'justcall']),
        inArray(salesInquiries.channel, ['email', 'text']),
        gt(salesInquiries.receivedAt, since),
        lte(salesInquiries.receivedAt, now),
      ),
    );
  for (const r of replies) {
    const text = r.facts.message ?? '';
    results.push({
      kind: r.channel,
      id: r.id,
      time: r.receivedAt,
      plans: r.facts.plansAttached,
      text: r.channel === 'email' ? text.replace(/^[^\n]+\n\n/, '') : text,
    });
  }
  const meetings = await db
    .select()
    .from(meetingNotes)
    .where(
      and(
        eq(meetingNotes.customerId, customerId),
        eq(meetingNotes.status, 'filed'),
        gt(meetingNotes.occurredAt, since),
        lte(meetingNotes.occurredAt, now),
      ),
    );
  for (const m of meetings) results.push({ kind: 'meeting', id: m.id, time: m.occurredAt, text: m.summary ?? '' });
  const docs = await db
    .select()
    .from(clientDocuments)
    .where(and(eq(clientDocuments.customerId, customerId), eq(clientDocuments.kind, 'proposal')));
  for (const d of docs) {
    const time = d.acceptedAt ?? d.declinedAt;
    if (time && time > since && time <= now)
      results.push({ kind: d.acceptedAt ? 'accepted' : 'declined', id: d.id, quoteId: d.refId, time });
  }
  return results;
}

// Escalate only after a week of *tracking*. Reprocessing an old meeting must
// not recreate an inbox full of old reminders. Never reopen a reviewed decision.
async function staleReview(db: Db, meetingId: string, rows: InboxItem[], now: Date) {
  const dedupeKey = 'meeting-flow:follow:' + meetingId;
  const [open] = await db
    .select()
    .from(inboxItems)
    .where(and(system, eq(inboxItems.status, 'open'), sql`${inboxItems.data}->>'meetingId' = ${meetingId}`))
    .for('update');
  if (open && open.dedupeKey !== dedupeKey) return;
  if (!rows.length) {
    if (!open) return;
    await db
      .update(inboxItems)
      .set({
        status: 'expired',
        answer: 'All tracked replies received.',
        answeredByLabel: 'ProTech OS',
        answeredAt: now,
        updatedAt: now,
      })
      .where(eq(inboxItems.id, open.id));
    await audit(db, null, {
      module: 'missioncontrol',
      action: 'meeting.follow_complete',
      entity: 'inbox_item',
      entityId: open.id,
    });
    return;
  }
  if (!open && !rows.some((r) => +now - +r.createdAt >= WEEK)) return;
  const actions = rows.map((r) => (r.data.actions as string[])[0]!);
  const first = rows[0]!;
  const data = { meetingId, actions, lane: 'decision', path: first.data.path };
  const body = 'These commitments are still waiting for confirmation. Reviewing this reminder does not contact anyone.';
  if (open) {
    if (JSON.stringify(open.data.actions) === JSON.stringify(actions)) return;
    await db.update(inboxItems).set({ data, updatedAt: now }).where(eq(inboxItems.id, open.id));
    await audit(db, null, {
      module: 'missioncontrol',
      action: 'meeting.follow_updated',
      entity: 'inbox_item',
      entityId: open.id,
    });
    return;
  }
  const [review] = await db
    .insert(inboxItems)
    .values({
      type: 'decision',
      dedupeKey,
      customerId: first.customerId,
      source: 'meeting-flow',
      createdByKind: 'system',
      createdByLabel: 'ProTech OS',
      title: 'Review outstanding commitments',
      body,
      options: ['Reviewed'],
      data,
      evidenceUrl: first.evidenceUrl,
      remindAt: null,
    })
    .onConflictDoNothing({ target: inboxItems.dedupeKey })
    .returning({ id: inboxItems.id });
  if (review)
    await audit(db, null, {
      module: 'missioncontrol',
      action: 'meeting.follow_review',
      entity: 'inbox_item',
      entityId: review.id,
    });
}

/** Count resolved commitments, not stale reviews. Never send, place an order or change proposal status. */
export async function followMeetings(db: Db): Promise<number> {
  return db.transaction(async (tx) => {
    const now = new Date();
    const tracked = await tx
      .select({
        item: inboxItems,
        meetingId: meetingNotes.meetingId,
        since: meetingNotes.occurredAt,
        attendees: meetingNotes.attendees,
      })
      .from(inboxItems)
      .innerJoin(
        meetingNotes,
        and(
          eq(meetingNotes.customerId, inboxItems.customerId),
          eq(meetingNotes.status, 'filed'),
          sql`${meetingNotes.meetingId} = ${inboxItems.data}->>'meetingId'`,
        ),
      )
      .where(waiting)
      .orderBy(inboxItems.id)
      .for('update');
    const remaining = new Map<string, InboxItem[]>();
    const byCustomer = new Map<string, Date>();
    for (const { item, since } of tracked) {
      const id = item.customerId!;
      if (!byCustomer.has(id) || since < byCustomer.get(id)!) byCustomer.set(id, since);
    }
    let count = 0;
    for (const [id, since] of byCustomer) {
      const events = await evidence(tx, id, since, now);
      for (const { item, meetingId, since: after, attendees } of tracked) {
        if (item.customerId !== id) continue;
        const tasks = item.data.actions;
        if (!Array.isArray(tasks) || tasks.length !== 1 || typeof tasks[0] !== 'string') continue;
        if (!remaining.has(meetingId)) remaining.set(meetingId, []);
        const owner = /^([^:]{1,80}):\s+/.exec(tasks[0])?.[1]?.trim().toLowerCase();
        const linked =
          !owner ||
          ['customer', 'client'].includes(owner) ||
          attendees.some(
            (a) =>
              a.name?.toLowerCase() === owner && a.email && !a.email.toLowerCase().endsWith('@protechaudiovideo.com'),
          );
        const match = linked && events.find((e) => e.time > after && proof(item, tasks[0], e));
        if (!match) {
          remaining.get(meetingId)!.push(item);
          continue;
        }
        const event = { kind: match.kind, id: match.id, at: match.time.toISOString() };
        await tx
          .update(inboxItems)
          .set({
            data: { ...item.data, lane: 'activity', proof: event },
            answer: 'Confirmed by a later ' + (match.quoteId ? 'proposal decision' : match.kind) + '.',
            answeredAt: now,
            answeredByLabel: 'ProTech OS',
            updatedAt: now,
            remindAt: null,
          })
          .where(eq(inboxItems.id, item.id));
        await audit(tx, null, {
          module: 'missioncontrol',
          action: 'meeting.commitment_resolved',
          entity: 'inbox_item',
          entityId: item.id,
          after: event,
        });
        count++;
      }
    }
    for (const [meetingId, rows] of remaining) await staleReview(tx, meetingId, rows, now);
    return count;
  });
}
