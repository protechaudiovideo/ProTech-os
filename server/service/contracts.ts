import { sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Request } from 'express';
import type { Db } from '../db';
import { currentPrincipal, hasScope } from '../access/middleware';
import type { Principal } from '../access/permissions';
import { audit } from '../core/audit';
import { badRequest, conflict, forbidden, notFound } from '../lib/http';
import { addDays, localDate } from '../lifecycle/store';
import { runsService } from '@shared/service';
import { seesFinances } from '@shared/money';
import { approvedRateId } from './billing-rules';
import { checkNotes } from './operations';
import { createTicket } from './tickets';

export const finance = (p: Principal) => runsService(p) && seesFinances(p) && hasScope(p, 'balances', 'view');
export function manager(req: Request) {
  const p = currentPrincipal(req);
  if (!p.isAdmin || p.via !== 'session') throw forbidden('Sign in as an administrator to manage agreements.');
  return p;
}
const short = z.string().trim().min(1).max(300);
const date = z.iso.date();
const cents = z.number().int().nonnegative().max(1000000000);
const cadence = z.enum(['annual', 'quarterly', 'monthly']);
const taxRateId = z.string().trim().max(255).regex(/^txr_[a-zA-Z0-9]+$/);
const terms = z
  .object({
    signer: short.optional(),
    document: short,
    renewal: z.enum(['fixed', 'automatic', 'review']),
    cancellation: short,
    noticeDays: z.number().int().min(0).max(365).optional(),
    benefits: z.array(short).max(40),
    reviewsPerYear: z.number().int().min(0).max(12).default(0),
    tax: short.default('Unresolved'),
    taxRateId: taxRateId.optional(),
    responseMinutes: z.number().int().positive().max(10080).optional(),
    hours: short.optional(),
    urgentDays: z.number().int().nonnegative().max(90).optional(),
    channels: short.optional(),
    visits: z.number().int().nonnegative().optional(),
    tripFee: short.optional(),
    labor: short.optional(),
    monitoring: short.optional(),
    updates: short.optional(),
    priority: short.optional(),
    supportOwner: short.optional(),
    authorizationOwner: short.optional(),
    staffed: z
      .array(
        z
          .object({
            day: z.number().int().min(0).max(6),
            open: z.number().int().min(0).max(23),
            close: z.number().int().min(1).max(24),
          })
          .strict()
          .refine((w) => w.close > w.open),
      )
      .max(14)
      .optional(),
  })
  .strict();
export const contractInput = z
  .object({
    siteId: z.uuid(),
    jobId: z.uuid().optional(),
    proposalRef: short.optional(),
    sourceRef: short,
    family: z.enum(['support', 'monitoring']),
    tier: short,
    cadence,
    amountCents: cents,
    starts: date.optional(),
    ends: date.optional(),
    paidThrough: date.optional(),
    freeUntil: date.optional(),
    creditCents: cents.default(0),
    nextBill: date.optional(),
    billingOwner: z.enum(['manual', 'external', 'stripe', 'complimentary']),
    provider: short.optional(),
    systemRef: short.optional(),
    fire: z.boolean().default(false),
    terms,
    reason: short,
    crmNumber: short.optional(),
    disposition: short.optional(),
    transition: z.boolean().default(false),
    accepted: z.boolean().default(false),
    covered: z.boolean().default(false),
  })
  .strict();
type Input = z.infer<typeof contractInput>;
export async function recordContract(db: Db, req: Request, x: Input, preview: boolean) {
  const p = manager(req);
  if (!preview && !x.transition && process.env.SERVICE_ENROLLMENT_ENABLED !== 'true')
    throw forbidden('New enrollment is off.');
  checkNotes(x.reason, ...Object.values(x.terms));
  if (
    x.transition &&
    (x.billingOwner !== 'external' ||
      x.accepted ||
      x.covered ||
      !x.crmNumber ||
      !x.sourceRef.match(/^(dtools|onevision|quickbooks):/) ||
      x.disposition === 'ended' ||
      (x.family === 'monitoring' && !x.systemRef))
  )
    throw badRequest('Transition records cannot start Stripe collection.');
  if ((x.family === 'support' && x.fire) || (x.tier === 'intrusion_fire' && !x.fire) || (x.fire && !x.systemRef))
    throw badRequest('Confirm fire scope and the covered alarm system.');
  if (
    (x.ends && x.starts && x.ends < x.starts) ||
    (x.accepted && !x.terms.signer) ||
    (x.covered && (!x.accepted || !x.starts || !x.ends))
  )
    throw badRequest('Check signer, agreement and coverage dates.');
  if (x.billingOwner === 'complimentary' && (!x.freeUntil || x.amountCents))
    throw badRequest('Enter a free period with a zero amount.');
  return db.transaction(async (tx) => {
    const [s] = (
      await tx.execute(sql`select s.*,c.display_name,c.number from core.service_sites s join core.customers c on c.id=s.customer_id
   where s.id=${x.siteId} and s.archived_at is null and c.removed_at is null and c.merged_into_id is null for update of s`)
    ).rows;
    if (!s || (x.transition && (s.number !== x.crmNumber || !s.address)))
      throw badRequest('Choose an active property.');
    if (
      x.jobId &&
      !(
        await tx.execute(
          sql`select id from core.projects where id=${x.jobId} and customer_id=${s.customer_id} and (property_id is null or property_id=${s.property_id})`,
        )
      ).rowCount
    )
      throw badRequest('Project and property do not match.');
    const [existing] = (
      await tx.execute(sql`select id,site_id,family from core.service_contracts where source_ref=${x.sourceRef}`)
    ).rows;
    if (existing && (existing.site_id !== x.siteId || existing.family !== x.family))
      throw conflict('Source already linked to another site or service.');
    const overlaps = (
      await tx.execute(sql`select number from core.service_contracts where site_id=${x.siteId} and family=${x.family} and acceptance='accepted'
   and cancellation not in ('withdrawn','cancelled') and source_ref<>${x.sourceRef} and daterange(starts,coalesce(cancel_on,case when terms->>'renewal'='fixed' then ends+1 end)) &&
   daterange(${x.starts ?? null}::date,${x.terms.renewal === 'fixed' && x.ends ? addDays(x.ends, 1) : null}::date)`)
    ).rows;
    const legacy =
      x.family === 'support' &&
      !!(
        await tx.execute(
          sql`select id from core.service_plans where status='active' and customer_id=${s.customer_id} and (site_id is null or site_id=${x.siteId})`,
        )
      ).rowCount;
    const warnings = [
      ...(overlaps.length || legacy ? ['Existing support or monitoring agreement overlaps this period'] : []),
      ...(!s.address && !s.property_id ? ['Property address unverified'] : []),
    ];
    if (preview || existing)
      return {
        id: existing?.id,
        customer: s.display_name,
        site: s.name,
        existing: !!existing,
        warnings,
        chargeToday: 0,
        coverage: x.covered ? 'active' : 'pending',
        nextBill: x.nextBill ?? null,
      };
    if (x.accepted && warnings.length) throw conflict(warnings.join('. '));
    const [c] = (
      await tx.execute(sql`insert into core.service_contracts
    (customer_id,site_id,job_id,proposal_ref,source_ref,family,tier,cadence,amount_cents,terms,acceptance,coverage,billing_owner,
     starts,ends,paid_through,free_until,next_bill,credit_cents,provider,system_ref,fire,migration,disposition)
    values(${s.customer_id},${x.siteId},${x.jobId ?? null},${x.proposalRef ?? null},${x.sourceRef},${x.family},${x.tier},${x.cadence},${x.amountCents},
     ${JSON.stringify(x.terms)}::jsonb,${x.accepted ? 'accepted' : 'pending'},${x.covered ? 'active' : 'pending'},${x.billingOwner},${x.starts ?? null},${x.ends ?? null},
     ${x.paidThrough ?? null},${x.freeUntil ?? null},${x.nextBill ?? null},${x.creditCents},${x.provider ?? null},${x.systemRef ?? null},${x.fire},
     ${x.transition ? 'review' : 'native'},${x.disposition ?? null}) returning id`)
    ).rows;
    await tx.execute(
      sql`insert into core.service_actions(contract_id,action,effective,actor,reason) values (${c.id},'record',${localDate()},${p.userId},${x.reason})`,
    );
    await audit(tx, req, {
      module: 'service',
      action: 'contract.recorded',
      entity: 'contract',
      entityId: String(c.id),
      after: { source: x.sourceRef, transition: x.transition },
    });
    return { id: c.id, existing: false, warnings, chargeToday: 0 };
  });
}

export const changeInput = z
  .object({
    action: z.enum([
      'extend',
      'complimentary',
      'cancel',
      'withdraw',
      'resume',
      'change',
      'commission',
      'clear',
      'manual',
      'hold',
      'handoff',
      'review',
      'credit',
      'revoke',
      'replace',
    ]),
    reason: short,
    effective: date.optional(),
    expected: z.string(),
    price: cents.optional(),
    tier: short.optional(),
    cadence: cadence.optional(),
    terms: terms.optional(),
    provider: short.optional(),
    system: short.optional(),
    fire: z.boolean().optional(),
    invoiceId: z.uuid().optional(),
    tax: z.enum(['verified', 'exempt']).optional(),
    taxRateId: taxRateId.optional(),
    priorEnd: date.optional(),
    priorStopped: z.literal(true).optional(),
    verifiedCredits: z.literal(true).optional(),
    reviewId: z.uuid().optional(),
    handoff: z
      .object({
        contact: short,
        documentation: short,
        network: short,
        responsibilities: short,
        punchList: short,
        estimate: date.optional(),
      })
      .strict()
      .optional(),
    prorationCents: z.number().int().min(-100000000).max(100000000).optional(),
    approved: z.literal(true).optional(),
  })
  .strict();

export async function modify(db: Db, req: Request, id: string, x: z.infer<typeof changeInput>, preview: boolean) {
  const p = currentPrincipal(req);
  checkNotes(x.reason, ...Object.values(x.handoff ?? {}));
  if (!preview) manager(req);
  if (!finance(p)) throw forbidden();
  return db.transaction(async (tx) => {
    const [c] = (
      await tx.execute<
        import('./billing-rules').Contract & { terms: z.infer<typeof terms>; stamp: string; amendment: unknown }
      >(
        sql`select *,ends::text,free_until::text,paid_through::text,cancel_on::text,next_bill::text,updated_at::text as stamp from core.service_contracts where id=${id} for update`,
      )
    ).rows;
    if (!c) throw notFound('Agreement not found.');
    if (x.expected !== c.stamp) throw conflict('Agreement changed. Refresh and preview again.');
    const today = localDate(),
      a = x.action;
    if (x.taxRateId && (a !== 'clear' || x.tax !== 'verified'))
      throw badRequest('A Stripe rate ID is only for inclusive tax clearance.');
    let on = x.effective ?? today,
      impact = 'Coverage unchanged',
      next = c.next_bill,
      credit = Number(c.credit_cents);
    let update = sql`updated_at=clock_timestamp()`;
    const through = [c.ends, c.free_until, c.paid_through]
      .filter((d): d is string => !!d)
      .sort()
      .at(-1);
    if (['cancelled', 'withdrawn'].includes(c.cancellation) && !['handoff', 'review'].includes(a))
      throw conflict('Use a new agreement after termination.');
    if (a === 'replace') {
      if (!preview && process.env.SERVICE_ENROLLMENT_ENABLED !== 'true') throw forbidden('Enrollment is off.');
      if (
        c.billing_owner !== 'external' ||
        !x.priorEnd ||
        !x.priorStopped ||
        !x.verifiedCredits ||
        !x.terms ||
        x.price == null ||
        !x.cadence ||
        !x.tier ||
        !x.effective ||
        on < today ||
        on <= x.priorEnd ||
        (through && on <= through)
      )
        throw conflict(
          'Confirm the prior cutoff, transferable credit, new agreement and a non-overlapping future date.',
        );
      if (
        c.family === 'monitoring' &&
        (!c.provider_active || !c.provider || !c.system_ref || c.fire !== x.tier.toLowerCase().includes('fire'))
      )
        throw conflict('Confirm monitoring provider and scope first.');
      if (x.terms.renewal !== 'automatic' || x.terms.noticeDays == null)
        throw conflict('Verify automatic renewal and notice terms for a replacement.');
      next = on;
      impact = 'Create a pending replacement on ' + on + '. Preserve prior terms and require fresh authorization.';
      update = sql`cancel_on=${on},cancellation='scheduled',migration='scheduled',collection='hold'`;
    } else if (a === 'cancel') {
      if (
        c.cancellation !== 'none' ||
        c.acceptance !== 'accepted' ||
        !through ||
        c.terms.noticeDays == null ||
        !c.terms.cancellation
      )
        throw conflict('Verify the signed policy and term first.');
      const minimum = addDays(today, c.terms.noticeDays);
      on = x.effective ?? [minimum, addDays(through, 1)].sort().at(-1)!;
      if (on < minimum || on <= through) throw conflict('Preserve notice and paid coverage.');
      update = sql`cancellation='scheduled',cancel_on=${on}`;
      next = next && next < on ? next : null;
      impact = 'End coverage before ' + on + '. Verify provider cutoff separately.';
    } else if (a === 'withdraw') {
      if (c.cancellation !== 'none' || c.day_one || c.coverage === 'active' || c.paid_through || c.stripe_subscription)
        throw conflict('Only unstarted agreements can be withdrawn.');
      on = today;
      update = sql`cancellation='withdrawn',coverage='ended',collection='hold',next_bill=null,"authorization"='revoked'`;
      next = null;
      impact = 'Withdraw unstarted agreement';
    } else if (a === 'resume') {
      if (
        (c.cancellation === 'scheduled' && (!c.cancel_on || c.cancel_on <= today)) ||
        c.authorization !== 'valid' ||
        !c.cleared ||
        c.amendment ||
        c.tax_status === 'review'
      )
        throw conflict('Review consent, clearance and effective dates first.');
      on = today;
      update = sql`cancellation='none',cancel_on=null,collection='pending'`;
    } else if (a === 'extend' || a === 'complimentary') {
      if (!through || on <= through || c.cancellation !== 'none')
        throw conflict('Choose a date after current coverage and verify cancellation.');
      next = c.next_bill && c.next_bill <= on ? addDays(on, 1) : c.next_bill;
      update = sql`ends=${on},free_until=${on},next_bill=${next},collection='hold'`;
      impact = 'Coverage through ' + on + '. Collection held for schedule review.';
    } else if (a === 'change') {
      if (!x.terms || x.price == null || !x.cadence || !x.tier || !through)
        throw badRequest('Supply amended terms, amount, cadence and tier.');
      on = x.effective ?? addDays(through, 1);
      if (on < today || (on <= through && (x.prorationCents == null || !x.approved)))
        throw conflict('An immediate change needs explicit proration and approval.');
      if (c.cancellation !== 'none' || c.amendment) throw conflict('Resolve pending changes first.');
      const amendment = { ...x, effective: on };
      update = sql`amendment=${JSON.stringify(amendment)}::jsonb,cancel_on=${on},cancellation='scheduled'`;
      next = null;
      impact =
        'Current billing ends before ' + on + '. New signature and authorization required. Proration held for review.';
    } else if (a === 'commission') {
      if (
        c.provider_active ||
        c.family !== 'monitoring' ||
        !x.provider ||
        !x.system ||
        x.fire !== c.fire ||
        !x.effective ||
        on > today
      )
        throw badRequest('Confirm provider, covered system, fire scope and actual activation.');
      update = sql`provider=${x.provider},system_ref=${x.system},provider_active=${on}`;
    } else if (a === 'clear') {
      // The billing worker also locks the agreement before it reserves an activation.
      if (x.taxRateId && (c.migration !== 'native' || c.acceptance !== 'accepted' || c.terms.taxRateId))
        throw conflict('Only an accepted native agreement without a signed rate can receive a tax mapping.');
      const rate = c.terms.taxRateId ?? x.taxRateId;
      const changesTax = c.tax_status !== x.tax || (x.tax === 'verified' && rate !== approvedRateId(c));
      if (changesTax && (c.stripe_subscription || (await tx.execute(sql`select 1 from core.service_billing_work
        where contract_id=${id} and activation_key is not null`)).rowCount))
        throw conflict('A reserved or active Stripe subscription cannot change tax mapping here.');
      if (
        c.cancellation !== 'none' ||
        !x.tax ||
        !x.priorStopped ||
        !x.verifiedCredits ||
        (x.tax === 'verified' && !rate) ||
        (c.migration !== 'native' && !x.priorEnd) ||
        (x.priorEnd && x.priorEnd >= today) ||
        c.billing_owner !== 'stripe' ||
        c.credit_cents > c.amount_cents ||
        (c.stripe_subscription && c.credit_cents > 0)
      )
        throw conflict('Confirm provider cutoff, applied credits and the service tax decision.');
      if (
        (
          await tx.execute(
            sql`select id from core.service_plans where status='active' and customer_id=${c.customer_id} and (site_id is null or site_id=${c.site_id}) and ${c.family}='support'`,
          )
        ).rowCount
      )
        throw conflict('Resolve legacy overlap.');
      on = today;
      impact = x.tax === 'verified'
        ? 'Inclusive tax rate ' + rate + ' will be checked in Stripe before collection. Signed price unchanged.'
        : 'Tax exemption confirmed. Signed price unchanged.';
      const proof = { ...x, version: c.version };
      update = sql`cleared=true,tax_status=${x.tax},clearance_evidence=${JSON.stringify(proof)}::jsonb,collection='pending'`;
    } else if (a === 'manual') {
      if (!x.invoiceId || !x.effective || on > today) throw badRequest('Specify the cleared payment date and invoice.');
      update = sql`manual_clearance=${JSON.stringify({ invoiceId: x.invoiceId, evidence: x.reason, actor: p.userId, clearedOn: on })}::jsonb`;
    } else if (a === 'credit') {
      if (x.price == null) throw badRequest('Enter the confirmed remaining credit.');
      on = today;
      credit = x.price;
      update = sql`credit_cents=${credit},cleared=false,collection='hold'`;
    } else if (a === 'handoff') {
      if (!x.handoff) throw badRequest('Provide handoff details.');
      on = today;
      update = sql`handoff=${JSON.stringify(x.handoff)}::jsonb`;
    } else if (a === 'review') {
      if (!x.reviewId) throw badRequest('Select a review.');
      on = today;
    } else {
      on = today;
      update =
        a === 'revoke'
          ? sql`"authorization"='revoked',collection='hold',cleared=false`
          : sql`collection='hold',cleared=false`;
    }
    if (['hold', 'revoke', 'credit', 'extend', 'complimentary'].includes(a)) next = null;
    const result = {
      effective: on,
      impact,
      next,
      amount: next ? Math.max(0, (a === 'replace' ? x.price! : c.amount_cents) - credit) : null,
      credit,
      providerCheck: !!c.stripe_subscription,
      chargeToday: 0,
    };
    if (preview) return result;
    if (a === 'replace') {
      const [replacement] = (
        await tx.execute(sql`insert into core.service_contracts
     (customer_id,site_id,source_ref,family,tier,cadence,amount_cents,terms,provider,system_ref,fire,provider_active,
       starts,next_bill,billing_owner,credit_cents,clearance_evidence)
     values(${c.customer_id},${c.site_id},${'replacement:' + id},${c.family},${x.tier!},${x.cadence!},${x.price!},${JSON.stringify(x.terms)}::jsonb,
       ${c.provider},${c.system_ref},${c.fire},${c.provider_active},${on},${on},'stripe',${credit},${JSON.stringify({ predecessor: id, cutoff: x.priorEnd, review: x.reason })}::jsonb)
     on conflict do nothing returning id`)
      ).rows;
      if (!replacement) throw conflict('Replacement already scheduled.');
      await tx.execute(sql`insert into core.service_actions(contract_id,action,effective,actor,reason,details) values
    (${replacement.id},'replacement',${on},${p.userId},${x.reason},${JSON.stringify({ predecessor: id, credit })}::jsonb)`);
    }
    if (
      a === 'review' &&
      !(
        await tx.execute(
          sql`update core.service_reviews set completed_at=now() where contract_id=${id} and id=${x.reviewId} and completed_at is null`,
        )
      ).rowCount
    )
      throw conflict('Review already closed or not found.');
    if (a === 'handoff')
      await createTicket(tx, {
        customerId: c.customer_id,
        siteId: c.site_id,
        jobId: c.job_id,
        title: 'Service onboarding and punch list',
        description: x.handoff!.punchList,
        channel: 'staff',
        priority: 'normal',
        sourceRef: 'handoff:' + id,
        by: { via: 'person', userId: p.userId, name: p.name },
      });
    if (a === 'revoke' || a === 'withdraw')
      await tx.execute(
        sql`update core.service_authorizations set revoked_at=now() where contract_id=${id} and revoked_at is null`,
      );
    await tx.execute(
      sql`update core.service_contracts set ${a === 'review' ? sql`updated_at=clock_timestamp()` : sql`${update},updated_at=clock_timestamp()`} where id=${id}`,
    );
    await tx.execute(
      sql`insert into core.service_actions(contract_id,action,effective,actor,reason,details) values(${id},${a},${on},${p.userId},${x.reason},${JSON.stringify({ ...x, ...result })}::jsonb)`,
    );
    await audit(tx, req, {
      module: 'service',
      action: 'contract.' + a,
      entity: 'contract',
      entityId: id,
      after: { ...result, reason: x.reason },
    });
    return result;
  });
}
