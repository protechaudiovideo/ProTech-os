// The customer page as the hub (plan 5.11, docs/features/crm.md CRM-HUB-xxx): the Jobs, Proposals, Documents and
// Messages endpoints, each behind its module's permission, with prices and invoice amounts only for the people who
// may see them (seesMoney / seesFinances, D-39).
import { beforeEach, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { contacts, customers, projects as coreProjects } from '@shared/schema';
import { createUser, db, loggedIn, resetDb } from './helpers';

async function setup() {
  await createUser({ email: 'ben@example.com', role: 'admin', name: 'Ben Admin' });
  await createUser({ email: 'mike@example.com', role: 'project_manager', name: 'Mike Manager' });
  await createUser({ email: 'jules@example.com', role: 'technician', name: 'Jules Tech' });
  await createUser({ email: 'val@example.com', role: 'virtual_assistant', name: 'Val Assistant' });
  const [c] = await db.insert(customers).values({ displayName: 'Emil Smith', email: 'emil@example.com', phone: '(610) 555-0101' }).returning();
  await db.insert(contacts).values({ customerId: c!.id, name: 'Anna Smith', mobile: '+1 215 555 0199' });
  const [other] = await db.insert(customers).values({ displayName: 'Olivia Park', phone: '(610) 555-0777' }).returning();
  const [job] = await db.insert(coreProjects).values({
    customerId: c!.id, name: 'Theater', number: 'P-68', dtoolsId: 'dt-68', status: 'active', dtoolsStageGroup: 'In Progress', dtoolsStage: 'Ordering', priceCents: 2_500_000,
  }).returning();
  await db.insert(coreProjects).values({ customerId: other!.id, name: 'Not hers', number: 'P-70', status: 'active' });
  return {
    customer: c!, other: other!, job: job!,
    ben: await loggedIn('ben@example.com'), mike: await loggedIn('mike@example.com'), jules: await loggedIn('jules@example.com'), val: await loggedIn('val@example.com'),
  };
}

beforeEach(async () => {
  await resetDb();
});

describe('CRM-HUB customer hub tabs', () => {
  it('Jobs: stage from the job lifecycle and counts; price for money viewers, invoice amounts for finance only', async () => {
    const { customer, job, ben, mike, jules } = await setup();
    await db.execute(sql`insert into core.invoice_schedules (job_id, terms, terms_name, total_cents, total_source) values (${job.id}, 'standard', '50/40/10', 2500000, 'dtools')`);
    await db.execute(sql`insert into core.invoice_milestones (job_id, seq, label, percent, trigger, scheduled_cents, amount_cents, invoiced_at, paid_at)
      values (${job.id}, 1, 'Deposit', 50, 'acceptance', 1250000, 1250000, now(), now()), (${job.id}, 2, 'Install', 40, 'first_install_day', 1000000, 1000000, now(), null)`);

    const admin = await ben.get(`/api/crm/customers/${customer.id}/jobs`);
    expect(admin.status, JSON.stringify(admin.body)).toBe(200);
    expect(admin.body.jobs).toHaveLength(1);
    expect(admin.body.jobs[0]).toMatchObject({
      id: job.id, name: 'Theater', dtoolsStage: 'In Progress · Ordering', priceCents: 2_500_000,
      stage: { total: 14 }, counts: { equipmentLines: 0, packages: 0, timeEntries: 0 },
      invoices: { totalCents: 2_500_000, invoicedCents: 2_250_000, paidCents: 1_250_000, owedCents: 1_000_000 },
    });
    expect(typeof admin.body.jobs[0].stage.label).toBe('string');

    // Project manager (Mike): scope price yes (Proposals), invoices no (D-39).
    const pm = await mike.get(`/api/crm/customers/${customer.id}/jobs`);
    expect(pm.body.jobs[0].priceCents).toBe(2_500_000);
    expect(pm.body.jobs[0]).not.toHaveProperty('invoices');
    expect(pm.body).toMatchObject({ seesMoney: true, seesFinances: false });

    // Technician: neither, and no amount anywhere in the answer.
    const tech = await jules.get(`/api/crm/customers/${customer.id}/jobs`);
    expect(tech.status).toBe(200);
    expect(tech.body.jobs[0]).not.toHaveProperty('priceCents');
    expect(tech.body.jobs[0]).not.toHaveProperty('invoices');
    expect(JSON.stringify(tech.body)).not.toMatch(/2500000|1250000/);
    // The customer page itself and the job read view no longer carry the price for technicians.
    expect((await jules.get(`/api/crm/customers/${customer.id}`)).body.projects[0].priceCents).toBeNull();
    expect((await jules.get(`/api/crm/projects/${job.id}`)).body.priceCents).toBeNull();
    expect((await jules.get('/api/crm/projects?status=all')).body.items.every((p: { priceCents: number | null }) => p.priceCents === null)).toBe(true);
    expect((await mike.get(`/api/crm/projects/${job.id}`)).body.priceCents).toBe(2_500_000);
  });

  it('Proposals: the opportunities, latest proposal and projects of the clients linked to the customer; Proposals view only', async () => {
    const { customer, other, ben, jules, val } = await setup();
    const now = new Date().toISOString();
    await db.execute(sql`insert into proposals.tenants (id, name, company, created_at, updated_at) values ('t1', 'ProTech', '{}', ${now}, ${now})`);
    await db.execute(sql`insert into proposals.clients (id, tenant_id, name, rev, created_at, updated_at, customer_id) values
      ('cl1', 't1', 'Emil Smith', 1, ${now}, ${now}, ${customer.id}), ('cl2', 't1', 'Olivia Park', 1, ${now}, ${now}, ${other.id})`);
    await db.execute(sql`insert into proposals.opportunities (id, tenant_id, client_id, name, stage, rev, created_at, updated_at) values
      ('o1', 't1', 'cl1', 'Whole-home audio', 'proposal', 1, ${now}, ${now}), ('o2', 't1', 'cl2', 'Other client', 'new', 1, ${now}, ${now})`);
    await db.execute(sql`insert into proposals.quotes (id, tenant_id, opportunity_id, number, version, status, expires_on, content, total_cents, rev, created_at, updated_at) values
      ('q1', 't1', 'o1', 'Q-1001', 1, 'open', '2027-01-31', '{}', 1000000, 1, ${now}, ${now}),
      ('q2', 't1', 'o1', 'Q-1002', 2, 'presented', '2027-01-31', '{}', 1200000, 1, ${now}, ${now})`);

    const res = await ben.get(`/api/crm/customers/${customer.id}/proposals`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.opportunities).toHaveLength(1);
    expect(res.body.opportunities[0]).toMatchObject({ id: 'o1', name: 'Whole-home audio', stage: 'proposal', latestQuote: { id: 'q2', version: 2, status: 'presented', totalCents: 1_200_000 } });
    expect(res.body.projects).toEqual([]);
    // Technicians have no Proposals; virtual assistants have Proposals view.
    expect((await jules.get(`/api/crm/customers/${customer.id}/proposals`)).status).toBe(403);
    expect((await val.get(`/api/crm/customers/${customer.id}/proposals`)).status).toBe(200);
    // The hub counts follow the same rules.
    expect((await ben.get(`/api/crm/customers/${customer.id}/hub`)).body.tabs).toMatchObject({ jobs: 1, proposals: 1 });
    expect((await jules.get(`/api/crm/customers/${customer.id}/hub`)).body.tabs).toMatchObject({ jobs: 1, proposals: null });
  });

  it('Documents and Messages: Sign documents and intakes; Auto SMS texts matched on any of the customer’s phones', async () => {
    const { customer, job, ben, jules, mike } = await setup();
    await db.execute(sql`insert into sign.documents (title, original_key, original_hash, prepared_key, prepared_hash, page_count, customer_id)
      values ('Install agreement', 'k', 'h', 'k2', 'h2', 2, ${customer.id})`);
    await db.execute(sql`insert into intake.intakes (name, customer_id) values ('Emil Smith', ${customer.id})`);
    await db.execute(sql`insert into intake.intakes (name, core_project_id) values ('Theater walk-through', ${job.id})`);
    await db.execute(sql`insert into intake.intakes (name) values ('Someone else')`);
    await db.execute(sql`insert into autosms.messages (phone, direction, body, status) values
      ('+16105550101', 'outbound', 'Hi Emil, confirming Friday 10am.', 'sent'),
      ('+12155550199', 'outbound', 'Hi Anna, see you Monday.', 'sent'),
      ('+16105550777', 'outbound', 'Not for this customer', 'sent')`);
    await db.execute(sql`insert into autosms.inbound_messages (phone, body) values ('+16105550101', 'C')`);

    const docs = await ben.get(`/api/crm/customers/${customer.id}/documents`);
    expect(docs.status).toBe(200);
    expect(docs.body.sign.map((d: { title: string }) => d.title)).toEqual(['Install agreement']);
    expect(docs.body.intakes.map((i: { name: string }) => i.name).sort()).toEqual(['Emil Smith', 'Theater walk-through']);
    // Technicians: Intake yes, Sign no.
    const techDocs = await jules.get(`/api/crm/customers/${customer.id}/documents`);
    expect(techDocs.body.sign).toBeNull();
    expect(techDocs.body.intakes).toHaveLength(2);

    const msgs = await mike.get(`/api/crm/customers/${customer.id}/messages`);
    expect(msgs.status, JSON.stringify(msgs.body)).toBe(200);
    expect(msgs.body.phones.sort()).toEqual(['2155550199', '6105550101']);
    expect(msgs.body.messages.map((m: { body: string }) => m.body).sort()).toEqual(['C', 'Hi Anna, see you Monday.', 'Hi Emil, confirming Friday 10am.']);
    expect(msgs.body.messages.find((m: { body: string }) => m.body === 'C').direction).toBe('inbound');
    // Technicians have no Auto SMS.
    expect((await jules.get(`/api/crm/customers/${customer.id}/messages`)).status).toBe(403);
    expect((await ben.get(`/api/crm/customers/${customer.id}/hub`)).body.tabs).toMatchObject({ documents: 3, messages: 3, service: 0 });
    expect((await jules.get(`/api/crm/customers/${customer.id}/hub`)).body.tabs).toMatchObject({ documents: 2, messages: null });
    expect((await ben.get('/api/crm/customers/00000000-0000-4000-8000-000000000000/jobs')).status).toBe(404);
  });
});
