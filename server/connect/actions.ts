import type { Request } from 'express';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { SessionAction } from '@shared/connect';
import { connectMembers as members, connectSessions as sessions, type ConnectSession } from '@shared/schema';
import type { Db } from '../db';
import { conflict, forbidden, notFound } from '../lib/http';
import { activeRoster, connectAudit, connectEnabled, isLive, requireSession, retentionDays, findSite, sameSite } from './access';
import { env } from '../env';
import { connectProviders, ConnectProviderError } from './providers';
import { readRecap, repairRecap } from './recaps';
import { clearReviews, submitReview } from './review';
import { joinDetails, method, reconcileRoom, scope, updateSession } from './rooms';
import { host, recorderAvailable } from './sessions';

const expectedVersion = z.int().positive();
export const actionInput = z.discriminatedUnion('kind',[
  z.strictObject({expectedVersion,kind:z.enum(['join','joined','reconcile','check','stopped','end','cancel','confirm_end','decline','withdraw','unexpected_guest'])}),
  z.strictObject({expectedVersion,kind:z.literal('agree'),scope,method}),
  z.strictObject({expectedVersion,kind:z.enum(['invite','recording']),rosterChecked:z.literal(true)}),
  z.strictObject({expectedVersion,kind:z.literal('revoke'),userId:z.uuid()}),
  z.strictObject({expectedVersion,kind:z.enum(['attach','retry','detach','relink']),meetingId:z.string().trim().regex(/^[\w-]{1,200}$/).optional(),
    reason:z.string().trim().min(8).max(240).optional(),confirmJobId:z.uuid().optional(),confirmOwnerId:z.uuid().optional(),confirmPropertyId:z.uuid().optional()}),
  z.strictObject({expectedVersion,kind:z.literal('review'),candidateId:z.string().regex(/^[a-f0-9]{64}$/),confirmed:z.literal(true)}),
]);

const stopped = (s: ConnectSession) => {
  const interrupted = s.capture === 'stop_required' || !!s.stoppedAt;
  const recap = s.recordingAt && s.method === 'fireflies' && !interrupted && s.recap === 'none' ? 'processing' : s.recap;
  return {capture:s.capture === 'off' || s.capture === 'declined' ? s.capture : 'stopped',stoppedAt:s.stoppedAt ?? new Date(),recap} as const;
};
function capturePolicyCurrent(s: ConnectSession) {
  return !!s.retentionDays && s.retentionDays === retentionDays() &&
    (s.scope !== 'audio' || (s.method === 'fireflies' && env().CONNECT_AUDIO_VERIFIED === 'true'));
}
const capturePossible = (s: ConnectSession) => ['inviting','requested','unknown','present','recording','stop_required'].includes(s.capture);
type Effect = 'reconcile'|'pause'|'invite'|'check'|'cancel'|'end';
type Operation = {session:ConnectSession; effect?:Effect; url?:string; sourceLost?:boolean};

export function requireVersion(s:ConnectSession, version:number) {
  if (s.version !== version) throw conflict('Session changed. Check the latest status before continuing.','stale');
}

async function closeSession(db:Db, s:ConnectSession, cancelled:boolean, evidence:'provider'|'host'|'local') {
  await db.execute(sql`delete from core.connect_presence where session_id=${s.id}`);
  // Saved review copies have their own snapshot. The live overlay ends with the call.
  await db.execute(sql`delete from core.connect_strokes where session_id=${s.id}`);
  return updateSession(db,s,s.ownerId,cancelled?'room.cancelled':'room.ended',{
    ...stopped(s),sealedJoin:null,call:cancelled?'cancelled':'ended',endedAt:new Date(),
  },{evidence});
}

async function apply(db:Db, req:Request, input:SessionAction):Promise<Operation> {
  const {session:s,member,principal:p} = await requireSession(db,req,'history',true);
  const {kind} = input;
  const mine = and(eq(members.sessionId,s.id),eq(members.userId,p.userId));
  const owner = host(p) && member.role === 'owner' && s.ownerId === p.userId;
  if (!owner && !['agree','decline','withdraw','unexpected_guest','join','joined'].includes(kind)) throw forbidden();
  requireVersion(s,input.expectedVersion);
  const closed = s.call === 'cancelled' || s.call === 'ended';
  const change = (patch:Partial<typeof sessions.$inferInsert>, evidence?:Record<string,unknown>) =>
    updateSession(db,s,p.userId,kind,patch,evidence);
  switch (kind) {
    case 'review': {
      if (!connectEnabled()) throw conflict('Connect is paused.');
      const recap = await readRecap(db,p,s);
      if (!recap) return {session:s,sourceLost:true};
      await submitReview(db,p,s,recap,input.candidateId);
      return {session:await change({},{candidate:input.candidateId})};
    }
    case 'attach': case 'retry': case 'relink': case 'detach':
      await repairRecap(db,p,s,input);
      return {session:s};
    case 'reconcile':
      if (!['creating','uncertain'].includes(s.call)) throw conflict('This room has already been checked.');
      return {session:s,effect:'reconcile'};
    case 'confirm_end':
      if (closed || s.call === 'creating' || s.call === 'failed') throw conflict('Check the current Zoom room first.');
      return {session:await closeSession(db,s,s.call === 'cancelling','host')};
    case 'end': case 'cancel': {
      if (kind === 'cancel' && (s.call === 'failed' || (s.existing && s.call === 'ready'))) {
        // An attached invitation is not ours to delete.
        return {session:await closeSession(db,s,true,'local')};
      }
      if (!s.roomId || (kind === 'cancel' ? s.call !== 'ready' : !['ready','launched','joined'].includes(s.call)))
        throw conflict('Check the meeting in Zoom and confirm its status here.');
      return {session:await change({call:kind === 'cancel'?'cancelling':'ending'}),effect:kind};
    }
    case 'revoke': case 'decline': case 'withdraw': case 'unexpected_guest': {
      if (kind === 'revoke') {
        if (input.userId === p.userId) throw forbidden();
        const revoked = await db.update(members).set({revokedAt:new Date()}).where(and(
          eq(members.sessionId,s.id),eq(members.userId,input.userId),isNull(members.revokedAt))).returning();
        if (!revoked.length) throw notFound();
        await db.execute(sql`delete from core.connect_presence where session_id=${s.id} and user_id=${input.userId}`);
      } else {
        if (closed || s.scope === 'off') throw conflict('No active recording request.');
        await db.update(members).set({consent:'off',consentAt:new Date()}).where(mine);
      }
      await clearReviews(db,s.id);
      const active = !closed && capturePossible(s);
      const capture = active ? 'stop_required' : s.scope === 'off' || closed ? s.capture : 'declined';
      const updated = await change({capture},kind === 'revoke'?{participant:input.userId}:{});
      return {session:updated,effect:active && s.method === 'fireflies'?'pause':undefined};
    }
    case 'stopped':
      if (closed || (s.scope === 'off' && s.capture !== 'stop_required') || s.stoppedAt) throw conflict('No active capture.');
      return {session:await change(stopped(s),{evidence:'host'})};
  }
  if (!isLive(s)) throw conflict('Live access is closed. Check the meeting in Zoom.');
  switch (kind) {
    case 'join': {
      const url = joinDetails(s);
      await db.update(members).set({launchedAt:new Date()}).where(mine);
      return {session:await change({call:s.call === 'ready'?'launched':s.call}),url};
    }
    case 'joined':
      if (!member.launchedAt) throw conflict('Launch Zoom before confirming you joined.');
      await db.update(members).set({joinedAt:new Date()}).where(mine);
      return {session:await change({call:'joined'},{evidence:'participant'})};
    case 'agree':
      if (s.capture !== 'pending' || s.scope === 'off' || s.scope !== input.scope || s.method !== input.method || !capturePolicyCurrent(s))
        throw conflict('The recording request is no longer available.');
      await db.update(members).set({consent:s.scope,consentAt:new Date()}).where(mine);
      return {session:await change({},{scope:s.scope,method:s.method,retentionDays:s.retentionDays})};
    case 'check':
      if (s.method !== 'fireflies' || !['inviting','unknown','requested','pending'].includes(s.capture)) throw conflict('Check the recorder in Zoom.');
      return {session:s,effect:'check'};
    case 'invite': case 'recording': {
      if (!capturePolicyCurrent(s)) throw conflict('Recording settings changed. Continue unrecorded or request fresh consent in a new session.');
      if (s.scope === 'off' || !await activeRoster(db,s,true))
        throw conflict('Every named participant must join and agree to the same recording first.');
      const bot = s.method === 'fireflies';
      if (bot && !await recorderAvailable(db)) throw conflict('Fireflies is unavailable. Continue unrecorded.');
      if (kind === 'invite') {
        if (s.existing || !bot || s.capture !== 'pending' || s.botAt) throw conflict('Check Zoom before admitting any recorder.');
        return {session:await change({capture:'inviting'},{rosterChecked:true}),effect:'invite'};
      }
      if (!(bot && !s.existing ? ['requested','unknown','present'] : ['pending','present']).includes(s.capture))
        throw conflict('Verify the designated recorder and recording indicator in Zoom.');
      const now = new Date();
      return {session:await change({capture:'recording',recordingAt:now,botAt:bot?s.botAt??now:null},
        {evidence:'host',rosterChecked:true,method:s.method,scope:s.scope})};
    }
  }
}

async function requestStop(db:Db, s:ConnectSession) {
  try {
    const response = await connectProviders(db).pause?.(s.ownerEmail,joinDetails(s));
    await connectAudit(db,s.id,null,'recorder.pause',{result:response??'unsupported'});
  } catch {
    await connectAudit(db,s.id,null,'recorder.pause',{result:'unconfirmed'});
  }
}

// Persist a reservation before any outbound side effect. Finalize under a new row
// lock. A withdrawal or arrival while the request is in flight always takes priority.
async function runProvider(db:Db, s:ConnectSession, effect:Effect) {
  if (effect === 'reconcile') { await reconcileRoom(db,s); return; }
  if (effect === 'pause') return requestStop(db,s);
  let result: 'closed'|'requested'|'present'|'absent'|'unknown'|'rejected' = 'unknown';
  try {
    const provider = connectProviders(db);
    if (effect === 'end' || effect === 'cancel') {
      await provider[effect](s.ownerEmail,s.roomId!);
      result = 'closed';
    } else if (effect === 'invite') {
      const [fresh] = await db.select().from(sessions).where(eq(sessions.id,s.id));
      if (!fresh || fresh.capture !== 'inviting' || !isLive(fresh) || !capturePolicyCurrent(fresh) || !await activeRoster(db,fresh,true))
        throw new ConnectProviderError('Recording authorization changed.');
      result = await provider.invite(s.ownerEmail,joinDetails(s), async () => {
        const [latest] = await db.select().from(sessions).where(eq(sessions.id,s.id));
        if (!latest || latest.capture !== 'inviting' || !isLive(latest) || !capturePolicyCurrent(latest) ||
          !sameSite(latest,await findSite(db,latest.jobId)) || !await activeRoster(db,latest,true) || !await recorderAvailable(db))
          throw new ConnectProviderError('Recording authorization changed.');
      });
    } else {
      result = await provider.check(s.ownerEmail,joinDetails(s));
    }
  } catch (error) {
    if (error instanceof ConnectProviderError && !error.uncertain) result = 'rejected';
  }
  const mustPause = await db.transaction(async tx => {
    const [fresh] = await tx.select().from(sessions).where(eq(sessions.id,s.id)).for('update');
    if (!fresh) return false;
    if (effect === 'end' || effect === 'cancel') {
      if (result === 'closed' && fresh.call === s.call) await closeSession(tx,fresh,effect === 'cancel','provider');
      else await connectAudit(tx,s.id,s.ownerId,'room.check_required',{effect,result});
      return false;
    }
    if (!isLive(fresh) || !['inviting','requested','unknown','pending'].includes(fresh.capture)) {
      return effect === 'invite' && !['present','recording'].includes(fresh.capture);
    }
    if (result === 'present') {
      const allowed = capturePolicyCurrent(fresh) && await activeRoster(tx,fresh,true);
      await updateSession(tx,fresh,s.ownerId,'recorder.checked',{capture:allowed?'present':'stop_required',botAt:new Date()});
      return !allowed;
    }
    if (effect === 'invite') {
      await updateSession(tx,fresh,s.ownerId,'recorder.invited',{
        capture:result === 'requested'?'requested':result === 'rejected'?'declined':'unknown',
      },{result});
    } else if (fresh.capture === 'inviting' && fresh.updatedAt.getTime() < Date.now()-60_000) {
      await updateSession(tx,fresh,s.ownerId,'recorder.unconfirmed',{capture:'unknown'},{result});
    } else {
      await connectAudit(tx,s.id,s.ownerId,'recorder.checked',{result});
    }
    return false;
  });
  if (mustPause) await requestStop(db,s);
}

export async function performAction(db:Db,req:Request,input:SessionAction) {
  const op = await db.transaction(tx => apply(tx,req,input));
  if (op.sourceLost) throw conflict('Check the current Fireflies source before sending an action for review.');
  if (op.effect) await runProvider(db,op.session,op.effect);
  const latest = await requireSession(db,req,'history');
  if (op.url && !isLive(latest.session)) throw conflict('The invitation expired.');
  return {...latest,url:op.url};
}
