import { createHash, randomUUID } from 'node:crypto';
import { and, eq, inArray, sql, asc } from 'drizzle-orm';
import type { Request } from 'express';
import { inboxItems as items, meetingNotes, users, roles, type MeetingNote } from '@shared/schema';
import type { Db } from '../db';
import { audit } from '../core/audit';
import { conflict, notFound } from '../lib/http';
import { fetchMeetingTranscript } from '../integrations/meeting-transcript';
import {
  MeetingRevisionFailure,
  prepareMeetingRevision,
  type MeetingRevision,
} from '../proposals/meeting-revision';
import { analyzeMeeting, MeetingAnalysisError } from './meeting-analysis';
import { researchMeeting } from './meeting-research';
import { followMeetings } from './meeting-follow';

const hash = (s: string) => createHash('sha256').update(s.trim().toLowerCase()).digest('hex').slice(0, 16);
const key = (n: MeetingNote) => 'meeting-flow:' + n.id;
const oldKey = (n: MeetingNote, t: string) => 'fireflies:' + n.meetingId + ':' + hash(t);
const qualified = (n: MeetingNote) =>
  n.status === 'filed' &&
  !!n.customerId &&
  /\b(proposal|quotation|quote|estimate|design)\b/i.test(n.title) &&
  /\b(review|revisions?|update|changes?|walkthrough|presentation|revisit)\b/i.test(n.title);
const scope = and(eq(items.source, 'meeting-flow'), eq(items.createdByKind, 'system'));
const distinct = (a: string[]) => [...new Set(a.map((x) => x.trim()).filter(Boolean))];
const norm = (v: string) => v.trim().toLowerCase().replace(/\s+/g, ' ');
const closed = () => ({
  status: 'answered',
  answeredByLabel: 'ProTech OS',
  answeredAt: new Date(),
  remindAt: null,
});
function base(n: MeetingNote) {
  return {
    customerId: n.customerId,
    clientLabel: n.customerId ? null : n.title.slice(0, 200),
    createdByKind: 'system',
    createdByLabel: 'ProTech OS',
    source: 'meeting-flow',
    evidenceUrl:
      n.transcriptUrl && /^https:\/\/(app\.)?fireflies\.ai\//i.test(n.transcriptUrl) ? n.transcriptUrl : null,
  };
}

// Durable work record. Only new webhook deliveries or an explicit selection of an existing reminder enter this queue.
export async function queueMeeting(db: Db, n: MeetingNote) {
  if (!n.actionItems.length && !qualified(n)) return false;
  return db.transaction(async (tx) => {
    const inserted = await tx
      .insert(items)
      .values({
        ...base(n),
        ...closed(),
        type: 'action_item',
        dedupeKey: key(n),
        title: 'Processing ' + n.title.slice(0, 260),
        data: { lane: 'activity', meetingId: n.meetingId, phase: 'queued', actions: [] },
      })
      .onConflictDoNothing()
      .returning({ id: items.id });
    await tx.update(meetingNotes).set({ actionItemsHandedAt: new Date() }).where(eq(meetingNotes.id, n.id));
    return !!inserted.length;
  });
}

async function split(db: Db, n: MeetingNote, actions: string[]) {
  const team = await db
    .select({ name: users.name, email: users.email, admin: roles.isAdmin })
    .from(users)
    .innerJoin(roles, eq(roles.id, users.roleId));
  const outside = new Set(
    n.attendees
      .filter(
        (a) =>
          a.email &&
          !a.email.endsWith('@protechaudiovideo.com') &&
          !team.some((u) => u.email.toLowerCase() === a.email?.toLowerCase()),
      )
      .map((a) => norm(a.name ?? ''))
      .filter(Boolean),
  );
  const review: string[] = [],
    waiting: string[] = [];
  for (const task of distinct(actions)) {
    const who = norm(task.match(/^([^:]{1,80}):\s+/)?.[1] ?? '');
    const staff = team.filter((u) => norm(u.name) === who);
    if (who && ((outside.has(who) && !staff.length) || (staff.length === 1 && !staff[0]!.admin)))
      waiting.push(task);
    else review.push(task);
  }
  return { review, waiting };
}

type Result = {
  phase: string;
  consolidated: number;
  waiting: string[];
  review: string[];
  activity: string[];
  revision?: MeetingRevision;
};
export async function processMeeting(db: Db, n: MeetingNote, req: Request | null = null) {
  const lease = randomUUID();
  const [row] = await db
    .update(items)
    .set({
      updatedAt: new Date(),
      data: sql`${items.data} || ${JSON.stringify({ phase: 'running', lease })}::jsonb`,
    })
    .where(
      and(
        scope,
        eq(items.dedupeKey, key(n)),
        sql`(${items.data}->>'phase' = 'queued' or (${items.data}->>'phase'='running' and ${items.updatedAt}<now()-interval '10 minutes'))`,
      ),
    )
    .returning();
  if (!row) {
    const [prev] = await db
      .select()
      .from(items)
      .where(and(scope, eq(items.dedupeKey, key(n))));
    if (prev?.data.phase === 'finished') return prev.data.result as Result;
    throw conflict('Meeting is already being processed.');
  }
  const oldKeys = n.actionItems.map((x) => oldKey(n, x));
  const legacy = oldKeys.length
    ? await db
        .select()
        .from(items)
        .where(
          and(
            eq(items.source, 'fireflies'),
            eq(items.createdByKind, 'system'),
            eq(items.type, 'action_item'),
            inArray(items.dedupeKey, oldKeys),
          ),
        )
    : [];
  const pending = legacy.filter((x) => x.status === 'open' && !x.handler && x.customerId === n.customerId);
  // Reprocessing can include only our own archived reminders, never a human answer.
  const resumed = row.data.resume === true;
  const archived = resumed
    ? legacy.filter(
        (x) =>
          x.status === 'expired' &&
          x.answeredByLabel === 'Meeting consolidation' &&
          !x.handler &&
          x.customerId === n.customerId,
      )
    : [];
  const eligible = legacy.length
    ? n.actionItems.filter((t) => [...pending, ...archived].some((x) => x.dedupeKey === oldKey(n, t)))
    : n.actionItems;
  const fallback = await split(db, n, eligible);
  let { review, waiting } = fallback;
  let activity: string[] = [];
  let revision: MeetingRevision | undefined;
  let issue = '';
  if (qualified(n) && (!legacy.length || eligible.length)) {
    let step = 'transcript';
    try {
      const transcript = await fetchMeetingTranscript(db, n.meetingId);
      step = 'analysis';
      const a = await analyzeMeeting(db, { ...n, actionItems: eligible }, transcript, {
        allowUnlistedEdits: eligible.length === n.actionItems.length,
      });
      step = 'proposal';
      try {
        revision = await prepareMeetingRevision(db, {
          customerId: n.customerId!,
          meetingId: n.meetingId,
          title: n.title,
          occurredAt: new Date(
            n.occurredAt.getTime() + Math.min(480, Math.max(0, n.durationMinutes ?? 0)) * 60000,
          ),
          transcript,
          changes: a.changes,
          conditionalRemovals: a.conditionalRemovals,
        });
      } catch (error) {
        issue = error instanceof MeetingRevisionFailure ? error.message : 'Could not verify a private revision.';
        revision = {
          applied: [],
          unchanged: [],
          review: [
            issue,
            ...a.changes.map(
              (c) =>
                'Not applied — ' +
                c.action +
                ' ' +
                (c.quantity ?? 1) +
                ' × ' +
                c.item +
                (c.location ? ' · ' + c.location : ''),
            ),
          ],
        };
      }
      const questions = distinct([...revision.review, ...a.review]);
      const research = await researchMeeting(db, {
        customerId: n.customerId!,
        quoteId: revision.draftId ?? revision.quoteId,
        questions,
      });
      review = distinct(research.review);
      delete revision.marginPercent;
      waiting = distinct(a.waiting);
      activity = distinct([
        ...revision.applied,
        ...revision.unchanged,
        ...a.resolved,
        ...research.activity,
        ...(revision.network ?? []),
      ]);
      if (!review.length && !waiting.length && !activity.length) review = fallback.review;
    } catch (err) {
      issue =
        err instanceof MeetingAnalysisError
          ? err.message
          : step === 'transcript'
            ? 'Full transcript unavailable.'
            : step === 'analysis'
              ? 'Meeting analysis unavailable.'
              : 'Could not verify a private revision. Check the proposal before proceeding.';
      review = distinct([issue, ...fallback.review]);
    }
  }
  const quoteId = revision?.draftId ?? revision?.quoteId;
  const path = quoteId ? '/proposals/quotes/' + encodeURIComponent(quoteId) : undefined;
  const metadata = { meetingId: n.meetingId, occurredAt: n.occurredAt.toISOString(), quoteId, path };
  const needsReview = !!revision?.draftId || review.length > 0;
  return db.transaction(async (tx) => {
    const [locked] = await tx.select().from(items).where(eq(items.id, row.id)).for('update');
    if (locked?.data.lease !== lease) throw conflict('Meeting changed during processing.');
    const now = new Date();
    const removed = pending.length
      ? await tx
          .update(items)
          .set({
            status: 'expired',
            answeredByLabel: 'Meeting consolidation',
            answeredAt: now,
            updatedAt: now,
            answer: 'Grouped under the original meeting. See Inbox activity for the outcome.',
            remindAt: null,
          })
          .where(
            and(
              inArray(
                items.id,
                pending.map((x) => x.id),
              ),
              eq(items.status, 'open'),
            ),
          )
          .returning({ id: items.id })
      : [];
    if (removed.length !== pending.length) throw conflict('A reminder changed during processing.');
    if (resumed) {
      // Replace only the outstanding machine-generated summary. Keep every human response intact.
      const replaced = await tx
        .update(items)
        .set({
          status: 'expired',
          answer: 'Superseded by transcript review.',
          answeredAt: now,
          answeredByLabel: 'Meeting consolidation',
          remindAt: null,
          dedupeKey: key(n) + ':prior:' + lease,
        })
        .where(and(scope, eq(items.status, 'open'), eq(items.dedupeKey, key(n) + ':decision')))
        .returning({ id: items.id });
      if (!replaced.length) throw conflict('This meeting was reviewed during analysis.');
      await tx
        .update(items)
        .set({
          data: sql`${items.data} || '{"lane":"activity"}'::jsonb`,
          answeredByLabel: 'Meeting consolidation',
          updatedAt: now,
          dedupeKey: sql`${items.dedupeKey} || ${':prior:' + lease}`,
        })
        .where(
          and(
            scope,
            eq(items.status, 'answered'),
            sql`${items.data}->>'lane'='waiting' and ${items.data}->>'meetingId'=${n.meetingId}`,
          ),
        );
    }
    const consolidated = removed.length + archived.length;
    for (const task of waiting)
      await tx
        .insert(items)
        .values({
          ...base(n),
          ...closed(),
          type: 'action_item',
          title: task.slice(0, 300),
          dedupeKey: key(n) + ':waiting:' + hash(task),
          body: n.title,
          data: { ...metadata, lane: 'waiting', actions: [task] },
        })
        .onConflictDoNothing();
    if (needsReview)
      await tx.insert(items).values({
        ...base(n),
        type: 'decision',
        status: 'open',
        dedupeKey: key(n) + ':decision',
        title: ((revision?.draftId ? 'Review private revision · ' : 'Review · ') + n.title).slice(0, 300),
        options: ['Reviewed'],
        body: revision?.draftId
          ? 'Private draft prepared. The original is unchanged. Nothing was sent.'
          : issue
            ? 'Review the remaining work. No changes confirmed.'
            : 'Review these outstanding items together. Nothing was sent.',
        data: { ...metadata, lane: 'decision', actions: distinct([...activity, ...review]), review },
      });
    const result: Result = {
      phase: issue ? 'needs_review' : 'finished',
      consolidated,
      waiting,
      review,
      activity,
      revision,
    };
    await tx
      .update(items)
      .set({
        title: n.title.slice(0, 300),
        updatedAt: now,
        answeredAt: now,
        body: [
          consolidated ? consolidated + ' reminders consolidated.' : '',
          revision?.draftId ? 'Private revision prepared.' : '',
          needsReview ? 'Review created.' : '',
          waiting.length ? waiting.length + ' waiting.' : '',
          'Nothing sent.',
        ]
          .filter(Boolean)
          .join(' '),
        data: {
          ...metadata,
          lane: 'activity',
          phase: 'finished',
          processor: 4,
          actions: distinct([...activity, ...review, ...waiting]),
          result,
        },
      })
      .where(eq(items.id, row.id));
    await audit(tx, req, {
      module: 'missioncontrol',
      action: 'inbox.meeting_processed',
      entity: 'meeting_note',
      entityId: n.id,
      after: {
        archived: removed.map((x) => x.id),
        draftId: revision?.draftId,
        review: needsReview,
        waiting: waiting.length,
        phase: result.phase,
      },
    });
    return result;
  });
}

export async function selectMeeting(db: Db, id: string, req: Request, recheck = false) {
  const [item] = await db
    .select()
    .from(items)
    .where(
      and(
        eq(items.id, id),
        eq(items.source, 'fireflies'),
        eq(items.type, 'action_item'),
        eq(items.createdByKind, 'system'),
      ),
    );
  const match = item?.dedupeKey.match(/^fireflies:(.+):[0-9a-f]{16}$/);
  if (!item || !match || item.handler) throw notFound('Select a Fireflies meeting action.');
  const [note] = await db.select().from(meetingNotes).where(eq(meetingNotes.meetingId, match[1]!));
  if (
    !note ||
    note.customerId !== item.customerId ||
    !note.actionItems.some((t) => oldKey(note, t) === item.dedupeKey)
  )
    throw conflict('Original meeting does not match.');
  if (item.status === 'open') await queueMeeting(db, note);
  else if (item.answeredByLabel !== 'Meeting consolidation') throw conflict('This item was already answered.');
  // Only an explicit private recheck can upgrade an old hold. Never reapply a saved draft.
  if (qualified(note) && item.answeredByLabel === 'Meeting consolidation') {
    await db.transaction(async (tx) => {
      const [previous] = await tx
        .select()
        .from(items)
        .where(and(scope, eq(items.dedupeKey, key(note))))
        .for('update');
      const result = previous?.data.result as Result | undefined;
      if (
        !previous ||
        previous.data.phase !== 'finished' ||
        !result ||
        result.revision?.draftId ||
        (recheck
          ? !(
              [1, 2].includes(Number(previous.data.processor ?? 1)) ||
              (previous.data.processor === 3 && result.phase === 'needs_review')
            )
          : !!previous.data.processor || !!result.revision || result.phase !== 'finished')
      )
        return;
      const [outstanding] = await tx
        .select({ id: items.id })
        .from(items)
        .where(and(scope, eq(items.status, 'open'), eq(items.dedupeKey, key(note) + ':decision')));
      if (!outstanding) return;
      await audit(tx, req, {
        module: 'missioncontrol',
        action: 'inbox.meeting_recheck',
        entity: 'meeting_note',
        entityId: note.id,
        before: { processor: previous.data.processor ?? 1, reviewId: outstanding.id },
        after: { processor: 4 },
      });
      await tx
        .update(items)
        .set({ data: { ...previous.data, phase: 'queued', resume: true }, updatedAt: new Date() })
        .where(eq(items.id, previous.id));
    });
  }
  return processMeeting(db, note, req);
}

export async function runMeetingQueue(db: Db) {
  const candidates = await db
    .select({ note: meetingNotes })
    .from(items)
    .innerJoin(meetingNotes, eq(meetingNotes.meetingId, sql<string>`${items.data}->>'meetingId'`))
    .where(
      and(
        scope,
        sql`(${items.data}->>'phase'='queued' or (${items.data}->>'phase'='running' and ${items.updatedAt}<now()-interval '10 minutes'))`,
      ),
    )
    .orderBy(asc(items.updatedAt))
    .limit(1);
  const followed = await followMeetings(db);
  if (candidates[0]) await processMeeting(db, candidates[0].note);
  return { processed: candidates.length, followed };
}
