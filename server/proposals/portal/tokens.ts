// One client portal link per job (CLP-040): /portal/<token>. Only the hash is used to look a link up; the link is
// kept sealed (DATA_ENCRYPTION_KEY) so a person can copy it again at any time. A new link stops the old one.
import type { Request } from 'express';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { clientPortals, type ClientPortal } from '@shared/schema';
import type { Db } from '../../db';
import { env } from '../../env';
import { randomToken, sha256 } from '../../lib/crypto';
import { conflict, notFound } from '../../lib/http';
import { seal, sealingConfigured, unseal } from '../../lib/seal';

const TOKEN = /^[A-Za-z0-9_-]{43}$/;

function sealToken(token: string): string {
  return sealingConfigured() ? seal(token) : `plain:${token}`;
}

function openToken(sealed: string): string | null {
  if (sealed.startsWith('plain:')) return sealed.slice('plain:'.length);
  try {
    return unseal<string | null>(sealed, null);
  } catch {
    return null;
  }
}

export function appBase(req?: Request): string {
  const configured = env().APP_URL;
  if (configured) return configured.replace(/\/$/, '');
  if (req) return `${req.protocol}://${req.headers['x-forwarded-host'] ?? req.headers.host}`;
  return 'http://localhost:5000';
}

// Never reuse a bearer link across a CRM reassignment. A manager can
// replace it after verifying the new client and the job.
const currentProperty = sql`(job.property_id is null or exists (
  select 1 from core.properties site where site.id=job.property_id and site.customer_id=c.id))`;
const currentCustomer = sql`exists(select 1 from core.projects job
  join core.customers c on c.id=job.customer_id and c.is_active and c.removed_at is null and c.merged_into_id is null
  where job.id=${clientPortals.jobId} and c.id=${clientPortals.customerId} and ${currentProperty})`;

async function activePortal(db: Db, jobId: string): Promise<ClientPortal | null> {
  const [row] = await db.select().from(clientPortals).where(and(eq(clientPortals.jobId, jobId), isNull(clientPortals.revokedAt),currentCustomer));
  return row ?? null;
}

/** The job's portal (made when first needed) and its link token. */
export async function portalFor(db: Db, jobId: string, customerId: string | null, userId: string | null, opts: { replace?: boolean } = {}): Promise<{ portal: ClientPortal; token: string; created: boolean }> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`client-portal:${jobId}`}))`);
    const { rowCount } = await tx.execute(sql`select 1 from core.projects job join core.customers c on c.id=job.customer_id
      where job.id=${jobId} and c.id=${customerId} and c.is_active and c.removed_at is null and c.merged_into_id is null and ${currentProperty}
      for share of job,c`);
    if (!rowCount) throw conflict('Check the customer on this job before sharing a link.');
    const [existing] = await tx.select().from(clientPortals).where(and(eq(clientPortals.jobId, jobId), isNull(clientPortals.revokedAt)));
    if (existing && !opts.replace) {
      if (existing.customerId !== customerId) throw conflict('The customer changed. Verify the job and replace its portal link first.');
      const token = openToken(existing.tokenSealed);
      if (token) return { portal: existing, token, created: false };
    }
    if (existing) await tx.update(clientPortals).set({ revokedAt: new Date() }).where(eq(clientPortals.id, existing.id));
    const token = randomToken();
    const [portal] = await tx.insert(clientPortals).values({ jobId, customerId, tokenHash: sha256(token), tokenSealed: sealToken(token), createdById: userId }).returning();
    return { portal: portal!, token, created: true };
  });
}

export async function portalLinkForJob(db: Db, jobId: string, req?: Request): Promise<string | null> {
  const p = await activePortal(db, jobId);
  const token = p ? openToken(p.tokenSealed) : null;
  return token ? `${appBase(req)}/portal/${token}` : null;
}

export const portalUrl = (token: string, req?: Request, path = '') => `${appBase(req)}/portal/${token}${path}`;

/** The portal a client's link opens (404 when unknown or replaced). */
export async function portalForToken(db: Db, token: string): Promise<ClientPortal> {
  if (!TOKEN.test(token)) throw notFound('This link is not valid. Ask ProTech for a new one.');
  const [p] = await db.select().from(clientPortals).where(and(eq(clientPortals.tokenHash, sha256(token)), isNull(clientPortals.revokedAt),currentCustomer));
  if (!p) throw notFound('This link is not valid any more. Ask ProTech for a new one.');
  return p;
}
