// The job's Logins section (plan 5.3, LIF-080..083): client Wi-Fi and account logins, encrypted at rest with
// DATA_ENCRYPTION_KEY (server/lib/seal.ts). The list shows labels only; the username, password and notes come
// back one login at a time on "Reveal", which is audited. Field people (technicians) may view and reveal (they
// need Wi-Fi and logins on site); project managers and admins add and change them. Bots never get secrets.
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { jobLogins, type JobLogin } from '@shared/schema';
import type { Db } from '../db';
import { conflict, notFound } from '../lib/http';
import { seal, unseal } from '../lib/seal';

export interface LoginSecret { username: string; password: string; notes: string }
export const LOGIN_KINDS = ['wifi', 'app', 'device', 'other'] as const;

export const loginLabel = (l: JobLogin) => ({ id: l.id, label: l.label, kind: l.kind, url: l.url, expiresAt: l.expiresAt?.toISOString() ?? null, updatedAt: l.updatedAt.toISOString() });

// APIs that build printed guides and exports see permanent records only.
const accessible = sql`(${jobLogins.expiresAt} is null or (${jobLogins.expiresAt} > now() and exists(
  select 1 from core.job_access_requests a join core.projects p on p.id=a.job_id
  join core.customers c on c.id=p.customer_id and c.is_active and c.removed_at is null and c.merged_into_id is null
  where a.login_id=${jobLogins.id} and a.job_id=${jobLogins.jobId} and a.revoked_at is null
    and lower(coalesce(p.status,'')) not in ('cancelled','canceled','deleted','archived','lost')
    and (p.property_id is null or exists (select 1 from core.properties s where s.id=p.property_id and s.customer_id=p.customer_id)) and a.customer_id=p.customer_id and a.property_id is not distinct from p.property_id)))`;
export function listLogins(db: Db, jobId: string, includeTemporary = false) {
  return db.select().from(jobLogins).where(and(eq(jobLogins.jobId, jobId), isNull(jobLogins.archivedAt), includeTemporary ? accessible : isNull(jobLogins.expiresAt))).orderBy(asc(jobLogins.kind), asc(jobLogins.label));
}

export async function getLogin(db: Db, jobId: string, id: string) {
  const [row] = await db.select().from(jobLogins).where(and(eq(jobLogins.id, id), eq(jobLogins.jobId, jobId), isNull(jobLogins.archivedAt), accessible));
  if (!row) throw notFound('No such login.');
  return row;
}

export async function addLogin(db: Db, jobId: string, input: { label: string; kind: string; url?: string | null } & LoginSecret, userId: string) {
  const sealed = seal({ username: input.username, password: input.password, notes: input.notes });
  const [row] = await db.insert(jobLogins).values({ jobId, label: input.label, kind: input.kind, url: input.url ?? null, sealed, createdById: userId, updatedById: userId }).returning();
  return row!;
}

export async function updateLogin(db: Db, jobId: string, id: string, input: Partial<{ label: string; kind: string; url: string | null } & LoginSecret>, userId: string) {
  const row = await getLogin(db, jobId, id);
  if (row.expiresAt) throw conflict('Revoke temporary access and request a new form instead.');
  const secret = { ...revealLogin(row), ...Object.fromEntries(Object.entries({ username: input.username, password: input.password, notes: input.notes }).filter(([, v]) => v !== undefined)) };
  const [after] = await db.update(jobLogins).set({
    label: input.label ?? row.label, kind: input.kind ?? row.kind, url: input.url !== undefined ? input.url : row.url, sealed: seal(secret), updatedById: userId, updatedAt: new Date(),
  }).where(eq(jobLogins.id, id)).returning();
  return after!;
}

export async function archiveLogin(db: Db, jobId: string, id: string, userId: string) {
  const row = await getLogin(db, jobId, id);
  if (row.expiresAt) throw conflict('Revoke this temporary form under Temporary access.');
  await db.update(jobLogins).set({ archivedAt: new Date(), updatedById: userId, updatedAt: new Date() }).where(eq(jobLogins.id, id));
}

export function revealLogin(row: JobLogin): LoginSecret {
  return unseal<LoginSecret>(row.sealed, { username: '', password: '', notes: '' });
}
