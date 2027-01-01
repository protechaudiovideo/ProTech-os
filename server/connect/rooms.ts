import { and, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { CreateSession } from '@shared/connect';
import { connectMembers as members, connectSessions as sessions, type ConnectSession } from '@shared/schema';
import type { Principal } from '../access/permissions';
import type { Db } from '../db';
import { env } from '../env';
import { sha256 } from '../lib/crypto';
import { badRequest, conflict, forbidden } from '../lib/http';
import { seal, unseal } from '../lib/seal';
import { connectAudit, connectEnabled, findSite, retentionDays, sameSite } from './access';
import { ConnectProviderError, connectProviders, parseZoomLink, type Room } from './providers';
import { hasRevision, host, readyForRooms, recorderAvailable, staffFor } from './sessions';
import { viewSources } from './views';

export const scope = z.enum(['off','audio','screen','camera']);
export const method = z.enum(['fireflies','zoom_computer','zoom_cloud']);
export const createInput = z.strictObject({
  requestId:z.uuid(), propertyId:z.uuid(), purpose:z.enum(['Proposal review','Floor plan check','Kickoff']),
  participantIds:z.array(z.uuid()).min(1).max(8), scope, method,
  sources:z.array(z.strictObject({kind:z.enum(['layout','proposal']),id:z.string().min(1).max(200),version:z.number().int().nonnegative()})).max(100),
  joinUrl:z.string().max(1024).optional(), occurrenceId:z.string().trim().regex(/^[a-zA-Z0-9_.@-]{1,256}$/).optional(),
});

export function joinDetails(s: ConnectSession) {
  const room = unseal<{id:string;url:string}|null>(s.sealedJoin,null);
  const link = room && room.id === s.id && parseZoomLink(room.url);
  if (!link || link.roomId !== s.roomId) throw conflict('Check this room with the host in Zoom.');
  return link.joinUrl;
}

export async function updateSession(db:Db, s:ConnectSession, actor:string|null, action:string,
  patch:Partial<typeof sessions.$inferInsert>, evidence:Record<string,unknown> = {}) {
  const [next] = await db.update(sessions).set({...patch,version:s.version+1,updatedAt:new Date()})
    .where(and(eq(sessions.id,s.id),eq(sessions.version,s.version))).returning();
  if (!next) throw conflict('Session changed. Open the latest status and try again.');
  await connectAudit(db,s.id,actor,action,{version:next.version,call:next.call,capture:next.capture,recap:next.recap,...evidence});
  return next;
}

function validateRoom(room:Room) {
  if (parseZoomLink(room.joinUrl)?.roomId !== room.roomId) throw new ConnectProviderError('Verify the original Zoom participant link.',true);
}

async function resolveRoom(db:Db, s:ConnectSession, checkOnly:boolean) {
  let room:Room|null = null;
  let uncertain = true;
  try {
    const provider = connectProviders(db);
    room = checkOnly ? await provider.reconcile(s.ownerEmail,s.id) : await provider.create(s.ownerEmail,s.id);
    if (room) validateRoom(room);
  } catch (e) {
    room = null;
    uncertain = checkOnly || !(e instanceof ConnectProviderError) || e.uncertain;
  }
  return db.transaction(async tx => {
    const [current] = await tx.select().from(sessions).where(eq(sessions.id,s.id)).for('update');
    if (!current || !['creating','uncertain'].includes(current.call)) throw conflict('Check this room again.');
    if (!room) return updateSession(tx,current,s.ownerId,checkOnly?'room.checked':'room.unavailable',{call:uncertain?'uncertain':'failed'});
    await lockRoom(tx,room.roomId);
    if (await alreadyLinked(tx,room)) return updateSession(tx,current,s.ownerId,'room.conflict',{call:'uncertain'});
    return updateSession(tx,current,s.ownerId,checkOnly?'room.recovered':'room.created',{
      roomId:room.roomId,sealedJoin:seal({id:s.id,url:room.joinUrl}),call:'ready',
    });
  });
}

export async function reconcileRoom(db:Db, s:ConnectSession) {
  if (s.existing || !['creating','uncertain'].includes(s.call) || !connectEnabled()) throw conflict('This room cannot be recovered here.');
  return resolveRoom(db,s,true);
}

async function lockRoom(db:Db, id:string) {
  await db.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'connect:room:'+id},0))`);
}

async function alreadyLinked(db:Db, room:Room) {
  const [row] = await db.select({id:sessions.id}).from(sessions).where(sql`${sessions.roomId}=${room.roomId}
    or ${sessions.occurrenceId}=${room.occurrenceId}`).limit(1);
  return !!row;
}

export async function createRoom(db:Db,p:Principal,jobId:string,input:CreateSession) {
  if (!connectEnabled() || !host(p)) throw forbidden();
  const {requestId,propertyId,purpose,participantIds,scope,method,sources,joinUrl,occurrenceId} = input;
  const ownerEmail = p.email.toLowerCase();
  const requestHash = sha256(JSON.stringify([jobId,input]));
  const replay = async (conn:Db) => {
    const [row] = await conn.select().from(sessions).where(and(eq(sessions.ownerId,p.userId),eq(sessions.requestId,requestId)));
    if (row && (row.requestHash !== requestHash || row.ownerEmail !== ownerEmail)) throw conflict('This request ID belongs to a different session.');
    return row;
  };
  const site = await findSite(db,jobId);
  if (!site || site.propertyId !== propertyId) throw conflict('Match the installation property before starting.');
  const previous = await replay(db);
  if (previous) {
    if (!sameSite(previous,site)) throw conflict('Check the updated installation property.');
    return previous;
  }
  if (!readyForRooms()) throw conflict('Connect Zoom and protected room storage before starting a working session.');
  if (scope !== 'off' && (!retentionDays() || (method === 'fireflies' && !await recorderAvailable(db)))) {
    throw conflict('Recording is unavailable. Choose No recording.');
  }
  if (scope === 'audio' && (method !== 'fireflies' || env().CONNECT_AUDIO_VERIFIED !== 'true')) {
    throw conflict('Voice-only capture has not been verified. Keep recording off for private visuals.');
  }
  if ((occurrenceId && !joinUrl) || (joinUrl !== undefined && !parseZoomLink(joinUrl))) throw badRequest('Use the original Zoom participant link.');
  if (new Set(participantIds).size !== participantIds.length || participantIds.includes(p.userId)) throw badRequest('Choose each participant once.');
  const staff = await staffFor(db,p);
  const participants = [p,...staff.filter(person => participantIds.includes(person.userId))];
  if (participants.length !== participantIds.length+1) throw forbidden('Check participant access.');
  const available = await viewSources(db,jobId,p);
  if (sources.some(source => !hasRevision(available,source)) || new Set(sources.map(r=>r.kind+':'+r.id)).size !== sources.length)
    throw conflict('A source changed. Refresh and select the current revision.');
  // Existing rooms require independent verification before we attach them. No writes to Zoom or Calendar.
  const room = joinUrl ? await connectProviders(db).verify(ownerEmail,joinUrl,occurrenceId,participants.map(v=>v.email.toLowerCase())) : null;
  if (room) {
    validateRoom(room);
    if (room.roomId !== parseZoomLink(joinUrl!)?.roomId || (occurrenceId && occurrenceId !== room.occurrenceId))
      throw conflict('Check the Zoom invitation and calendar occurrence.');
  }
  const result = await db.transaction(async tx => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'connect:create:'+p.userId},0))`);
    const duplicate = await replay(tx);
    if (duplicate) return {session:duplicate,create:false};
    const now = await findSite(tx,jobId);
    if (!now || now.customerId !== site.customerId || now.propertyId !== site.propertyId || now.propertyKey !== site.propertyKey)
      throw conflict('The installation property changed.');
    if (room) {
      await lockRoom(tx,room.roomId);
      if (await alreadyLinked(tx,room)) throw conflict('Use a new, unique Zoom room and occurrence.');
    } else {
      const [pending] = await tx.select({id:sessions.id}).from(sessions)
        .where(and(eq(sessions.ownerId,p.userId),inArray(sessions.call,['creating','uncertain']))).limit(1);
      if (pending) throw conflict('Check the previous Zoom room before creating another.');
    }
    const id = crypto.randomUUID();
    const [session] = await tx.insert(sessions).values({
      id,jobId,propertyId,customerId:site.customerId,propertyKey:site.propertyKey,ownerId:p.userId,ownerEmail,
      requestId,requestHash,purpose,sources,scope,method,retentionDays:retentionDays(),
      capture:scope === 'off' ? 'off' : 'pending',
      existing:!!room,call:room?'ready':'creating',roomId:room?.roomId,occurrenceId:room?.occurrenceId,
      sealedJoin:room?seal({id,url:room.joinUrl}):null,
    }).returning();
    await tx.insert(members).values(participants.map(person => ({
      sessionId:id,userId:person.userId,email:person.email.toLowerCase(),role:person.userId === p.userId?'owner' as const:'participant' as const,
    })));
    await connectAudit(tx,id,p.userId,room?'room.attached':'room.requested',{count:participants.length,scope,method,version:1});
    return {session,create:!room};
  });
  // Commit the operation ID before the provider write. A crash between send and receipt is lookup-only.
  return result.create ? resolveRoom(db,result.session,false) : result.session;
}
