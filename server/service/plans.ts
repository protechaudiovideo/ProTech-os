// Service plans (plan 5.7, 5.8; SVC-040..SVC-046): Essentials+ $69, Priority $169, Proactive $249, Signature $489 a
// month; annual billing 10% off (the default). An enrollment records the tier, period, price, start and renewal.
// Thirty days before a renewal a reminder is prepared for Ben (approve the renewal, or mark it not renewing); on the
// renewal date an approved plan rolls to its next period and a declined one ends. Stripe billing is prepared only:
// nothing is charged from ProTech OS.
import { isNull, ne, and, asc, eq, lte, sql } from 'drizzle-orm';
import { servicePlans, type ServicePlan } from '@shared/schema';
import { planPriceCents, renewalDate, RENEWAL_NOTICE_DAYS, type BillingPeriod, type PlanTier } from '@shared/service';
import type { Db } from '../db';
import { conflict, notFound } from '../lib/http';
import { addDays, localDate } from '../lifecycle/store';
import { requestPlanRenewalApproval } from './approvals';

type Row = Record<string, unknown>;

export async function activePlan(db: Db, customerId: string | null, siteId?:string|null, jobId?:string): Promise<ServicePlan | null> {
  if (!customerId) return null;
  const [p] = await db.select().from(servicePlans).where(and(eq(servicePlans.customerId, customerId), eq(servicePlans.status, 'active'),
    jobId ? eq(servicePlans.jobId,jobId) : siteId ? eq(servicePlans.siteId,siteId) : isNull(servicePlans.siteId)));
  if(!siteId && !jobId && p && (await db.execute(sql`select 1 from core.service_sites where customer_id=${customerId} and archived_at is null limit 1`)).rowCount) return null;
  return p ?? null;
}

export async function enrollPlan(db: Db, input: { customerId: string; siteId?: string | null; jobId?: string | null; tier: PlanTier; billingPeriod: BillingPeriod; startDate: string; note?: string; userId: string | null }) {
  const [c] = (await db.execute(sql`select id from core.customers where id = ${input.customerId}`)).rows as Row[];
  if (!c) throw notFound('No such customer.');
  if (input.siteId && !(await db.execute(sql`select 1 from core.service_sites where id=${input.siteId} and customer_id=${input.customerId} and archived_at is null`)).rowCount) throw conflict('Choose a site belonging to this client.');
  if (!input.siteId && (await db.execute(sql`select 1 from core.service_sites where customer_id=${input.customerId} and archived_at is null`)).rowCount) throw conflict('Choose a property first.');
  if (await activePlan(db,input.customerId,input.siteId) || (await db.execute(sql`select 1 from core.service_contracts where site_id=${input.siteId??null} and family='support' and acceptance='accepted' and cancellation not in ('withdrawn','cancelled')`)).rowCount) throw conflict('This site already has support.', 'plan_exists');
  const [row] = await db.insert(servicePlans).values({
    customerId: input.customerId, siteId: input.siteId ?? null, jobId: input.jobId ?? null, tier: input.tier, billingPeriod: input.billingPeriod,
    priceCents: planPriceCents(input.tier, input.billingPeriod), startDate: input.startDate, renewalDate: renewalDate(input.startDate, input.billingPeriod),
    note: input.note ?? null, enrolledById: input.userId,
  }).returning();
  return row!;
}

export async function cancelPlan(db: Db, id: string) {
  const [row] = await db.update(servicePlans).set({ status: 'cancelled', cancelledAt: new Date(), updatedAt: new Date() })
    .where(and(eq(servicePlans.id, id), eq(servicePlans.status, 'active'))).returning();
  if (!row) throw notFound('No active plan with that id.');
  return row;
}

export async function listPlans(db: Db, opts: { status?: 'active' | 'cancelled' | 'all' } = {}) {
  const status = opts.status ?? 'active';
  return ((await db.execute(sql`select sp.*, c.display_name as customer_name, s.name as site_name from core.service_plans sp
    join core.customers c on c.id = sp.customer_id left join core.service_sites s on s.id = sp.site_id
    ${status === 'all' ? sql`` : sql`where sp.status = ${status}`} order by sp.renewal_date asc, c.display_name`)).rows as Row[]);
}

/** Plans renewing within `days` (Today card). */
export async function plansRenewing(db: Db, days = RENEWAL_NOTICE_DAYS, today = localDate()) {
  return db.select().from(servicePlans).where(and(eq(servicePlans.status, 'active'), ne(servicePlans.billingSetup,'stripe'), lte(servicePlans.renewalDate, addDays(today, days)))).orderBy(asc(servicePlans.renewalDate));
}

/** Daily: prepare renewal reminders 30 days out; roll approved plans; end declined ones. */
export async function runPlanRenewals(db: Db, today = localDate()): Promise<{ reminded: number; renewed: number; ended: number }> {
  let reminded = 0, renewed = 0, ended = 0;
  for (const p of await plansRenewing(db, RENEWAL_NOTICE_DAYS, today)) {
    if (p.renewalDate <= today) {
      if (p.renewalApproval === 'approved') {
        await db.update(servicePlans).set({ renewalDate: renewalDate(p.renewalDate, p.billingPeriod as BillingPeriod), renewalApproval: 'none', renewalReminderFor: null, updatedAt: new Date() }).where(eq(servicePlans.id, p.id));
        renewed++;
        continue;
      }
      if (p.renewalApproval === 'declined') {
        await db.update(servicePlans).set({ status: 'cancelled', cancelledAt: new Date(), updatedAt: new Date() }).where(eq(servicePlans.id, p.id));
        ended++;
        continue;
      }
    }
    if (p.renewalReminderFor === p.renewalDate || p.renewalApproval !== 'none') continue;
    const [row] = await db.update(servicePlans).set({ renewalReminderFor: p.renewalDate, renewalApproval: 'pending', updatedAt: new Date() }).where(eq(servicePlans.id, p.id)).returning();
    await requestPlanRenewalApproval(db, row!);
    reminded++;
  }
  return { reminded, renewed, ended };
}
