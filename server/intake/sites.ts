import type { Request } from 'express';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { runsJobs } from '@shared/lifecycle';
import type { IntakeSite } from '@shared/intake/site';
import { atLeast } from '@shared/modules';
import { intakes, intakeLinks, projects, properties } from '@shared/schema';
import { currentPrincipal, hasScope } from '../access/middleware';
import type { Principal } from '../access/permissions';
import { audit } from '../core/audit';
import type { Db } from '../db';
import { sha256 } from '../lib/crypto';
import { conflict, forbidden, notFound } from '../lib/http';

export interface JobIntakes {
  hasContract: boolean;
  propertyId: string | null;
  propertyKey: string | null;
  address: string | null;
  current: number;
  blocked: number;
}

export async function jobIntakesFor(db: Db, jobIds: string[]): Promise<Array<JobIntakes & { jobId: string }>> {
  if (!jobIds.length) return [];
  return (await db.execute(sql`
    select j.job_id as "jobId", j.property_id as "propertyId", j.property_key as "propertyKey", j.address, j.has_contract as "hasContract",
      count(s.id) filter (where s.state='current')::int as current,
      count(s.id) filter (where s.state<>'current')::int as blocked
    from intake.job_sites j left join intake.site_status s on s.job_id=j.job_id
    where j.job_id in (${sql.join(jobIds.map(id => sql`${id}`), sql`,`)})
    group by j.job_id,j.property_id,j.property_key,j.address,j.has_contract
  `)).rows as unknown as Array<JobIntakes & { jobId: string }>;
}

export async function jobIntakes(db: Db, jobId: string): Promise<JobIntakes> {
  const [row] = await jobIntakesFor(db, [jobId]);
  if (!row) throw notFound('Job not found.');
  return row;
}

/** A customer-only form has no job or site history. All others must be proven current. */
export const shareable = sql`not exists (select 1 from intake.site_status s
  where s.id=${intakes.id} and s.state<>'current')`;
export const siteState = sql<IntakeSite['state'] | null>`(select s.state from intake.site_status s where s.id=intakes.id)`;

export function canConfirmSite(p: Principal) {
  return runsJobs(p) && atLeast(p.access.intake ?? 'none', 'edit') && atLeast(p.access.crm ?? 'none', 'edit')
    && ['intake', 'crm', 'projects'].every(m => hasScope(p, m, 'edit')) && p.via !== 'device';
}

interface Status {
  state: IntakeSite['state'];
  job_id: string | null;
  property_id: string | null;
  current_id: string | null;
  current_address: string | null;
  prior_address: string | null;
  current_key: string | null;
  assigned_id: string | null;
  customer_id: string | null;
  has_contract: boolean;
  same_customer: boolean;
  restricted: boolean;
  has_link: boolean;
}

type Access = 'staff' | 'tool';

export async function intakeSite(db: Db, p: Principal, id: string, access: Access = 'tool'): Promise<IntakeSite | undefined> {
  const staff = access === 'staff' && p.via === 'session';
  const [s] = (await db.execute(sql`select s.*, (j.customer_id=s.customer_id or (s.customer_id is null and j.customer_id is not null)) as same_customer,
    prior.address as prior_address,
    exists (select 1 from intake.intake_links l where l.intake_id=i.id and l.revoked_at is null) as has_link,
    (i.sealed is not null or exists (select 1 from intake.intake_links l where l.intake_id=i.id)) as restricted
    from intake.site_status s join intake.intakes i on i.id=s.id
    left join core.projects j on j.id=s.job_id
    left join intake.property_keys prior on prior.id=i.property_id and prior.customer_id=i.customer_id and prior.property_key=i.property_key
    where s.id=${id}`)).rows as unknown as Status[];
  if (!s) return undefined;
  const site: IntakeSite = { state: s.state, canConfirm: false,
    readOnly: s.state === 'previous' || (s.state === 'unresolved' && !!s.property_id)
      || (!staff && s.state !== 'current' && s.restricted) };
  if (s.has_link && s.state !== 'current') site.linkHeld = true;
  if (!s.job_id || !s.same_customer || !atLeast(p.access.crm ?? 'none', 'view') || !hasScope(p, 'crm', 'view')) return site;
  Object.assign(site, { jobId: s.job_id, propertyId: s.property_id, currentId: s.current_id, hasContract: s.has_contract });
  if (staff) {
    site.address = s.current_address;
    if (s.prior_address && s.property_id !== s.current_id) site.priorAddress = s.prior_address;
  }
  if (site.readOnly || !canConfirmSite(p) || s.state === 'current') return site;

  // Only a signed-in manager may choose a missing site on a legacy CRM job.
  // An accepted job always goes through Kickoff, with its own checks and evidence.
  const choices = s.state === 'unresolved' && !s.has_contract && !s.assigned_id && staff
    ? (await db.execute(sql`select id,address,property_key from intake.property_keys
      where customer_id=${s.customer_id} order by id`)).rows as Array<{ id: string; address: string; property_key: string }>
    : [];
  if (choices.length) site.choices = choices.map(({ id, address }) => ({ id, address }));
  site.canConfirm = s.state === 'review' || choices.length > 0;
  if (site.canConfirm) site.version = sha256(JSON.stringify([id, s.job_id, s.customer_id, s.current_key, s.has_contract, choices.map(c => c.property_key)]));
  return site;
}

export const confirmation = z.strictObject({
  propertyId: z.string().uuid(), expectedVersion: z.number().int().positive(),
  expectedSiteVersion: z.string().regex(/^[a-f0-9]{64}$/), confirmed: z.literal(true),
});

export async function confirmIntakeSite(db: Db, req: Request, id: string, input: z.infer<typeof confirmation>, access: Access = 'tool') {
  const p = currentPrincipal(req);
  if (!canConfirmSite(p)) throw forbidden('Only a project manager with Intake and CRM access can confirm a site.');
  return db.transaction(async tx => {
    const [job] = await tx.select({ id: projects.id, customerId: projects.customerId }).from(projects)
      .where(eq(projects.id, sql`(select core_project_id from intake.intakes where id=${id})`)).for('update');
    if (!job?.customerId) throw notFound('Job not found.');
    await tx.select({ id: properties.id }).from(properties).where(eq(properties.customerId, job.customerId)).orderBy(properties.id).for('share');
    const [form] = await tx.select({ version: intakes.version }).from(intakes).where(eq(intakes.id, id)).for('update');
    const site = await intakeSite(tx, p, id, access);
    if (!site?.canConfirm || site.jobId !== job.id || site.version !== input.expectedSiteVersion || form?.version !== input.expectedVersion)
      throw conflict('The intake or job has changed. Reopen the intake to review the current site.');
    if (!site.currentId) {
      if (!site.choices?.some(c => c.id === input.propertyId)) throw conflict('Choose a property on this customer.');
      await tx.update(projects).set({ propertyId: input.propertyId, updatedAt: new Date() }).where(eq(projects.id, job.id));
    }
    const current = await jobIntakes(tx, job.id);
    if (current.propertyId !== input.propertyId || !current.propertyKey) throw conflict('The job has a different installation site.');
    const now = new Date();
    await tx.update(intakes).set({
      siteJobId: job.id, propertyId: current.propertyId, propertyKey: current.propertyKey,
      propertyConfirmedBy: p.userId, propertyConfirmedAt: now,
      version: form.version + 1, updatedAt: now, updatedById: p.userId,
    }).where(eq(intakes.id, id));
    if ((await intakeSite(tx, p, id, access))?.state !== 'current') throw conflict('These answers belong to another site. Start a new intake for this property.');
    // Never restore access with an old token after an identity review.
    await tx.update(intakeLinks).set({ revokedAt: now }).where(and(eq(intakeLinks.intakeId, id), isNull(intakeLinks.revokedAt)));
    const result = { id, jobId: job.id, propertyId: current.propertyId, version: form.version + 1 };
    await audit(tx, req, { module: 'intake', action: 'intake.site_confirmed', entity: 'intake', entityId: id,
      before: { state: site.state, version: form.version }, after: { ...result, assignedJobSite: !site.currentId } });
    return result;
  });
}
