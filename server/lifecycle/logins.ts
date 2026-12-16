// The job's Logins section (plan 5.3, LIF-080..083): client Wi-Fi and account logins, encrypted at rest with
// DATA_ENCRYPTION_KEY (server/lib/seal.ts). The list shows labels only; the username, password and notes come
// back one login at a time on "Reveal", which is audited. Field people (technicians) may view and reveal (they
// need Wi-Fi and logins on site); project managers and admins add and change them. Bots never get secrets.
import { and, asc, eq, isNull } from 'drizzle-orm';
import { jobLogins, type JobLogin } from '@shared/schema';
import type { Db } from '../db';
import { notFound } from '../lib/http';
import { seal, unseal } from '../lib/seal';

export interface LoginSecret { username: string; password: string; notes: string }
export const LOGIN_KINDS = ['wifi', 'app', 'device', 'other'] as const;

export const loginLabel = (l: JobLogin) => ({ id: l.id, label: l.label, kind: l.kind, url: l.url, updatedAt: l.updatedAt.toISOString() });

export function listLogins(db: Db, jobId: string) {
  return db.select().from(jobLogins).where(and(eq(jobLogins.jobId, jobId), isNull(jobLogins.archivedAt))).orderBy(asc(jobLogins.kind), asc(jobLogins.label));
}

export async function getLogin(db: Db, jobId: string, id: string) {
  const [row] = await db.select().from(jobLogins).where(and(eq(jobLogins.id, id), eq(jobLogins.jobId, jobId), isNull(jobLogins.archivedAt)));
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
  const secret = { ...revealLogin(row), ...Object.fromEntries(Object.entries({ username: input.username, password: input.password, notes: input.notes }).filter(([, v]) => v !== undefined)) };
  const [after] = await db.update(jobLogins).set({
    label: input.label ?? row.label, kind: input.kind ?? row.kind, url: input.url !== undefined ? input.url : row.url, sealed: seal(secret), updatedById: userId, updatedAt: new Date(),
  }).where(eq(jobLogins.id, id)).returning();
  return after!;
}

export async function archiveLogin(db: Db, jobId: string, id: string, userId: string) {
  await getLogin(db, jobId, id);
  await db.update(jobLogins).set({ archivedAt: new Date(), updatedById: userId, updatedAt: new Date() }).where(eq(jobLogins.id, id));
}

export function revealLogin(row: JobLogin): LoginSecret {
  return unseal<LoginSecret>(row.sealed, { username: '', password: '', notes: '' });
}
