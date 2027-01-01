import type { Request } from 'express';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { atLeast } from '@shared/modules';
import { connectAudits, connectMembers, connectSessions, type ConnectSession } from '@shared/schema';
import { currentPrincipal } from '../access/middleware';
import { loadPrincipal, type Principal } from '../access/permissions';
import type { Db } from '../db';
import { env, outboundEnabled } from '../env';
import { conflict, forbidden, notFound, uuidParam } from '../lib/http';

const list = (value?: string) => (value ?? '').toLowerCase().split(',').map(s => s.trim()).filter(Boolean);
export const allowedEmail = (email: string) => list(env().CONNECT_ALLOWED_EMAILS).includes(email.trim().toLowerCase());
export const hostEmail = (email: string) => list(env().CONNECT_HOST_EMAILS).includes(email.trim().toLowerCase());
export const connectEnabled = () => env().CONNECT_ENABLED === 'true';
export const privateRoutingEnabled = () => env().CONNECT_PRIVATE_ROUTING === 'true';
export function retentionDays() {
  const days = Number(env().CONNECT_RETENTION_DAYS);
  return Number.isInteger(days) && days > 0 && days <= 3650 ? days : null;
}

export function simulatedProviders() {
  const e = env();
  if (e.NODE_ENV !== 'test' || e.CONNECT_TEST_PROVIDERS !== '1' || outboundEnabled() || e.VERCEL_ENV) return false;
  const db = new URL(e.DATABASE_URL);
  return ['127.0.0.1','localhost','[::1]'].includes(db.hostname) && /_(test|e2e)$/.test(db.pathname);
}

export function eligible(p: Principal | null): p is Principal {
  return !!p && p.via === 'session' && allowedEmail(p.email) && atLeast(p.access.crm ?? 'none','view');
}

export function isLive(s: ConnectSession) {
  return connectEnabled() && s.expiresAt.getTime() > Date.now() && ['ready','launched','joined'].includes(s.call);
}

export function phone(req: Request) {
  return req.get('Sec-CH-UA-Mobile') === '?1' || /iPhone|iPod|Android.+Mobile|Windows Phone/i.test(req.get('user-agent') ?? '');
}

export function requireDesktop(req: Request) {
  if (phone(req)) throw forbidden('Open the job on a computer for meeting controls and shared plans.');
}

export function idParam(req: Request, name: 'sessionId'|'jobId') {
  const result = uuidParam.safeParse(req.params[name]);
  if (!result.success) throw notFound();
  return result.data;
}

export interface Site {
  id: string;
  customerId: string;
  name: string;
  propertyId: string;
  propertyKey: string;
  address: string;
}

// The same installation site used for job intake, including its normalized address fingerprint.
// Avoid a customer-level fallback, particularly for signed packages and multi-site clients.
export async function findSite(db: Db, id: string) {
  const { rows } = await db.execute(sql`select j.id, j.name, j.customer_id as "customerId",
    s.address, s.property_id as "propertyId", s.property_key as "propertyKey"
    from core.projects j join intake.job_sites s on s.job_id=j.id and s.customer_id=j.customer_id
    join core.customers c on c.id=j.customer_id and c.removed_at is null and c.merged_into_id is null
    where j.id=${id} and s.property_id is not null and s.property_key is not null`);
  return rows[0] as unknown as Site | undefined;
}

export function sameSite(s: ConnectSession, site?: Site) {
  return site && site.id === s.jobId && site.customerId === s.customerId &&
    site.propertyId === s.propertyId && site.propertyKey === s.propertyKey;
}

export async function requireSession(db: Db, req: Request, mode: 'live'|'history' = 'live', lock = false) {
  const p = currentPrincipal(req);
  if (!eligible(p)) throw notFound();
  const sessionId = idParam(req, 'sessionId');
  const jobId = idParam(req, 'jobId');
  const q = db.select().from(connectSessions).where(and(eq(connectSessions.id, sessionId), eq(connectSessions.jobId, jobId)));
  const [session] = await (lock ? q.for('update') : q);
  if (!session) throw notFound();
  const [member] = await db.select().from(connectMembers).where(and(eq(connectMembers.sessionId, sessionId),
    eq(connectMembers.userId, p.userId), eq(connectMembers.email, p.email.toLowerCase()), isNull(connectMembers.revokedAt)));
  if (!member || !sameSite(session, await findSite(db, jobId))) throw notFound();
  if (mode === 'live') {
    requireDesktop(req);
    if (!isLive(session)) throw conflict('This session is no longer live.');
  }
  return { session, principal: p, member };
}

export async function activeRoster(db: Db, s: ConnectSession, joined = false) {
  const people = await db.select().from(connectMembers).where(eq(connectMembers.sessionId,s.id));
  if (people.length < 2 || !people.some(m => m.userId === s.ownerId && m.email === s.ownerEmail)) return false;
  for (const member of people) {
    if (member.revokedAt || member.consent !== s.scope || (joined && !member.joinedAt)) return false;
    const p = await loadPrincipal(db,member.userId);
    if (!eligible(p) || p.email.toLowerCase() !== member.email) return false;
  }
  return true;
}

// Narrow evidence belongs only to the private record. Do not use the shared activity projection.
export async function connectAudit(db: Db, sessionId: string, userId: string|null, action: string,
  evidence: Record<string,unknown> = {}) {
  await db.insert(connectAudits).values({sessionId,userId,action,evidence});
}
