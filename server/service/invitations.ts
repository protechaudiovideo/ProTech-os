import { createHash } from 'node:crypto';
import { Router, type Request } from 'express';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { planPriceCents } from '@shared/service';
import {
  priorityBenefits,
  priorityConsent,
  priorityDocument,
  currentTermsVersion,
  type MembershipDraft,
  type MembershipPlan,
} from '@shared/service-membership';
import { membershipConfirmation } from '@shared/membership-confirmation';
import { membershipComparison } from '@shared/membership-comparison';
import { upgradeRequests } from './membership-upgrades';
import { invitationEmail } from '@shared/membership-email';
import { currentPrincipal, hasScope } from '../access/middleware';
import type { Principal } from '../access/permissions';
import { audit } from '../core/audit';
import type { Db } from '../db';
import { badRequest, conflict, forbidden, notFound, parseBody } from '../lib/http';
import { localDate } from '../lifecycle/store';
import { registerTool } from '../platform/mcp';
import { finance, manager, recordContract, contractInput, modify } from './contracts';
import { issueServiceAccess } from './enrollment';
import { checkNotes } from './operations';
import { enrollmentEnabled } from './service-choices';

const canReview = (p: Principal) => p.isAdmin && finance(p);
const draftInput = z
  .object({
    requestId: z.uuid(),
    siteId: z.uuid(),
    theme: z.enum(['standard', 'sports']).default('standard'),
    cadence: z.enum(['annual', 'monthly']).default('annual'),
    monthlyRequest: z.string().trim().min(5).max(300).optional(),
    replacesBilling: z.boolean(),
    billedThrough: z.iso.date().optional(),
    note: z.string().trim().min(5).max(650),
  })
  .strict();
const find = z.object({ id: z.uuid().optional(), siteId: z.uuid().optional() }).strict();
const options = z
  .object({
    starts: z.iso.date().optional(),
    tax: z.enum(['unresolved', 'exempt', 'inclusive']).default('unresolved'),
    taxRateId: z
      .string()
      .regex(/^txr_[a-zA-Z0-9]+$/)
      .max(255)
      .optional(),
    priorEnd: z.iso.date().optional(),
  })
  .strict();
const issueInput = options
  .extend({
    reviewKey: z.string().length(64),
    verifiedCredits: z.literal(true),
    priorStopped: z.literal(true),
    approved: z.literal(true),
    evidence: z.string().trim().min(8).max(300),
  })
  .strict();
type Settings = z.infer<typeof options>;

async function site(db: Db, id: string) {
  const [s] = (
    await db.execute<{ name: string; property: string; address: string; email: string }>(sql`
    select trim(c.display_name) as name,trim(s.name) as property,trim(s.address) as address,lower(trim(c.email)) as email
    from core.service_sites s join core.customers c on c.id=s.customer_id
    where s.id=${id} and s.archived_at is null and c.removed_at is null and c.merged_into_id is null
    for update of s,c`)
  ).rows;
  if (!s?.property || !s.name || !s.address || !z.email().safeParse(s.email).success)
    throw badRequest('Check the active site, address and primary client email first.');
  return s;
}
async function read(db: Db, p: Principal, f: z.infer<typeof find>) {
  if (!canReview(p)) throw forbidden();
  const rows = (
    await db.execute<MembershipDraft & Record<string, unknown>>(sql`
    select id,site_id "siteId",plan,recipient,note,billed_through::text "billedThrough",
      monthly_request "monthlyRequest",contract_id "contractId",created_at::text created,
      case when contract_id is null then ${priorityDocument} else
        (select c.terms->>'document' from core.service_contracts c where c.id=service_invitations.contract_id)
      end as "termsDocument",
      ${upgradeRequests} as "upgradeRequests"
    from core.service_invitations where discarded_at is null
    ${f.id ? sql`and id=${f.id}` : sql`and contract_id is null`}
    ${f.siteId ? sql`and site_id=${f.siteId}` : sql``}
    order by created_at desc`)
  ).rows;
  if (f.id && rows[0]) rows[0].comparison = membershipComparison(rows[0].plan);
  const draft = rows[0];
  if (f.id && draft && !draft.contractId) {
    const origin = 'https://os.protechaudiovideo.com';
    const { subject, text } = invitationEmail(draft.plan, origin);
    const preview = membershipConfirmation(draft.plan, origin, true);
    return [
      {
        ...draft,
        emailPreview: { subject, text },
        confirmationPreview: { subject: preview.subject, text: preview.text },
      },
    ];
  }
  return rows;
}
async function prepare(db: Db, req: Request, input: z.infer<typeof draftInput>) {
  const p = currentPrincipal(req);
  if (!canReview(p) || !hasScope(p, 'service', 'edit')) throw forbidden();
  const { requestId, siteId, cadence, theme, monthlyRequest, note, replacesBilling, billedThrough } = input;
  checkNotes(note, monthlyRequest);
  if ((cadence === 'monthly') !== !!monthlyRequest)
    throw badRequest(
      'Use annual billing unless the client specifically requested monthly. Record the request for a monthly offer.',
    );
  if (billedThrough && !replacesBilling) throw badRequest('Review prior billing before preparing this offer.');
  return db.transaction(async (tx) => {
    const { email, ...details } = await site(tx, siteId);
    const plan: MembershipPlan = {
      ...details,
      benefits: priorityBenefits,
      theme,
      cadence,
      replacesBilling,
      monthly: planPriceCents('priority', 'monthly'),
      amount: planPriceCents('priority', cadence),
      starts: null,
      tax: 'unresolved',
    };
    const added =
      await tx.execute(sql`insert into core.service_invitations(id,site_id,plan,recipient,note,billed_through,monthly_request,actor_id)
      values(${requestId},${siteId},${JSON.stringify(plan)}::jsonb,${email},${note},${billedThrough ?? null},${monthlyRequest ?? null},${p.userId})
      on conflict do nothing`);
    if (added.rowCount)
      await audit(tx, req, {
        module: 'service',
        action: 'membership.drafted',
        entity: 'invitation',
        entityId: requestId,
        after: { siteId, cadence, theme },
      });
    const [draft] = await read(tx, p, { id: requestId, siteId });
    if (
      !draft ||
      draft.contractId ||
      draft.note !== note ||
      draft.monthlyRequest !== (monthlyRequest ?? null) ||
      draft.billedThrough !== (billedThrough ?? null) ||
      draft.plan.theme !== theme ||
      draft.plan.cadence !== cadence ||
      draft.plan.replacesBilling !== replacesBilling
    )
      throw conflict(
        'A draft already exists or this request was used. Reopen the current draft before creating another.',
      );
    return draft;
  });
}

async function review(tx: Db, req: Request, id: string, choices: Settings) {
  const p = manager(req);
  await tx.execute(sql`select id from core.service_invitations where id=${id} for update`);
  const [draft] = await read(tx, p, { id });
  if (!draft || draft.contractId) throw notFound('Open the current invitation or agreement.');
  const { starts, tax, taxRateId, priorEnd } = options.parse(choices);
  const plan: MembershipPlan = { ...draft.plan, termsVersion: currentTermsVersion, starts: starts ?? null, tax };
  const { recipient, siteId } = draft;
  const live = await site(tx, siteId);
  const blocked: string[] = [];
  if (
    live.name !== plan.name ||
    live.address !== plan.address ||
    live.property !== plan.property ||
    live.email !== recipient
  )
    blocked.push('The site or recipient changed. Replace this draft.');
  if (!enrollmentEnabled()) blocked.push('Service enrollment is off.');
  if (!starts || starts < localDate()) blocked.push('Confirm a current or future first billing date.');
  if (tax === 'unresolved' || (tax === 'inclusive') !== !!taxRateId)
    blocked.push('Confirm tax treatment and the inclusive Stripe rate when needed.');
  if (
    plan.replacesBilling &&
    (!priorEnd ||
      priorEnd >= localDate() ||
      !starts ||
      starts <= priorEnd ||
      (draft.billedThrough && priorEnd < draft.billedThrough))
  )
    blocked.push('Verify the last day covered by prior billing and start after all previously billed time.');
  if (!plan.replacesBilling && priorEnd) blocked.push('Use a replacement offer for an existing plan.');
  if (
    (
      await tx.execute(sql`select 1 from core.service_sites s join core.service_sites d
      on d.id<>s.id and d.customer_id=s.customer_id and d.archived_at is null
      and (d.property_id=s.property_id or lower(trim(d.address))=lower(trim(s.address))) where s.id=${siteId}`)
    ).rowCount
  )
    blocked.push('Resolve duplicate properties before issuing an invitation.');
  if (
    (
      await tx.execute(sql`select 1 from core.service_sites s join core.service_sites previous
      on previous.customer_id=s.customer_id and (previous.id=s.id or previous.property_id=s.property_id or lower(trim(previous.address))=lower(trim(s.address)))
      join core.service_contracts c on c.site_id=previous.id where s.id=${siteId} and c.family='support'
      and c.cancellation not in ('cancelled','withdrawn') and c.acceptance in ('pending','accepted')
      and coalesce(c.cancel_on,case when c.terms->>'renewal'='fixed' then c.ends+1 end,'infinity'::date)>${starts ?? localDate()}::date`)
    ).rowCount
  )
    blocked.push('Resolve the open support agreement for this property first.');
  const input = contractInput.parse({
    siteId,
    sourceRef: 'membership:' + id,
    family: 'support',
    tier: 'priority',
    cadence: plan.cadence,
    amountCents: plan.amount,
    starts,
    nextBill: starts,
    billingOwner: 'stripe',
    reason: 'Reviewed Priority invitation',
    terms: {
      document: priorityDocument,
      renewal: 'automatic',
      noticeDays: 0,
      cancellation:
        'Contact support to cancel at any time without a fee or advance notice. Benefits continue through the current term. Unused time is nonrefundable. We give at least 30 days’ notice of price increases.',
      benefits: (plan.benefits ?? priorityBenefits).map((b) => b.title + ' — ' + b.body),
      reviewsPerYear: 1,
      tax,
      taxRateId,
      responseMinutes: 30,
      hours: '24/7 basic remote support',
      channels: 'Phone, text or email',
      urgentDays: 5,
      priority: 'Priority scheduling',
      labor: 'Preferred hourly rates. Advanced Support is billed separately.',
      tripFee: 'Standard trip fee waived. Travel time may be billed separately.',
      monitoring: 'Not included',
      updates: 'Automatic firmware updates not included',
      staffed: Array.from({ length: 7 }, (_, day) => ({ day, open: 0, close: 24 })),
    },
  });
  // Only this reviewed, server-generated template can opt into the membership signing page.
  const agreement = { ...input, terms: { ...input.terms, name: 'Priority Support', membership: plan } };
  const check = await recordContract(tx, req, agreement, true);
  blocked.push(...check.warnings);
  if (check.existing) blocked.push('This invitation already has an agreement.');
  const email = invitationEmail(plan, 'https://os.protechaudiovideo.com');
  const reviewKey = createHash('sha256')
    .update(JSON.stringify([id, agreement, recipient, priorEnd, email, priorityConsent(plan)]))
    .digest('hex');
  return { page: { plan, recipient, reviewKey, blocked }, agreement };
}

async function issue(db: Db, req: Request, id: string, x: z.infer<typeof issueInput>) {
  const p = manager(req);
  checkNotes(x.evidence);
  return db.transaction(async (tx) => {
    const { reviewKey, approved, verifiedCredits, priorStopped, evidence, ...settings } = x;
    const { page, agreement } = await review(tx, req, id, settings);
    if (!approved || page.reviewKey !== reviewKey || page.blocked.length)
      throw conflict(page.blocked.join(' ') || 'The reviewed invitation changed. Review it again.');
    const result = await recordContract(tx, req, agreement, false);
    if (!result.id || result.existing || result.warnings.length)
      throw conflict('Review the current agreement before issuing another invitation.');
    const contractId = String(result.id);
    const [row] = (
      await tx.execute<{ stamp: string }>(
        sql`select updated_at::text stamp from core.service_contracts where id=${contractId}`,
      )
    ).rows;
    await modify(
      tx,
      req,
      contractId,
      {
        action: 'clear',
        reason: evidence,
        expected: row!.stamp,
        tax: settings.tax === 'inclusive' ? 'verified' : 'exempt',
        priorEnd: settings.priorEnd,
        priorStopped,
        verifiedCredits,
      },
      false,
    );
    await tx.execute(sql`update core.service_invitations set contract_id=${contractId} where id=${id}`);
    const access = await issueServiceAccess(tx, contractId, p.userId, page.recipient);
    await audit(tx, req, {
      module: 'service',
      action: 'membership.issued',
      entity: 'invitation',
      entityId: id,
      after: { contractId, expiresAt: access.expiresAt },
    });
    return { ...access, contractId };
  });
}
registerTool({
  name: 'service_membership_draft',
  module: 'service',
  access: 'write',
  strictInput: true,
  permitted: canReview,
  input: draftInput.shape,
  description:
    'Prepare an unsent, private Priority invitation for a verified service site. Reuse requestId on retries. Annual by default. Record monthlyRequest only with explicit client evidence. Mark existing billing and the latest billed-through date if known. Both themes use a short invitation with Ben’s signature. Pricing and coverage details stay on the plan. The sports theme adds a bar photo and a game-night example on the plan. No agreement, link, payment or message.',
  handler: (input, { db, req }) => prepare(db, req, input),
});
registerTool({
  name: 'service_membership_list',
  module: 'service',
  access: 'read',
  strictInput: true,
  permitted: canReview,
  input: find.shape,
  description:
    'Review private Priority invitation drafts by site or read one by id including a linked contract ID if issued. Admin and financial access required. Read an unissued draft by id to see the current emailPreview and sample confirmationPreview with subject and text. Both use a first-name sign-off. The confirmation summarizes benefits and shows how to contact support. No live token, billing link, PDF or send. Pricing stays on the plan. termsDocument identifies the draft edition (currently 4.2) or the original edition of a linked contract. A lookup by id includes the current Priority, Proactive and Signature comparison and any upgradeRequests with delivery state. Only a customer can request a new proposal. Sent means accepted by the email provider.',
  handler: (input, { db, principal }) => read(db, principal, input),
});
export function invitationRoutes(db: Db) {
  const r = Router();
  r.use((_req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    next();
  });
  // @mcp service_membership_list
  r.get('/', async (req, res) => {
    res.json(await read(db, currentPrincipal(req), find.parse(req.query)));
  });
  // @mcp service_membership_draft
  r.post('/', async (req, res) => {
    res.json(await prepare(db, req, parseBody(draftInput, req)));
  });
  // @mcp skip Includes signer email and financial clearance for a signed-in administrator.
  r.post('/:id/review', async (req, res) => {
    const x = parseBody(options, req);
    res.json(await db.transaction(async (tx) => (await review(tx, req, z.uuid().parse(req.params.id), x)).page));
  });
  // @mcp skip Admin-only approval creates a bearer link. No delivery.
  r.post('/:id/issue', async (req, res) => {
    res.json(await issue(db, req, z.uuid().parse(req.params.id), parseBody(issueInput, req)));
  });
  // @mcp skip Only signed-in administrators may retire an unused draft.
  r.post('/:id/discard', async (req, res) => {
    const p = manager(req);
    if (!canReview(p)) throw forbidden();
    const id = z.uuid().parse(req.params.id);
    parseBody(z.object({ confirmed: z.literal(true) }).strict(), req);
    await db.transaction(async (tx) => {
      if (
        !(
          await tx.execute(
            sql`update core.service_invitations set discarded_at=now() where id=${id} and contract_id is null and discarded_at is null`,
          )
        ).rowCount
      )
        throw conflict('This invitation is no longer a draft.');
      await audit(tx, req, { module: 'service', action: 'membership.discarded', entity: 'invitation', entityId: id });
    });
    res.json({ ok: true });
  });
  return r;
}
