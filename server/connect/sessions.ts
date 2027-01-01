import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { SessionCard, SessionIndex } from '@shared/connect';
import type { ViewSource, ViewRef } from '@shared/connect-views';
import { connectMembers as members, connectSessions as sessions, users, type ConnectSession } from '@shared/schema';
import { loadPrincipal, type Principal } from '../access/permissions';
import type { Db } from '../db';
import { env, outboundEnabled } from '../env';
import { integrationActive } from '../integrations/settings';
import { sealingConfigured } from '../lib/seal';
import { notFound } from '../lib/http';
import { connectEnabled, eligible, findSite, hostEmail, isLive, privateRoutingEnabled, retentionDays,
  sameSite, simulatedProviders } from './access';
import { viewSources } from './views';

export function host(p: Principal) {
  return eligible(p) && p.isAdmin && hostEmail(p.email);
}

export async function staffFor(db: Db, p: Principal) {
  const emails = env().CONNECT_ALLOWED_EMAILS?.split(',').map(v => v.trim().toLowerCase()).filter(Boolean) ?? [];
  if (!emails.length || !host(p)) return [];
  const candidates = await db.select({id:users.id}).from(users)
    .where(and(eq(users.isActive,true),inArray(sql`lower(${users.email})`,emails))).orderBy(users.name);
  const staff: Principal[] = [];
  for (const {id} of candidates) {
    if (id === p.userId) continue;
    const person = await loadPrincipal(db,id);
    if (eligible(person)) staff.push(person);
  }
  return staff;
}

export function readyForRooms() {
  const e = env();
  return sealingConfigured() && (simulatedProviders() || (
    e.NODE_ENV === 'production' && (!e.VERCEL_ENV || e.VERCEL_ENV === 'production') &&
    outboundEnabled() && e.ZOOM_ACCOUNT_ID && e.ZOOM_CLIENT_ID && e.ZOOM_CLIENT_SECRET)) ? true : false;
}

export async function recorderAvailable(db: Db) {
  return !!retentionDays() && privateRoutingEnabled() && (simulatedProviders() || await integrationActive(db,'fireflies'));
}

export function hasRevision(sources: ViewRef[], source: ViewRef) {
  return sources.some(s => s.id === source.id && s.kind === source.kind && s.version === source.version);
}

function notice(s: ConnectSession) {
  if (s.capture === 'stop_required') return s.method === 'fireflies' || s.botAt
    ? 'Stop every recorder and remove Fireflies in Zoom now. Confirm capture is off before continuing.'
    : 'Stop Zoom recording now. Confirm every recorder is off before continuing.';
  if (s.call === 'ending' || s.call === 'cancelling') return 'Zoom did not confirm. Stop sharing and end the meeting for everyone in Zoom. Check the result before confirming here.';
  if (s.call === 'creating' || s.call === 'uncertain') return 'Check Zoom for this room before starting another. Checking will never create a second room.';
  if (s.call === 'failed') return 'Room unavailable. Check your host account, the original invitation, the waiting room and recording settings.';
  if (['ended','cancelled'].includes(s.call)) return null;
  if (!connectEnabled() || s.expiresAt <= new Date()) return 'Live access is closed. Stop control, recording and sharing in Zoom and end the meeting for everyone.';
  if (s.capture === 'unknown' || s.capture === 'inviting') return 'The recorder request is unconfirmed. Check Zoom and keep additional bots out.';
  if (s.capture === 'declined') return 'Continue unrecorded. Keep all recorders out of this meeting.';
  return null;
}

export async function card(db: Db, p: Principal, session: ConnectSession, sources?: ViewSource[]): Promise<SessionCard> {
  const rows = await db.select({member:members,name:users.name,active:users.isActive,email:users.email}).from(members)
    .innerJoin(users,eq(users.id,members.userId)).where(eq(members.sessionId,session.id)).orderBy(members.role,users.name);
  if (!rows.some(r => r.member.userId === p.userId && !r.member.revokedAt && r.member.email === p.email.toLowerCase())) throw notFound();
  const documents = sources ?? (session.sources.length ? await viewSources(db,session.jobId,p) : []);
  const people = rows.map(({member:m,name,active,email}) => ({
    userId:m.userId,name,role:m.role,consent:m.consent,revoked:!!m.revokedAt || !active || email.toLowerCase() !== m.email,joined:!!m.joinedAt,launched:!!m.launchedAt,
  }));
  const {id,jobId,propertyId,ownerId,purpose,version,createdAt,expiresAt,call,scope,method,capture,recap,existing,retentionDays} = session;
  return {id,jobId,propertyId,ownerId,purpose,version,createdAt:createdAt.toISOString(),expiresAt:expiresAt.toISOString(),
    call,scope,method,capture,recap,existing,retentionDays,live:isLive(session),members:people,
    sources:documents.filter(d => hasRevision(session.sources,d)), notice:notice(session),
    allAgreed:scope !== 'off' && people.length >= 2 && people.every(m => !m.revoked && m.consent === scope)};
}

export async function sessionIndex(db: Db, p: Principal, jobId: string, mobile: boolean): Promise<SessionIndex> {
  const hidden: SessionIndex = {userId:p.userId,enabled:false,simulated:false,canCreate:false,job:null,staff:[],sources:[],
    unavailable:null,recording:false,audioOnly:false,retentionDays:null,sessions:[]};
  if (!eligible(p)) return hidden;
  const site = await findSite(db,jobId);
  const creator = host(p) && !mobile && connectEnabled();
  if (!site) return creator ? {...hidden,enabled:true,unavailable:'Match the installation property on this job first.'} : hidden;
  const mine = await db.select({session:sessions}).from(sessions).innerJoin(members,eq(members.sessionId,sessions.id))
    .where(and(eq(sessions.jobId,jobId),eq(members.userId,p.userId),eq(members.email,p.email.toLowerCase()),isNull(members.revokedAt)))
    .orderBy(desc(sessions.createdAt));
  const current = mine.map(r => r.session).filter(s => sameSite(s,site));
  if (!current.length && !creator) return {...hidden,enabled:connectEnabled() && !mobile};
  const sources = mobile ? [] : await viewSources(db,jobId,p);
  const staff = creator ? (await staffFor(db,p)).map(({userId,name}) => ({userId,name})) : [];
  const available = readyForRooms();
  const recording = !mobile && connectEnabled() && await recorderAvailable(db);
  return {
    userId:p.userId,enabled:connectEnabled(),simulated:simulatedProviders(),canCreate:creator && available && !!staff.length,
    job:{id:site.id,propertyId:site.propertyId,name:site.name,address:site.address},
    unavailable:!creator ? null : !available ? 'Zoom or protected room storage is not connected.' :
      !staff.length ? 'No other authorized staff are available.' : null,
    staff,recording,audioOnly:recording && env().CONNECT_AUDIO_VERIFIED === 'true',retentionDays:retentionDays(),
    sources:creator ? sources : [],sessions:await Promise.all(current.map(s => card(db,p,s,sources))),
  };
}
