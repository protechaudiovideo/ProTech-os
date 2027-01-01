import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import {
  connectSessions as sessions, connectMembers as members, connectRecaps as recaps, meetingNotes,
  type ConnectRecap, type ConnectSession,
} from '@shared/schema';
import type { SessionAction } from '@shared/connect';
import type { Principal } from '../access/permissions';
import type { Db } from '../db';
import { credential } from '../integrations/credentials';
import { fetchTranscript, SourceRemoved } from '../integrations/fireflies';
import { getIntegrationSetting } from '../integrations/settings';
import { sha256 } from '../lib/crypto';
import { badRequest, conflict, notFound } from '../lib/http';
import { rateLimit } from '../lib/rate-limit';
import { unseal } from '../lib/seal';
import { connectAudit, connectEnabled, eligible, hostEmail } from './access';
import { expired, playbackUrl, privateViewer, scopeConflict, siteCurrent, sourceConflict } from './intake-checks';
import { matchingSessions, privateContent, storeRecap } from './intake';
import { clearReviews } from './review';

type Session = ConnectSession;
type Repair = Omit<Extract<SessionAction,{kind:'attach'|'retry'|'relink'|'detach'}>, 'expectedVersion'>;
const attached = (id: string) => and(eq(recaps.sessionId,id), eq(recaps.status,'ready'));

async function checkViewer(db: Db, p: Principal, s: Session, owner = false) {
  if (!eligible(p) || !await siteCurrent(db, s) ||
      (owner && (!p.isAdmin || s.ownerId !== p.userId || s.ownerEmail !== p.email.toLowerCase() || !hostEmail(p.email)))) throw notFound();
  const [member] = await db.select().from(members).where(and(eq(members.sessionId, s.id),
    eq(members.userId, p.userId), eq(members.email, p.email.toLowerCase()), isNull(members.revokedAt)));
  if (!member || (owner && member.role !== 'owner')) throw notFound();
}

async function fetchSource(db: Db, meetingId: string) {
  if (!(await getIntegrationSetting(db, 'fireflies')).enabled) throw conflict('The Fireflies connection is off.');
  await rateLimit(db, 'connect:recap', 24, 60_000);
  const key = await credential(db, 'FIREFLIES_API_KEY');
  if (!key) throw conflict('Connect Fireflies before checking the recap.');
  return fetchTranscript(meetingId, key, true);
}

// Keep a tombstone for deduplication and rerouting. Delete the OS copy and
// invalidate review links in the same transaction. This never deletes a source.
async function remove(
  db: Db, s: Session, row: ConnectRecap, state: 'detached'|'review',
  basis: string, actor: string | null = null, reason?: string,
) {
  await db.update(recaps).set({ status: state, sealedRecap: null, basis, updatedAt: new Date(), confirmedById: actor })
    .where(and(eq(recaps.meetingId, row.meetingId), eq(recaps.sessionId, s.id)));
  if (row.status === 'ready') await clearReviews(db, s.id);
  await db.update(sessions).set({
    recap: row.status !== 'ready' && s.recap === 'ready' ? 'ready' : state === 'detached' ? 'none' : 'review',
    version: sql`${sessions.version}+1`, updatedAt: new Date(),
  }).where(eq(sessions.id, s.id));
  await connectAudit(db, s.id, actor, 'recap.' + state, { basis, source: sha256(row.meetingId),
    ...(reason && { reasonDigest: sha256(reason) }) });
}

async function currentCopy(db: Db, p: Principal, s: Session) {
  await checkViewer(db, p, s);
  const [initial] = await db.select().from(recaps).where(attached(s.id));
  if (!initial) return null;
  // Revalidate directly with the provider on explicit opens. A transport
  // failure hides playback and contents, but must not erase a valid source.
  const source = expired(s) ? null : await fetchSource(db, initial.meetingId).catch(err =>
    err instanceof SourceRemoved ? null : undefined);
  if (source === undefined) return null;
  return db.transaction(async tx => {
    const [fresh] = await tx.select().from(sessions).where(eq(sessions.id, s.id)).for('update');
    if (!fresh || fresh.jobId !== s.jobId || fresh.recap !== 'ready') return null;
    await checkViewer(tx, p, fresh);
    const [row] = await tx.select().from(recaps).where(attached(s.id));
    if (!row || row.meetingId !== initial.meetingId || row.sealedRecap !== initial.sealedRecap) return null;
    if (!source || expired(fresh)) {
      await remove(tx, fresh, row, 'detached', expired(fresh) ? 'Retention expired' : 'Source unavailable');
      return null;
    }
    const reason = sourceConflict(source, fresh, !!row.confirmedById) ?? await scopeConflict(tx, source, fresh);
    if (reason) {
      await remove(tx, fresh, row, 'review', reason);
      return null;
    }
    if (!privateViewer(source, p.email)) return null;
    const live = privateContent(source);
    let saved: typeof live;
    try { saved = unseal<typeof live>(row.sealedRecap, null); } catch { return null; }
    if (!live || JSON.stringify(saved) !== JSON.stringify(live)) {
      await remove(tx, fresh, row, 'review', 'The Fireflies summary changed. Retry to review the new version.');
      return null;
    }
    return { ...live, url: playbackUrl(source), meetingId: row.meetingId };
  });
}

export async function readRecap(db: Db, p: Principal, session: Session) {
  const view = await currentCopy(db, p, session);
  if (!view) return null;
  const { url, ...contents } = view;
  return { ...contents, playback: !!url };
}

export async function playbackRecap(db: Db, p: Principal, session: Session) {
  const view = await currentCopy(db, p, session);
  if (!view?.url) throw notFound('Authenticated playback is unavailable.');
  return view.url;
}

export async function reviewRecaps(db: Db, p: Principal, session: Session) {
  await checkViewer(db, p, session, true);
  // An unbound or other owner's candidate cannot be exposed on this job.
  return db.select({ meetingId: recaps.meetingId, reason: recaps.basis }).from(recaps)
    .where(and(eq(recaps.sessionId, session.id), eq(recaps.ownerEmail, session.ownerEmail),
      inArray(recaps.status, ['review','failed','pending','ready'])))
    .orderBy(desc(recaps.updatedAt)).limit(20);
}

/** Called with the target session locked and expected version checked. The
 * provider ID alone cannot authorize viewing or moving another job's source. */
export async function repairRecap(db: Db, p: Principal, s: Session, input: Repair) {
  await checkViewer(db, p, s, true);
  const { kind } = input;
  const manual = kind === 'attach' || kind === 'relink';
  if (!connectEnabled() && kind !== 'detach') throw conflict('Connect is paused.');
  if (manual && (input.confirmJobId !== s.jobId || input.confirmOwnerId !== s.ownerId ||
      input.confirmPropertyId !== s.propertyId)) throw badRequest('Confirm the job, property and recording owner.');
  const reason = input.reason?.trim();
  if ((kind === 'detach' || kind === 'relink') && !reason) throw badRequest('Provide a correction reason.');
  const known = !manual && !input.meetingId ? await reviewRecaps(db, p, s) : [];
  const id = input.meetingId?.trim() || (known.length === 1 ? known[0]?.meetingId : null);
  if (!id || !/^[\w-]{1,200}$/.test(id)) throw badRequest('Select the Fireflies meeting ID.');
  // A webhook may hold this key while acquiring a session lock. Do not wait
  // for it with the target locked. No pre-approval survives a collision.
  const [lock] = (await db.execute<{ held:boolean }>(sql`select pg_try_advisory_xact_lock(
    hashtextextended(${'connect:fireflies:' + id},0)) as held`)).rows;
  if (!lock?.held) throw conflict('Delivery in progress. Reload this session.');
  const [knownNote] = await db.select({ id: meetingNotes.id }).from(meetingNotes).where(eq(meetingNotes.meetingId, id));
  if (knownNote) throw conflict('This recording is already filed outside Connect.');
  const [row] = await db.select().from(recaps).where(eq(recaps.meetingId, id));
  if (row?.ownerEmail && row.ownerEmail !== s.ownerEmail && row?.sessionId !== s.id) throw notFound();
  if (kind === 'detach') {
    if (!row || row.sessionId !== s.id || row.status === 'detached') throw notFound();
    await remove(db, s, row, 'detached', 'Owner removed the association', p.userId, reason);
    return;
  }
  const moved = row?.sessionId && row.sessionId !== s.id;
  if (moved && kind !== 'relink') throw conflict('Verify both jobs and use the correction action.');
  if (kind === 'retry' && (!row || row.sessionId !== s.id || row.status === 'detached')) throw notFound();
  if (row?.status === 'detached' && kind !== 'relink') throw conflict('Use a correction to restore a detached recap.');
  const [other] = await db.select().from(recaps).where(attached(s.id));
  if (other && other.meetingId !== id) throw conflict('Detach the current recording before changing the source.');
  let old: Session | undefined;
  if (row?.sessionId && moved) {
    [old] = await db.select().from(sessions).where(eq(sessions.id, row.sessionId)).for('update', { skipLocked: true });
    if (!old) throw conflict('The original session is unavailable. Reload before correcting the link.');
    await checkViewer(db, p, old, true);
  }
  const t = await fetchSource(db, id).catch(() => null);
  if (!t) throw conflict('Fireflies could not confirm this meeting. Check access before retrying.');
  const candidates = await matchingSessions(db, t);
  if (candidates.some(candidate => candidate.id !== s.id)) throw conflict('The source points to a different session.');
  const problem = sourceConflict(t, s, manual || !!row?.confirmedById) ?? await scopeConflict(db, t, s);
  if (problem) throw conflict(problem);
  const content = privateContent(t);
  if (!content) throw conflict('Fireflies is still processing the summary.');
  if (old && row) await remove(db, old, row, 'detached', 'Owner corrected the job', p.userId, reason);
  if (other) {
    let unchanged = false;
    try { unchanged = JSON.stringify(unseal(other.sealedRecap, null)) === JSON.stringify(content); } catch { /* re-seal */ }
    if (unchanged) return;
    await clearReviews(db, s.id);
  }
  await storeRecap(db, s, t, 'ready', kind === 'relink' ? 'Owner corrected the job' :
    kind === 'attach' ? 'Owner confirmed the association' : 'Owner retried verification', p.userId,
    { ...(reason && { reasonDigest: sha256(reason) }), ...(old && { previousSessionId: old.id }) });
}

export async function pruneRecaps(db: Db) {
  return db.transaction(async tx => {
    const expiredSessions = await tx.select().from(sessions).where(and(eq(sessions.recap, 'ready'),
      sql`(${sessions.retentionDays} is null or ${sessions.recordingAt} is null or
        ${sessions.recordingAt} + ${sessions.retentionDays} * interval '24 hours' <= now())`))
      .for('update', { skipLocked: true });
    for (const s of expiredSessions) {
      const [row] = await tx.select().from(recaps).where(attached(s.id));
      if (row) await remove(tx, s, row, 'detached', 'Retention expired');
    }
    return expiredSessions.length;
  });
}
