import { and, eq, inArray, or, sql } from 'drizzle-orm';
import {
  connectSessions as sessions, connectMembers as members, connectRecaps as recaps, connectAudits,
  type ConnectRecap, type ConnectSession,
} from '@shared/schema';
import { normEmail } from '../crm/matching';
import type { Db } from '../db';
import { parseActionItems, type FirefliesTranscript as Transcript } from '../integrations/fireflies';
import { sha256 } from '../lib/crypto';
import { seal } from '../lib/seal';
import { activeRoster, connectAudit, connectEnabled, privateRoutingEnabled } from './access';
import { attendees, references, siteCurrent, sourceOwner, sourceConflict, scopeConflict } from './intake-checks';

export async function hasConnectHistory(db: Db) {
  return !!(await db.select({ id: sessions.id }).from(sessions).limit(1))[0];
}

// Share one lock with manual association. A concurrent legacy webhook and a
// signed summary cannot decide on two different destinations for the same ID.
export async function reserveMeeting(db: Db, id: string) {
  await db.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'connect:fireflies:' + id},0))`);
}

export async function matchingSessions(db: Db, t: Transcript) {
  const { room, hint, instance } = references(t);
  const roomId = room || hint;
  if (!roomId && !instance) return [];
  return db.select().from(sessions).where(or(
    roomId ? eq(sessions.roomId, roomId) : undefined,
    instance ? inArray(sessions.occurrenceId, [instance, instance + '@google.com']) : undefined,
  )).limit(2);
}

// Hints can withhold an event, never publish it or create a verified link.
// Include past sessions: operational rollback is not privacy rollback.
async function uncertain(db: Db, t: Transcript) {
  if (/^protech connect\b/i.test(t.title?.trim() ?? '')) return true;
  const { series } = references(t);
  const roster = [...attendees(t).ids];
  const owners = [sourceOwner(t), normEmail(t.organizer_email)].filter((e): e is string => !!e);
  const allStaff = roster.length && sql`not exists (
    select 1 from unnest(array[${sql.join(roster.map(email => sql`${email}`),sql`,`)}]::text[]) as r(email)
    where not exists (select 1 from core.connect_members accepted
      where accepted.session_id = ${sessions.id} and accepted.email = r.email))`;
  const day = typeof t.date === 'number' ? t.date : Date.parse(String(t.date));
  const at = Number.isFinite(new Date(day).getTime()) ? new Date(day) : new Date();
  const near = sql`${sessions.createdAt} <= ${at}::timestamptz + interval '5 minutes'
    and coalesce(${sessions.endedAt}, ${sessions.expiresAt}) >= ${at}::timestamptz - interval '5 minutes'`;
  const [match] = await db.select({ id: sessions.id }).from(sessions)
    .leftJoin(members, and(eq(members.sessionId, sessions.id), eq(members.role, 'participant')))
    .where(or(
      series ? sql`regexp_replace(${sessions.occurrenceId}, '(_[0-9]{8}(T[0-9]{6}Z)?)?(@google.com)?$', '', 'i') = ${series}` : undefined,
      and(owners.length ? inArray(sessions.ownerEmail, owners) : undefined, or(
        // Overlap outside a session's time window is not enough to divert
        // an unrelated client call attended by the same two employees.
        roster.length ? and(inArray(members.email, roster), or(near, allStaff || undefined)) : undefined,
        and(near, !t.meeting_link ? undefined : sql`${sessions.recordingAt} is not null`),
      )),
    )).limit(1);
  return !!match;
}

function clean(value: string) {
  return value.replace(/(?:https?:\/\/|www\.)\S+|(?:\w+\.)?zoom\.us\/\S+|(?:passcode|password|pwd)\s*[:=]?\s*\S+/gi, '[removed]');
}

export function privateContent(t: Transcript) {
  if (!t.summary || t.is_live) return null;
  const summary = clean((t.summary.overview || t.summary.short_summary || '').trim()).slice(0, 20_000);
  const actions = parseActionItems(t.summary.action_items).map(item => clean(item).slice(0, 2_000));
  return summary || actions.length ? { summary, actions } : null;
}

export async function storeRecap(
  db: Db, s: ConnectSession | null, t: Transcript,
  status: Exclude<ConnectRecap['status'], 'detached'>, basis: string,
  actor: string | null = null, evidence: Record<string, unknown> = {},
) {
  const fields = {
    sessionId: s?.id ?? null, ownerEmail: sourceOwner(t), status, basis, confirmedById: actor,
    sealedRecap: status === 'ready' ? seal(privateContent(t)) : null, updatedAt: new Date(),
  };
  await db.insert(recaps).values({ ...fields, meetingId: t.id })
    .onConflictDoUpdate({ target: recaps.meetingId, set: fields });
  if (!s) return;
  if (status !== 'pending' && (s.recap !== 'ready' || status === 'ready')) {
    await db.update(sessions).set({ recap: status, updatedAt: new Date(), version: sql`${sessions.version}+1` })
      .where(eq(sessions.id, s.id));
  }
  await connectAudit(db, s.id, actor, 'recap.' + status, { basis, source: sha256(t.id), ...evidence });
}

async function noteArrival(db: Db, s: ConnectSession, t: Transcript) {
  if (s.endedAt || s.stoppedAt || s.call === 'cancelled') return;
  // A check in Zoom may have set botAt before the signed delivery arrived.
  // Count distinct provider IDs only, never a retry of the same signal.
  const [other] = await db.select({ id: connectAudits.id }).from(connectAudits).where(and(
    eq(connectAudits.sessionId, s.id), eq(connectAudits.action, 'recorder.arrived'),
    sql`${connectAudits.evidence}->>'source' <> ${sha256(t.id)}`,
  )).limit(1);
  const permitted = !other && connectEnabled() && privateRoutingEnabled() && s.method === 'fireflies' && s.scope !== 'off' &&
    !['stop_required','declined','off'].includes(s.capture) && !sourceConflict(t, s) &&
    await siteCurrent(db, s) && await activeRoster(db, s, true);
  const capture = permitted ? (s.capture === 'recording' ? 'recording' : 'present') : 'stop_required';
  await db.update(sessions).set({
    botAt: s.botAt ?? new Date(), capture, updatedAt: new Date(), version: sql`${sessions.version}+1`,
  }).where(eq(sessions.id, s.id));
  await connectAudit(db, s.id, null, other ? 'recorder.additional' : 'recorder.arrived', { capture, source: sha256(t.id) });
}

// A transport failure cannot identify a new job. If a bot signal already
// reserved this ID, reflect the failure on that session and allow a retry.
export async function failedDelivery(db: Db, id: string) {
  await db.transaction(async tx => {
    await reserveMeeting(tx, id);
    const [row] = await tx.update(recaps).set({
      status: 'failed', basis: 'Could not check Fireflies. Retry after reconnecting.', updatedAt: new Date(),
    }).where(and(eq(recaps.meetingId, id), eq(recaps.status, 'pending'))).returning({ sessionId: recaps.sessionId });
    if (!row?.sessionId) return;
    await tx.update(sessions).set({ recap: 'failed', updatedAt: new Date(), version: sql`${sessions.version}+1` })
      .where(and(eq(sessions.id, row.sessionId), sql`${sessions.recap} <> 'ready'`));
    await connectAudit(tx, row.sessionId, null, 'recap.failed', { source: sha256(id), basis: 'Delivery failed' });
  });
}

/** Return null only when ordinary intake is allowed. Invoked inside the
 * transaction that owns the delivery lock and any subsequent client filing. */
export async function routePrivateMeeting(db: Db, t: Transcript, purpose: 'summary'|'arrival'|'legacy') {
  const [prior] = await db.select().from(recaps).where(eq(recaps.meetingId, t.id));
  if (prior && ['ready','detached','review'].includes(prior.status)) return 'reserved';
  const candidates = await matchingSessions(db,t);
  if (!prior && !candidates.length && !(await uncertain(db,t))) return null;
  const only = candidates.length === 1 ? candidates[0] : null;
  const id = prior?.sessionId ?? only?.id;
  const [s] = id ? await db.select().from(sessions).where(eq(sessions.id, id)).for('update') : [];
  if (purpose !== 'summary') {
    if (!prior) await storeRecap(db, s ?? null, t, 'pending', 'Waiting for a signed summary.');
    if (purpose === 'arrival' && s && only?.id === s.id) await noteArrival(db, s, t);
    return 'reserved';
  }
  if (!privateContent(t)) {
    await storeRecap(db, s ?? null, t, 'failed', 'The summary is not available yet. Retry after processing.');
    return 'failed';
  }
  const reason = !s || s.id !== only?.id ? 'Verify the room and calendar occurrence.' :
    !connectEnabled() || !privateRoutingEnabled() ? 'Automatic linking is paused.' :
    s.recap === 'ready' ? 'A recording is already linked to this session.' :
    sourceConflict(t, s) ?? await scopeConflict(db, t, s);
  await storeRecap(db, s ?? null, t, reason ? 'review' : 'ready',
    reason ?? (references(t).room ? 'Verified Zoom room' : 'Verified calendar occurrence'));
  return 'reserved';
}
