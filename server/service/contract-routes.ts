import { membershipUpgradeSender } from '../platform/email';
import { confirmationState, confirmationStatus } from './membership-delivery';
import { invitationRoutes } from './invitations';
import { Router } from 'express';
import { z } from 'zod';
import { sql } from 'drizzle-orm';
import { runsService, worksTickets } from '@shared/service';
import { currentPrincipal } from '../access/middleware';
import type { Principal } from '../access/permissions';
import { audit } from '../core/audit';
import { badRequest, forbidden, notFound, parseBody } from '../lib/http';
import { registerTool } from '../platform/mcp';
import { getJobHealth } from '../platform/jobs';
import type { Db } from '../db';
import { localDate } from '../lifecycle/store';
import { contractInput, recordContract, changeInput, modify, manager, finance } from './contracts';
import { commitment, commitments, interact, checkNotes } from './operations';
import { serviceBillingStatus, billingExceptions, serviceBillingCsv } from './billing';
import { issueServiceAccess } from './enrollment';
import { stripeState } from '../money/stripe';

const search = z.object({
  q: z.string().max(200).optional(),
  siteId: z.uuid().optional(),
  customerId: z.uuid().optional(),
  jobId: z.uuid().optional(),
  id: z.uuid().optional(),
});
async function list(db: Db, p: Principal, f: z.infer<typeof search>) {
  const money = finance(p);
  const conditions = [sql`true`];
  if (f.q)
    conditions.push(
      sql`concat_ws(' ',u.display_name,s.name,s.address,j.name,c.number::text,c.source_ref,c.proposal_ref,c.tier,c.provider) ilike ${'%' + f.q + '%'}`,
    );
  if (f.id) conditions.push(sql`c.id=${f.id}`);
  if (f.siteId) conditions.push(sql`c.site_id=${f.siteId}`);
  if (f.customerId) conditions.push(sql`c.customer_id=${f.customerId}`);
  if (f.jobId) conditions.push(sql`c.job_id=${f.jobId}`);
  const rows = (
    await db.execute(sql`select c.id,c.number,c.site_id,c.customer_id,c.job_id,c.family,c.tier,c.coverage,c.acceptance,c.starts::text,c.ends::text,
 c.provider,c.system_ref,c.fire,c.provider_active::text,c.day_one::text,c.free_until::text,c.cancel_on::text,c.cancellation,
 s.name site,s.address,u.display_name customer,j.name project,
 jsonb_build_object('benefits',c.terms->'benefits','channels',c.terms->'channels','hours',c.terms->'hours','labor',c.terms->'labor',
 'visits',c.terms->'visits','reviewsPerYear',c.terms->'reviewsPerYear','responseMinutes',c.terms->'responseMinutes','urgentDays',c.terms->'urgentDays',
 'supportOwner',c.terms->'supportOwner','updates',c.terms->'updates','monitoring',c.terms->'monitoring','priority',c.terms->'priority') as instructions
 ${
   money
     ? sql`,c.updated_at::text stamp,c.version,c.cadence,c.terms,c.amount_cents,c.credit_cents,c.collection,c.authorization,c.paid_through::text,c.next_bill::text,c.proposal_ref,c.source_ref,
 c.migration,c.billing_owner,c.tax_status,c.disposition,c.method_summary,c.cleared,c.handoff,c.amendment,c.clearance_evidence,c.manual_clearance,
 w.state,w.reason,w.first_due::text,w.first_paid::text,
 (select jsonb_build_object('state',${confirmationState},'detail',d.detail,'attemptedAt',d.attempted_at,'finishedAt',d.finished_at)
  from core.service_membership_confirmations d where d.contract_id=c.id) as confirmation,
 (select coalesce(sum(paid_cents-refund_cents),0)::bigint from core.service_ledger l where l.contract_id=c.id and status not in ('disputed','review')) cash,
 (select coalesce(sum(greatest(0,due_cents-paid_cents)),0)::bigint from core.service_ledger l where l.contract_id=c.id and status in ('failed','open','action')) unpaid`
     : sql``
 }
 from core.service_contracts c join core.service_sites s on s.id=c.site_id join core.customers u on u.id=c.customer_id
 left join core.projects j on j.id=c.job_id left join core.service_billing_work w on w.contract_id=c.id
 where ${sql.join(conditions, sql` and `)} order by u.display_name,s.name,c.number`)
  ).rows;
  return rows;
}
async function workspace(db: Db, p: Principal, f: z.infer<typeof search>) {
  const money = finance(p),
    admin = p.isAdmin && p.via === 'session';
  const contracts = await list(db, p, f);
  const reviews = (
    await db.execute(
      sql`select r.id,r.due::text,r.contract_id,c.number,u.display_name customer from core.service_reviews r join core.service_contracts c on c.id=r.contract_id join core.customers u on u.id=c.customer_id where r.completed_at is null order by r.due`,
    )
  ).rows;
  const choices = money
    ? (
        await db.execute(
          sql`select sc.job_id,sc.result,sc.publication_id,u.display_name customer from core.service_choices sc join core.customers u on u.id=sc.customer_id where result in ('site review','matching review')`,
        )
      ).rows
    : [];
  const { items } = await commitments(db);
  return {
    contracts,
    reviews,
    choices,
    tickets: items,
    money,
    admin,
    today: localDate(),
    enrollment: process.env.SERVICE_ENROLLMENT_ENABLED === 'true',
  };
}
async function detail(db: Db, p: Principal, id: string) {
  const [contract] = await list(db, p, { id });
  if (!contract) throw notFound();
  const tickets = (
    await db.execute(
      sql`select id,number,title,status,scheduled_for from core.service_tickets where site_id=${contract.site_id} order by number desc`,
    )
  ).rows;
  const equipment = (
    await db.execute(
      sql`select name,brand,model,location,warranty_until from core.site_equipment where site_id=${contract.site_id} and source_current and removed_at is null`,
    )
  ).rows;
  const contacts = (
    await db.execute(sql`select display_name,email,phone,mobile from core.customers where id=${contract.customer_id}`)
  ).rows;
  const reviews = (
    await db.execute(
      sql`select id,due::text,completed_at from core.service_reviews where contract_id=${id} order by due`,
    )
  ).rows;
  const base = { contract, tickets, equipment, contacts, reviews, admin: p.isAdmin && p.via === 'session' };
  if (!finance(p)) return base;
  return {
    ...base,
    versions: (
      await db.execute(
        sql`select version,snapshot,recorded_at from core.service_versions where contract_id=${id} order by version desc`,
      )
    ).rows,
    actions: (
      await db.execute(
        sql`select action,effective,reason,actor,created_at from core.service_actions where contract_id=${id} order by id desc`,
      )
    ).rows,
    invoices: (
      await db.execute(sql`select * from core.service_ledger where contract_id=${id} order by period_start desc`)
    ).rows,
    proof: (
      await db.execute(
        sql`select version,payer,terms,created_at,verified_at,revoked_at from core.service_authorizations where contract_id=${id} order by created_at desc`,
      )
    ).rows,
    drafts: (
      await db.execute(
        sql`select kind,content,created_at from core.service_drafts where contract_id=${id} order by created_at desc`,
      )
    ).rows,
  };
}
async function readiness(db: Db) {
  return { items: (await db.execute(sql`select * from core.service_readiness order by item`)).rows };
}
async function controls(db: Db) {
  const confirmations = await confirmationStatus(db);
  const { mode, ready, fake, webhookConfigured, livePayments, stripePaymentsEnabled, outboundEnabled } = await stripeState(db);
  return {
    mode,
    ready,
    fake,
    webhookConfigured,
    livePayments,
    stripePaymentsEnabled,
    outboundEnabled,
    accountPinned: !!process.env.STRIPE_SERVICE_ACCOUNT_ID,
    enrollment: process.env.SERVICE_ENROLLMENT_ENABLED === 'true',
    collection: process.env.SERVICE_COLLECTION_ENABLED === 'true',
    messaging: process.env.SERVICE_MESSAGING_ENABLED === 'true',
    confirmations,
    upgradeNoticesConfigured: !!membershipUpgradeSender(),
    delivery: confirmations.configured ? 'Paid Priority signups only. Other client service messages are drafts.' : 'drafts only',
    exceptions: await billingExceptions(db),
  };
}

registerTool({
  name: 'service_contract_list',
  module: 'service',
  access: 'read',
  strictInput: true,
  input: search.shape,
  description:
    'Find service and alarm agreements by client, site, job or reference. Includes independent coverage dates, fire scope and service instructions. Collection, activation, signup confirmation status and transition details require service management and finance access.',
  handler: (f, { db, principal }) => list(db, principal, f),
});
registerTool({
  name: 'service_contract_get',
  module: 'service',
  access: 'read',
  strictInput: true,
  input: { id: z.uuid() },
  description:
    'Read one property agreement, reviews, equipment and tickets. Finance managers also see versions, billing history, first-payment confirmation status and consent evidence. Sent means accepted by the provider.',
  handler: ({ id }, { db, principal }) => detail(db, principal, id),
});
registerTool({
  name: 'service_billing_status',
  module: 'service',
  access: 'read',
  strictInput: true,
  input: {},
  permitted: finance,
  description:
    'Read payment mode, separate production Stripe and general outbound permissions, office-only upgrade notice readiness, paid Priority confirmation settings and counts, service gates and activation exceptions including unresolved cancellation requests and incomplete invoices. Does not run billing.',
  handler: (_, { db }) => controls(db),
});
registerTool({
  name: 'service_provider_status',
  module: 'service',
  access: 'read',
  strictInput: true,
  input: {},
  permitted: (p) => p.isAdmin && finance(p),
  description:
    'Read Stripe account, capabilities, subscription counts, service schedule and webhook readiness including missing events. Registration does not prove signed delivery. No provider writes.',
  handler: async (_, { db }) => {
    const schedule = (await getJobHealth(db)).find(job => job.name === 'service-reconcile');
    return { ...await serviceBillingStatus(db), schedule: schedule ?? null };
  },
});
registerTool({
  name: 'service_transition',
  module: 'service',
  access: 'read',
  strictInput: true,
  input: {},
  permitted: finance,
  description: 'Read reviewed provider transition evidence and external agreements. No imports or provider writes.',
  handler: async (_, { db, principal }) => ({
    ...(await readiness(db)),
    contracts: (await list(db, principal, {})).filter(
      (c) => c.migration !== 'native' || c.billing_owner === 'external',
    ),
  }),
});
registerTool({
  name: 'service_contract_preview',
  module: 'service',
  access: 'read',
  strictInput: true,
  input: { id: z.uuid(), ...changeInput.shape },
  permitted: finance,
  description:
    'Preview an agreement change without applying it. Use the stamp from service_contract_get as expected. For clear with verified inclusive tax on a signed native agreement without a signed rate, supply the finance-approved taxRateId (txr_...). Requires a signed-in administrator to apply.',
  handler: ({ id, ...x }, { db, req }) => modify(db, req, id, x, true),
});
registerTool({
  name: 'service_commitments',
  module: 'service',
  access: 'read',
  strictInput: true,
  input: { ticketId: z.uuid().optional() },
  description: 'List open work, waiting reasons, safety escalations and due responses, or read one ticket thread.',
  handler: ({ ticketId }, { db }) => commitments(db, ticketId),
});
registerTool({
  name: 'service_interaction',
  module: 'service',
  access: 'write',
  strictInput: true,
  permitted: worksTickets,
  input: commitment.omit({ costCents: true, visible: true, basis: true }).shape,
  description:
    'Log a private follow-up or reply on a verified ticket using a stable sourceRef. No credentials, publishing, billable changes or outbound messages.',
  handler: (args, { db, req }) => interact(db, req, { ...args, visible: false }),
});

const kinds = [
  'confirmation',
  'upcoming',
  'receipt',
  'authorization',
  'problem',
  'renewal',
  'cancellation',
  'handoff',
] as const;
async function draft(db: Db, id: string, kind: (typeof kinds)[number], actor: string) {
  const [c] = (
    await db.execute(
      sql`select c.*,c.next_bill::text,c.ends::text,c.cancel_on::text,s.name from core.service_contracts c join core.service_sites s on c.site_id=s.id where c.id=${id}`,
    )
  ).rows;
  if (!c) throw notFound();
  const [payment] = (
    await db.execute(
      sql`select paid_cents,paid_at,invoice_ref from core.service_ledger where contract_id=${id} and status='paid' order by paid_at desc limit 1`,
    )
  ).rows;
  if (
    (kind === 'receipt' && !payment) ||
    (kind === 'cancellation' && !c.cancel_on) ||
    (kind === 'confirmation' && c.acceptance !== 'accepted')
  )
    throw badRequest('Verify the agreement or payment first.');
  const amount = '$' + (Number(c.amount_cents) / 100).toFixed(2);
  const message = {
    confirmation: 'Your signed agreement is available in your secure portal.',
    upcoming: 'Your scheduled payment is ' + amount + ' on ' + (c.next_bill ?? '[confirm date]') + '.',
    receipt:
      'We received $' +
      (Number(payment?.paid_cents ?? 0) / 100).toFixed(2) +
      ' for invoice ' +
      payment?.invoice_ref +
      '.',
    authorization: 'Please use your private link to review the agreement and authorize your payment method.',
    problem: 'Please check your payment method in your private portal or contact us for help.',
    renewal: 'Your current term ends ' + (c.ends ?? '[confirm date]') + '. The renewal amount is ' + amount + '.',
    cancellation:
      'Your agreement ends before ' +
      c.cancel_on +
      '. Please contact us separately about any alarm monitoring handoff.',
    handoff:
      'Please review your property contacts and support arrangements with us. For emergencies, contact emergency services.',
  }[kind];
  const content = [
    'ProTech Audio & Video',
    c.name + ' • ' + c.tier + ' • Agreement ' + c.number,
    message,
    (c.terms as { cancellation: string }).cancellation,
  ].join('\n');
  await db.execute(
    sql`insert into core.service_drafts(contract_id,actor,kind,content) values(${id},${actor},${kind},${content}) on conflict do nothing`,
  );
  return { content, status: 'Draft only. Check Stripe delivery history before any future send.' };
}
export function contractRoutes(db: Db) {
  const r = Router();
  r.use('/invitations',invitationRoutes(db));
  // @mcp service_contract_list service_commitments
  r.get('/', async (req, res) => {
    res.json(await workspace(db, currentPrincipal(req), search.parse(req.query)));
  });
  // @mcp service_transition
  r.get('/readiness', async (req, res) => {
    if (!finance(currentPrincipal(req))) throw forbidden();
    res.json(await readiness(db));
  });
  // @mcp skip Signed admin evidence for provider readiness
  r.post('/readiness', async (req, res) => {
    const p = manager(req),
      x = parseBody(
        z.object({ item: z.string().trim().min(1).max(120), evidence: z.string().trim().min(1).max(2000) }).strict(),
        req,
      );
    checkNotes(x.evidence, x.item);
    await db.transaction(async (tx) => {
      await tx.execute(sql`insert into core.service_readiness(item,evidence,actor) values(${x.item},${x.evidence},${p.name})
    on conflict(item) do update set evidence=excluded.evidence,actor=excluded.actor,updated_at=now()`);
      await audit(tx, req, { module: 'service', action: 'readiness.updated', after: x });
    });
    res.json(await readiness(db));
  });
  // @mcp service_billing_status
  r.get('/status', async (req, res) => {
    if (!finance(currentPrincipal(req))) throw forbidden();
    res.json(await controls(db));
  });
  // @mcp skip Finance export requires a signed-in user
  r.get('/ledger.csv', async (req, res) => {
    const p = currentPrincipal(req);
    if (!finance(p) || p.via !== 'session') throw forbidden();
    res.attachment('service-ledger.csv').send(await serviceBillingCsv(db));
  });
  // @mcp service_commitments
  r.get('/work/:id', async (req, res) => {
    res.json(await commitments(db, z.uuid().parse(req.params.id), finance(currentPrincipal(req))));
  });
  // @mcp service_interaction
  r.post('/work', async (req, res) => {
    res.json(await interact(db, req, parseBody(commitment, req)));
  });
  // @mcp skip Private transition file mapping is signed administrator only
  r.post('/preview', async (req, res) => {
    res.json(await recordContract(db, req, parseBody(contractInput, req), true));
  });
  // @mcp skip Signed administrator approval for financial terms
  r.post('/', async (req, res) => {
    res.json(await recordContract(db, req, parseBody(contractInput, req), false));
  });
  // @mcp service_contract_get
  r.get('/:id', async (req, res) => {
    res.json(await detail(db, currentPrincipal(req), z.uuid().parse(req.params.id)));
  });
  // @mcp service_contract_preview
  r.post('/:id/preview', async (req, res) => {
    res.json(await modify(db, req, z.uuid().parse(req.params.id), parseBody(changeInput, req), true));
  });
  // @mcp skip Signed administrator approval for contract changes
  r.post('/:id/apply', async (req, res) => {
    res.json(await modify(db, req, z.uuid().parse(req.params.id), parseBody(changeInput, req), false));
  });
  // @mcp skip Scoped payer links are never returned to agents
  r.post('/:id/link', async (req, res) => {
    const p = manager(req);
    res.json(
      await issueServiceAccess(
        db,
        z.uuid().parse(req.params.id),
        p.userId,
        parseBody(z.object({ email: z.email() }).strict(), req).email,
      ),
    );
  });
  // @mcp skip Signed-in administrator draft only. Never delivers.
  r.post('/:id/draft', async (req, res) => {
    res.json(
      await draft(
        db,
        z.uuid().parse(req.params.id),
        parseBody(z.object({ kind: z.enum(kinds) }).strict(), req).kind,
        manager(req).userId,
      ),
    );
  });
  return r;
}
