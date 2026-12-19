// Fireflies "transcript ready" → meeting note on the customer (plan 5.12; INTG-020..INTG-025).
// Fireflies calls the webhook with the meeting id when a transcript is done. ProTech OS then reads the meeting's
// title, attendees, summary and action items from the Fireflies GraphQL API (read-only, FIREFLIES_API_KEY), files a
// meeting note on the customer whose email matches an attendee, and keeps the action items on the note. Each
// meeting id is filed once, however many times the webhook fires (Zapier used to re-fire and duplicate notes).
// Meetings with no clear customer go to the CRM review list.
import { createHash } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { meetingNotes, users, type MeetingNote } from '@shared/schema';
import type { Db } from '../db';
import { credential } from './credentials';
import { env } from '../env';
import { importTimeline } from '../crm/admin';
import { matchCustomer, normEmail } from '../crm/matching';
import { claimExternal, finishEvent } from './settings';
import { inboxPeople, postInboxItem } from '../inbox/store';
import { notify } from '../platform/notifications';

export const FIREFLIES_API = 'https://api.fireflies.ai/graphql';
/** ProTech's own people are never matched as the customer. */
export const INTERNAL_DOMAINS = ['protechaudiovideo.com'];

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;
let fetchImpl: FetchLike = (u, i) => fetch(u, i);
/** Tests hand in a fake; nothing in tests reaches Fireflies. */
export function setFirefliesFetch(f: FetchLike | null) {
  fetchImpl = f ?? ((u, i) => fetch(u, i));
}

export interface FirefliesTranscript {
  id: string;
  title: string | null;
  date: number | string | null;
  duration: number | null;
  transcript_url: string | null;
  organizer_email: string | null;
  participants: string[] | null;
  meeting_attendees: Array<{ displayName?: string | null; email?: string | null; name?: string | null }> | null;
  summary: { overview?: string | null; short_summary?: string | null; action_items?: string | null } | null;
}

const QUERY = `query Transcript($id: String!) {
  transcript(id: $id) {
    id title date duration transcript_url organizer_email participants
    meeting_attendees { displayName email name }
    summary { overview short_summary action_items }
  }
}`;

export class FirefliesError extends Error {}

/** Reads one transcript. The API key goes only in the Authorization header and is never logged. */
export async function fetchTranscript(meetingId: string, key: string | null | undefined = env().FIREFLIES_API_KEY): Promise<FirefliesTranscript> {
  if (!key) throw new FirefliesError('FIREFLIES_API_KEY is not set');
  const res = await fetchImpl(FIREFLIES_API, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000),
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify({ query: QUERY, variables: { id: meetingId } }),
  });
  if (!res.ok) throw new FirefliesError(`Fireflies answered ${res.status}`);
  const json = (await res.json()) as { data?: { transcript?: FirefliesTranscript | null }; errors?: Array<{ message?: string }> };
  if (json.errors?.length) throw new FirefliesError('Fireflies rejected the transcript request');
  if (!json.data?.transcript) throw new FirefliesError('Fireflies has no transcript with that id');
  if (json.data.transcript.id !== meetingId) throw new FirefliesError('Fireflies returned a different meeting');
  return json.data.transcript;
}

/**
 * Fireflies writes action items as lines, grouped under bold attendee names ("**Ben Longjohn**"). Returns one string
 * per item, with the person in front when there is one ("Ben Longjohn: send the proposal").
 */
export function parseActionItems(text: string | null | undefined): string[] {
  if (!text) return [];
  const out: string[] = [];
  let owner: string | null = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const header = /^\*\*(.+?)\*\*:?$/.exec(line);
    if (header) {
      owner = header[1]!.trim();
      continue;
    }
    const item = line.replace(/^[-*•\d.)\s]+/, '').replace(/\s*\(\d{1,2}:\d{2}(:\d{2})?\)\s*$/, '').trim();
    if (item) out.push(owner ? `${owner}: ${item}` : item);
  }
  return out.slice(0, 100);
}

export function attendeesOf(t: FirefliesTranscript): Array<{ name: string | null; email: string | null }> {
  const seen = new Map<string, { name: string | null; email: string | null }>();
  for (const a of t.meeting_attendees ?? []) {
    const email = normEmail(a.email);
    const name = (a.displayName ?? a.name ?? '').trim() || null;
    seen.set(email ?? `name:${name}`, { name, email });
  }
  for (const p of t.participants ?? []) {
    for (const part of String(p).split(/[,;]/)) {
      const email = normEmail(part);
      if (email && email.includes('@') && !seen.has(email)) seen.set(email, { name: null, email });
    }
  }
  return [...seen.values()].filter((a) => a.email || a.name);
}

async function internalEmails(db: Db): Promise<Set<string>> {
  const rows = await db.select({ email: users.email }).from(users);
  return new Set(rows.map((r) => r.email.toLowerCase()));
}

const isInternal = (email: string, staff: Set<string>) => staff.has(email) || INTERNAL_DOMAINS.some((d) => email.endsWith(`@${d}`));

/**
 * Hand-off to the approvals inbox (plan 5.2, INTG-023, TOD-024): one inbox item ("action item") per action item, with
 * the meeting as the evidence. The dedupe key is the meeting id and the item's text, so a repeat never posts twice;
 * then meeting_notes.action_items_handed_at is set.
 */
export async function onMeetingActionItems(db: Db, note: MeetingNote): Promise<{ handed: boolean; reason: string; posted?: number }> {
  if (!note.actionItems.length) return { handed: false, reason: 'no action items' };
  let posted = 0;
  const when = note.occurredAt.toLocaleDateString('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric' });
  for (const text of note.actionItems) {
    const key = createHash('sha256').update(text.trim().toLowerCase()).digest('hex').slice(0, 16);
    const { created } = await postInboxItem(db, {
      type: 'action_item', dedupeKey: `fireflies:${note.meetingId}:${key}`, customerId: note.customerId ?? null,
      clientLabel: note.customerId ? null : note.title.slice(0, 200),
      title: text.slice(0, 300), body: `From the meeting “${note.title}” on ${when}.`,
      evidenceUrl: note.transcriptUrl ?? (note.customerId ? `/customers/${note.customerId}` : null),
      source: 'fireflies', createdBy: 'Fireflies', notify: false,
    });
    if (created) posted++;
  }
  await db.update(meetingNotes).set({ actionItemsHandedAt: new Date() }).where(eq(meetingNotes.id, note.id));
  if (posted) {
    const people = await inboxPeople(db);
    if (people.length) {
      await notify(db, {
        userIds: people, module: 'missioncontrol', kind: 'inbox_items', category: 'inbox',
        title: `${posted} action item${posted === 1 ? '' : 's'} from “${note.title}”`.slice(0, 300), url: '/inbox', dedupeKey: `fireflies-items:${note.meetingId}`,
      });
    }
  }
  return { handed: true, reason: 'posted to the inbox', posted };
}

export function noteBody(t: FirefliesTranscript, items: string[], attendees: Array<{ name: string | null; email: string | null }>): string {
  const parts: string[] = [];
  const overview = (t.summary?.overview ?? t.summary?.short_summary ?? '').trim();
  if (overview) parts.push(overview);
  if (items.length) parts.push(`Action items:\n${items.map((i) => `- ${i}`).join('\n')}`);
  const who = attendees.map((a) => a.name ?? a.email).filter(Boolean);
  if (who.length) parts.push(`Attendees: ${who.join(', ')}`);
  if (t.transcript_url && /^https:\/\//i.test(t.transcript_url)) parts.push(`Transcript: ${t.transcript_url}`);
  parts.push('From Fireflies');
  return parts.join('\n\n').slice(0, 50_000);
}

export type FirefliesOutcome = { status: 'filed' | 'review' | 'ignored' | 'duplicate'; noteId?: string; customerId?: string | null };

/** Fireflies webhook body: { meetingId, eventType: "Transcription completed", clientReferenceId? }. */
export async function handleFireflies(db: Db, raw: unknown): Promise<FirefliesOutcome> {
  const body = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const meetingId = typeof body.meetingId === 'string' ? body.meetingId.trim() : typeof body.meeting_id === 'string' ? body.meeting_id.trim() : '';
  // V2 sends transcribed before summarized. Do not consume the meeting ID
  // until the summary is ready. Continue accepting existing V1 subscriptions.
  const event = body.event ?? body.eventType ?? body.event_type;
  if (!meetingId || meetingId.length > 200 ||
      (event !== 'meeting.summarized' && event !== 'Transcription completed')) return { status: 'ignored' };

  const [already] = await db.select({ id: meetingNotes.id }).from(meetingNotes).where(eq(meetingNotes.meetingId, meetingId));
  if (already) return { status: 'duplicate', noteId: already.id };
  const claimed = await claimExternal(db, 'fireflies', 'meeting', meetingId);
  if (!claimed) return { status: 'duplicate' };

  try {
    const t = await fetchTranscript(meetingId, await credential(db, 'FIREFLIES_API_KEY'));
    if (event === 'meeting.summarized' && !t.summary) throw new FirefliesError('Meeting summary is not available yet');
    const title = (t.title ?? '').trim() || 'Meeting';
    const items = parseActionItems(t.summary?.action_items);
    const attendees = attendeesOf(t);
    const staff = await internalEmails(db);
    const external = attendees.filter((a) => !a.email || !isInternal(a.email, staff));

    // One customer whose email matches an outside attendee (or the organizer, when that is not ProTech).
    const emails = [...new Set([...external.map((a) => a.email), t.organizer_email ? normEmail(t.organizer_email) : null].filter((e): e is string => Boolean(e) && !isInternal(e!, staff)))];
    const matched = new Set<string>();
    let ambiguous = false;
    for (const email of emails) {
      const m = await matchCustomer(db, { email });
      if (m.status === 'matched') matched.add(m.customerId);
      if (m.status === 'several') ambiguous = true;
    }
    const customerId = !ambiguous && matched.size === 1 ? [...matched][0]! : undefined;
    const dateMs = typeof t.date === 'number' ? t.date : t.date ? Date.parse(String(t.date)) : NaN;
    const occurredAt = Number.isFinite(dateMs) ? new Date(dateMs) : new Date();
    const firstOutside = external.find((a) => a.email) ?? external[0];

    const counts = await importTimeline(db, {
      source: 'fireflies',
      events: [{
        sourceRef: `fireflies:${meetingId}`, kind: 'note', occurredAt: occurredAt.toISOString(), title: `Meeting notes: ${title}`.slice(0, 300),
        body: noteBody(t, items, attendees), customerId,
        // No fallback to the first attendee. That could silently resolve a multi-client meeting.
        group: `meeting:${meetingId}`, groupLabel: `Meeting “${title}”${firstOutside ? ` with ${firstOutside.name ?? firstOutside.email}` : ''}`.slice(0, 300),
      }],
    }, null);
    const status: 'filed' | 'review' = counts.toReview ? 'review' : 'filed';
    const [timeline] = customerId
      ? (await db.execute<{ id: string }>(sql`select id from core.timeline_events where module = 'import:fireflies' and source_ref = ${`fireflies:${meetingId}`}`)).rows
      : [];
    const [note] = await db.insert(meetingNotes).values({
      meetingId, customerId: customerId ?? null, title, occurredAt,
      durationMinutes: typeof t.duration === 'number' ? Math.round(t.duration) : null,
      summary: (t.summary?.overview ?? t.summary?.short_summary ?? null)?.slice(0, 20_000) ?? null,
      actionItems: items, attendees, transcriptUrl: t.transcript_url && /^https:\/\//i.test(t.transcript_url) ? t.transcript_url : null,
      status, timelineEventId: timeline?.id ?? null,
    }).onConflictDoNothing().returning();
    if (!note) {
      await finishEvent(db, claimed.id, { status: 'ignored', summary: 'Meeting already filed' });
      return { status: 'duplicate' };
    }
    // The note is filed either way; a failed hand-off leaves action_items_handed_at empty (shown on the note).
    await onMeetingActionItems(db, note).catch((err) => console.error('Fireflies: action items not handed to the inbox', err instanceof Error ? err.message.slice(0, 200) : ''));
    await finishEvent(db, claimed.id, {
      status, customerId: customerId ?? null,
      summary: status === 'filed'
        ? `Meeting “${title}” filed on the customer${items.length ? ` with ${items.length} action item${items.length === 1 ? '' : 's'}` : ''}`
        : `Meeting “${title}” has no clear customer: waiting on the review list`,
      data: { noteId: note.id, actionItems: items.length },
    });
    return { status, noteId: note.id, customerId: customerId ?? null };
  } catch (err) {
    await finishEvent(db, claimed.id, { status: 'error', summary: `Could not file the meeting: ${err instanceof FirefliesError ? err.message : 'processing failed'}` });
    throw new FirefliesError('Could not file the meeting');
  }
}
