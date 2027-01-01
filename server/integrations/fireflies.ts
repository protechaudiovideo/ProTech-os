// Fireflies "transcript ready" → meeting note on the customer (plan 5.12; INTG-020..INTG-025).
// Fireflies calls the webhook with the meeting id when a transcript is done. ProTech OS then reads the meeting's
// title, attendees, summary and action items from the Fireflies GraphQL API (read-only, FIREFLIES_API_KEY), files a
// meeting note on the customer whose email matches an attendee, and keeps the action items on the note. Each
// meeting id is filed once, however many times the webhook fires (Zapier used to re-fire and duplicate notes).
// Meetings with no clear customer go to the CRM review list.

import { eq, sql } from 'drizzle-orm';
import { connectSessions, meetingNotes, users, type MeetingNote } from '@shared/schema';
import { getDb, type Db } from '../db';
import { credential } from './credentials';
import { env } from '../env';
import { importTimeline } from '../crm/admin';
import { matchCustomer, normEmail } from '../crm/matching';
import { claimExternal, finishEvent } from './settings';
import { sha256 } from '../lib/crypto';
import { simulatedProviders } from '../connect/access';

export const FIREFLIES_API = 'https://api.fireflies.ai/graphql';
/** ProTech's own people are never matched as the customer. */
export const INTERNAL_DOMAINS = ['protechaudiovideo.com'];

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;
let fetchImpl: FetchLike | null = null;
/** Tests hand in a fake; nothing in tests reaches Fireflies. */
export function setFirefliesFetch(f: FetchLike | null) {
  fetchImpl = f;
}

export interface FirefliesTranscript {
  id: string;
  title: string | null;
  date: number | string | null;
  duration: number | null;
  transcript_url: string | null;
  organizer_email: string | null;
  user?: { email?: string | null } | null;
  cal_id?: string | null;
  calendar_id?: string | null;
  meeting_link?: string | null;
  privacy?: string | null;
  workspace_users?: string[] | null;
  shared_with?: unknown[] | null;
  meeting_attendance?: Array<{ name?: string | null }> | null;
  is_live?: boolean | null;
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

// https://docs.fireflies.ai/schema/transcript. No audio, video or guest links.
// Select the richer fields only for routing or an explicit private source read.
const PRIVATE_QUERY = QUERY.replace('id title', `id title cal_id calendar_id meeting_link user { email }
    privacy workspace_users shared_with { __typename } meeting_attendance { name } is_live`);

export class FirefliesError extends Error {}
export class SourceRemoved extends FirefliesError {}

/** Reads one transcript. The API key goes only in the Authorization header and is never logged. */
export async function fetchTranscript(meetingId: string, key: string | null | undefined = env().FIREFLIES_API_KEY, privateMetadata = false): Promise<FirefliesTranscript> {
  if (!key) throw new FirefliesError('FIREFLIES_API_KEY is not set');
  if (!fetchImpl && simulatedProviders() && new URL(env().DATABASE_URL).pathname.endsWith('_e2e')) {
    const room = /^fixture-(\d{11})$/.exec(meetingId)?.[1];
    if (!room) throw new FirefliesError('Unknown test meeting');
    const [session] = await getDb().select({created:connectSessions.createdAt, recorded:connectSessions.recordingAt})
      .from(connectSessions).where(eq(connectSessions.roomId,room));
    if (!session) throw new SourceRemoved('Unknown test room');
    const owner = 'admin@e2e.test';
    return {
      id: meetingId, title: 'Proposal review', date: (session.recorded ?? session.created).getTime(), duration: 10,
      user: { email: owner }, organizer_email: owner, participants: [owner, 'pm@e2e.test'],
      privacy: 'participants', shared_with: [], meeting_attendees: [], meeting_attendance: [],
      transcript_url: 'https://app.fireflies.ai/view/' + meetingId,
      meeting_link: 'https://us02web.zoom.us/j/' + room + '?pwd=fixture',
      summary: { overview: 'Fixture review of the speaker plan.', action_items: 'Mike will confirm the four speaker locations.' },
    };
  }
  if (privateMetadata && !fetchImpl && (env().NODE_ENV !== 'production' || env().CONNECT_TEST_PROVIDERS === '1'
      || (env().VERCEL_ENV && env().VERCEL_ENV !== 'production'))) throw new FirefliesError('Live Connect access is disabled');
  const res = await (fetchImpl ?? fetch)(FIREFLIES_API, {
    method: 'POST', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(8000),
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify({ query: privateMetadata ? PRIVATE_QUERY : QUERY, variables: { id: meetingId } }),
  });
  if (res.status === 404) throw new SourceRemoved('Fireflies meeting unavailable');
  if (!res.ok) throw new FirefliesError(`Fireflies answered ${res.status}`);
  const json = (await res.json()) as { data?: { transcript?: FirefliesTranscript | null }; errors?: Array<{ code?: string; extensions?: { code?: string } }> };
  if (json.errors?.some(e => (e.code ?? e.extensions?.code) === 'object_not_found')) {
    throw new SourceRemoved('Fireflies meeting unavailable');
  }
  if (json.errors?.length) throw new FirefliesError('Fireflies rejected the transcript request');
  if (json.data?.transcript === null) throw new SourceRemoved('Fireflies has no transcript with that id');
  if (!json.data?.transcript) throw new FirefliesError('Fireflies returned an incomplete response');
  if (json.data.transcript.id !== meetingId) throw new FirefliesError('Fireflies returned a different meeting');
  return json.data.transcript;
}

// A just-admitted bot can precede availability of the transcript. A signed
// event plus one active meeting under the connected account can indicate
// presence, never host confirmation or the availability of a summary.
// https://docs.fireflies.ai/graphql-api/query/active-meetings
async function activeMeeting(id: string, key: string): Promise<FirefliesTranscript> {
  const query = 'query Arrival { user { email } active_meetings { id title organizer_email meeting_link start_time } }';
  const res = await (fetchImpl ?? fetch)(FIREFLIES_API, {
    method: 'POST', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(8000),
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
    body: JSON.stringify({ query }),
  });
  if (!res.ok) throw new FirefliesError('Fireflies did not confirm bot admission');
  type Live = Pick<FirefliesTranscript,'id'|'title'|'organizer_email'|'meeting_link'> & {start_time:string};
  const result = await res.json() as { errors?: unknown[]; data?: { user?: { email?: string }; active_meetings?: Live[] } };
  const matches = result.data?.active_meetings?.filter(m => m.id === id);
  if (result.errors?.length || matches?.length !== 1) throw new FirefliesError('Fireflies did not confirm bot admission');
  const m = matches[0]!;
  return { id, title:m.title, date:m.start_time, duration:null, transcript_url:null, user:result.data?.user,
    organizer_email:m.organizer_email, meeting_link:m.meeting_link, participants:null, meeting_attendees:null, summary:null };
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

// Persist a single work record. A scheduled processor reads the full transcript
// outside the webhook timeout and never converts individual bullets to approvals.
export async function onMeetingActionItems(db: Db, note: MeetingNote) {
  const { queueMeeting } = await import('../inbox/meeting-flow');
  const queued = await queueMeeting(db, note);
  return { handed: queued, reason: queued ? 'queued' : 'no new work', posted: 0 };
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
  if (!/^[a-zA-Z0-9_-]{1,200}$/.test(meetingId) ||
      (event !== 'meeting.summarized' && event !== 'meeting.bot_joined' && event !== 'Transcription completed')) {
    return { status: 'ignored' };
  }

  const [already] = await db.select({ id: meetingNotes.id }).from(meetingNotes).where(eq(meetingNotes.meetingId, meetingId));
  if (already) {
    const [existing] = await db.select().from(meetingNotes).where(eq(meetingNotes.id,already.id));
    if (event !== 'meeting.bot_joined' && existing && !existing.actionItemsHandedAt) await onMeetingActionItems(db, existing);
    return { status: 'duplicate', noteId: already.id };
  }
  const { hasConnectHistory, reserveMeeting, routePrivateMeeting, failedDelivery } = await import('../connect/intake');
  const history = await hasConnectHistory(db);
  if (event === 'meeting.bot_joined' && !history) return { status: 'ignored' };
  // The legacy delivery and the bot signal cannot consume the signed summary.
  const purpose = event === 'meeting.bot_joined' ? 'arrival' : event === 'meeting.summarized' ? 'summary' : 'legacy';
  const key = history ? purpose + ':' + sha256(meetingId) : meetingId;
  const claimed = await claimExternal(db, 'fireflies', 'meeting', key);
  if (!claimed) return { status: 'duplicate' };

  try {
    const key = await credential(db, 'FIREFLIES_API_KEY');
    const t = await fetchTranscript(meetingId, key, history).catch(error => {
      if (purpose !== 'arrival' || !key || !(error instanceof SourceRemoved)) throw error;
      return activeMeeting(meetingId, key);
    });
    const result = await db.transaction(async tx => {
      await reserveMeeting(tx, meetingId);
      const [duplicate] = await tx.select({id: meetingNotes.id}).from(meetingNotes).where(eq(meetingNotes.meetingId, meetingId));
      if (duplicate) {
        await finishEvent(tx, claimed.id, { status: 'ignored', summary: 'Meeting already filed' });
        return { status: 'duplicate' as const };
      }
      const routed = history || await hasConnectHistory(tx) ? await routePrivateMeeting(tx, t, purpose) : null;
      if (routed || purpose === 'arrival') {
        if (routed === 'failed') return { status: 'failed' as const };
        await finishEvent(tx, claimed.id, { status: 'ignored', summary: 'Delivery handled without a client entry' });
        return { status: 'ignored' as const };
      }
      return fileClientMeeting(tx, t, event, claimed);
    });
    if (result.status === 'failed') throw new FirefliesError('Meeting summary is not available yet');
    return result;
  } catch (err) {
    await finishEvent(db, claimed.id, { status: 'error', summary: `Could not file the meeting: ${err instanceof FirefliesError ? err.message : 'processing failed'}` });
    if (history && purpose === 'summary') {
      // Even a failure marking the private card must return a retryable
      // response with no database or provider details.
      try { await failedDelivery(db, meetingId); } catch { /* the claim is retryable */ }
    }
    throw new FirefliesError('Could not file the meeting');
  }
}

// Keep all client-side effects together, strictly after private routing and in
// the same per-meeting transaction as the decision to allow public intake.
async function fileClientMeeting(
  db: Db, t: FirefliesTranscript, event: string, claimed: { id: string },
): Promise<FirefliesOutcome> {
  const meetingId = t.id;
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
  await db.transaction(tx => onMeetingActionItems(tx, note)).catch((err) => console.error('Fireflies: action items not handed to the inbox', err instanceof Error ? err.message.slice(0, 200) : ''));
  await finishEvent(db, claimed.id, {
    status, customerId: customerId ?? null,
    summary: status === 'filed'
      ? `Meeting “${title}” filed on the customer${items.length ? ` with ${items.length} action item${items.length === 1 ? '' : 's'}` : ''}`
      : `Meeting “${title}” has no clear customer: waiting on the review list`,
    data: { noteId: note.id, actionItems: items.length },
  });
  return { status, noteId: note.id, customerId: customerId ?? null };
}
