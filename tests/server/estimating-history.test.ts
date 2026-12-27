import { describe, beforeEach, it, expect } from 'vitest';
import { sql } from 'drizzle-orm';
import type { DraftPlan, DraftLine } from '@shared/schema/consultations';
import { compareHistory, crewVariance } from '../../server/proposals/consultations/history';
import { db, resetDb } from './helpers';

const before = new Date('2025-01-01T00:00:00Z');
const client = '11111111-0000-4000-8000-111111111111';
const job = '22222222-0000-4000-8000-111111111111';
beforeEach(async () => {
  await resetDb();
  await db.execute(sql`insert into proposals.tenants (id,name,company,created_at,updated_at) values
    ('protech','Main','{}','2024-01-01','2024-01-01'),('other','Other','{}','2024-01-01','2024-01-01')`);
  await db.execute(sql`insert into core.customers(id,display_name) values (${client},'Private Name')`);
  await db.execute(sql`insert into core.projects(id,name) values (${job},'Private Job')`);
});

function part(sku: string, name: string, quantity: number, hours: number): DraftLine {
  return {
    key: sku, sku, name, manufacturer: 'Maker', category: 'equipment', room: 'Office', quantity, laborHoursPerUnit: hours,
    priceCents: 3900, costCents: 2200, productId: 'p-' + sku, source: 'pricelist', taxable: true, note: '', system: 'Network',
    model: '', imageUrl: '', msrpCents: null,
  };
}
function draft(): DraftPlan {
  return {
    title: 'Estimate', summary: '', scope: 'Retrofit', rooms: ['Office'], openQuestions: [], assumptions: [],
    finished: true, labor: [], lines: [part('A-1', 'Wireless Access Point', 3, 0.5), part('C-1', 'Data Cable', 1, 0.01)],
  };
}
async function seed(id: string, hours: number, opts: {
  tenant?: string; customer?: string; job?: string; status?: string; stamp?: string; scope?: string; quantity?: number;
} = {}) {
  const tenant = opts.tenant ?? 'protech';
  const stamp = opts.stamp ?? '2024-01-01T00:00:00.000Z';
  const lines = [...draft().lines, part('P-1', 'Patch connector', 1, 0), part('P-2','Optional patch connector', 1, 1)].map(l => ({
    id: l.key, sku: l.sku, quantity: l.sku === 'C-1' ? opts.quantity ?? 1 : l.quantity, manufacturer: l.manufacturer,
    name: l.name, priceCents: 2500, costCents: 1000, location: l.room, optional: l.sku === 'P-2', selected: false,
    laborHours: l.sku === 'C-1' ? hours : l.laborHoursPerUnit,
  }));
  const content = JSON.stringify({ title: 'Private Title', scope: opts.scope ?? 'Retrofit for Private Name', lines,
    paymentSchedule: [{ id: 'deposit', basisPoints: 10000, label: 'Deposit' }] });
  await db.execute(sql`insert into proposals.clients (id,tenant_id,customer_id,name,rev,created_at,updated_at)
    values (${'c'+id},${tenant},${opts.customer ?? null},'Private Name',1,${stamp},${stamp})`);
  await db.execute(sql`insert into proposals.opportunities (id,tenant_id,client_id,core_project_id,name,stage,rev,created_at,updated_at)
    values (${'o'+id},${tenant},${'c'+id},${opts.job ?? null},'Private Name','won',1,${stamp},${stamp})`);
  await db.execute(sql`insert into proposals.quotes(id,tenant_id,opportunity_id,number,version,status,expires_on,content,rev,created_at,updated_at)
    values (${id},${tenant},${'o'+id},${'Q-'+id},1,${opts.status ?? 'accepted'},'',${content},1,${stamp},${stamp})`);
}

describe('local estimate history', () => {
  it('excludes the benchmark, same client, other tenants, drafts, later revisions and duplicate jobs', async () => {
    await seed('benchmark', 12);
    await seed('customer', 11, { customer: client });
    await seed('other', 10, { tenant: 'other' });
    await seed('open', 9, { status: 'open' });
    await seed('future', 8, { stamp: '2025-03-12' });
    await seed('a', 3, { job });
    await seed('a2', 3, { job });
    await seed('b', 4);
    const plan = draft();
    const result = await compareHistory(db, plan, { before, excludeCustomerId: client, excludeQuoteId: 'benchmark' });
    expect(result.eligible).toBe(2);
    expect(result.matches.map(m => m.quoteId)).toEqual(['a','b']);
    expect(result.accessories).toEqual([{ sku: 'P-1', count: 2 }]);
    expect(result.adjustments).toEqual([]);
    expect(result.benchmarks?.find(b => b.sku === 'C-1')).toMatchObject({ median: 3.5, samples: 2 });
    expect(plan.lines[1]).toMatchObject({ priceCents: 3900, laborHoursPerUnit: 0.01 });
    expect(plan.finished).toBe(true);
    expect(JSON.stringify(result)).not.toMatch(/Private Name|Private Title|Private Job/);
    expect(result.matches[1].actualHours).toBeNull();
    expect(result.matches[1].elapsedCrewHours).toBeNull();
  });
  it('shows comparable estimates without changing the device or cable time', async () => {
    await seed('a', 3);
    await seed('b', 4);
    const plan = draft();
    plan.lines[0].laborHoursPerUnit = 0;
    const result = await compareHistory(db, plan, { before });
    expect(result.adjustments).toEqual([]);
    expect(result.benchmarks).toContainEqual(expect.objectContaining({ sku: 'A-1', median: 0.5, samples: 2 }));
    expect(plan.lines[0].laborHoursPerUnit).toBe(0);
    expect(plan.lines[1].laborHoursPerUnit).toBe(0.01);
    expect(plan.finished).toBe(true);
  });
  it('never overwrites reviewed allowances, mixes different construction or quantity, or trusts an outlier', async () => {
    await seed('new', 4, { scope: 'New construction' });
    await seed('qty', 4, { quantity: 2 });
    await seed('low', 2);
    await seed('high', 15);
    await seed('sample', 8, { status: 'declined' });
    const plan = draft();
    const result = await compareHistory(db, plan, { before });
    expect(result.adjustments).toEqual([]);
    expect(plan).toEqual(draft());
    expect(result.benchmarks?.find(b => b.sku === 'C-1')).toMatchObject({ samples: 4, low: 2, high: 15, median: 4 });
  });
  it('requires matching endpoints for cable labor and does not stack on a separate labor allowance', async () => {
    await seed('original', 4);
    const different = draft();
    different.lines[0].quantity = 4;
    const mismatch = await compareHistory(db, different, { before });
    expect(mismatch.matches).toHaveLength(1);
    expect(mismatch.adjustments).toEqual([]);
    const existing = draft();
    existing.labor.push({ key: 'labor', description: 'Wiring', hours: 3, room: 'Office', note: '' });
    expect((await compareHistory(db, existing, { before })).adjustments).toEqual([]);
    const reviewed = draft();
    reviewed.lines[1].laborHoursPerUnit = 2;
    expect((await compareHistory(db, reviewed, { before })).adjustments).toEqual([]);
    const differentSite = draft();
    differentSite.scope = 'New build';
    expect((await compareHistory(db, differentSite, { before })).adjustments).toEqual([]);
  });
  it('counts concurrent shifts once without bridging days or guessing break overlap', async () => {
    await seed('historical', 3, { job });
    await db.execute(sql`insert into timeclock.projects(id,name,core_project_id) values('t','Private Job',${job})`);
    await db.execute(sql`insert into timeclock.time_entries(user_id,project_id,location_type,clock_in_time,clock_out_time,break_minutes)
      values ('a','t','on-site','2024-02-01 08:00','2024-02-01 14:00',30),
      ('b','t','on-site','2024-02-01 09:00','2024-02-01 10:00',0),
      ('c','t','on-site','2024-02-01 11:00','2024-02-01 15:00',15),
      ('a','t','on-site','2024-02-02 08:00','2024-02-02 09:00',0),
      ('a','t','on-site','2024-02-02 10:00','2024-02-02 09:00',0)`);
    const plan = draft();
    const history = await compareHistory(db, plan, { before });
    expect(history.matches[0]).toMatchObject({ actualHours: 11.25, elapsedCrewHours: 8 });
    expect(plan).toEqual(draft());
  });
  it('links actuals by exact project, with breaks and a time cutoff, never using person-hours as installation allowances', async () => {
    await seed('accepted', 3, { job });
    await db.execute(sql`insert into timeclock.projects(id,name,core_project_id) values('t','Private Job',${job})`);
    await db.execute(sql`insert into timeclock.time_entries(user_id,project_id,location_type,clock_in_time,clock_out_time,break_minutes)
      values ('tech','t','on-site','2024-02-01 10:00','2024-02-01 15:30',30),
      ('tech','t','on-site','2024-02-01 10:00',null,0),('tech','t','service-call','2024-02-01 10:00','2024-02-01 12:00',0),
      ('tech','t','on-site','2025-02-01 10:00','2025-02-01 12:00',0)`);
    await db.execute(sql`insert into purchasing.orders(core_project_id,vendor,po_name,ship_to_label,status,placed_at,placed_total_cents)
      values (${job},'Priv','Priv','Priv','placed','2024-04-04',156000),(${job},'Priv','Priv','Priv','cancelled','2024-04-04',218000)`);
    await db.execute(sql`insert into core.service_tickets(job_id,title,created_at) values (${job},'Private','2024-04-03')`);
    await db.execute(sql`insert into core.change_orders(job_id,seq,status,decided_at) values (${job},1,'sent','2024-04-03')`);
    const plan = draft();
    const history = await compareHistory(db, plan, { before });
    expect(history.matches[0]).toMatchObject({ actualHours: 5, elapsedCrewHours: 5.5, purchasedCents: 156000, changeOrders: 1, serviceCalls: 1, fieldIssues: 0 });
    expect(plan.lines[1].laborHoursPerUnit).toBe(0.01);
  });
});

it('measures clean completed jobs by crew time, excluding changes, incomplete data and weak matches', () => {
  const sample = { quoteId: 'a', number: 'one', hours: 5, score: 80, actualHours: 24, elapsedCrewHours: 6,
    changeOrders: 0, serviceCalls: 0, fieldIssues: 0, completedBeforeVisit: true, marginPercent: null, purchasedCents: null };
  expect(crewVariance([sample])).toBeUndefined();
  const other = { ...sample, hours: 1 };
  expect(crewVariance([sample, {...sample, quoteId:'b', elapsedCrewHours: 8},
    {...other, changeOrders: 1}, {...other, completedBeforeVisit: false}, {...other, score: 40},
    {...other, fieldIssues: null}, {...other, serviceCalls: 1}, {...other, elapsedCrewHours: null},
  ])).toEqual({ samples: 2, medianRatio: 1.4, lowRatio: 1.2, highRatio: 1.6 });
});
