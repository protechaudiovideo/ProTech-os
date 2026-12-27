import { beforeEach, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import type { DraftPlan } from '@shared/schema/consultations';
import { compareHistory } from '../../server/proposals/consultations/history';
import { db, resetDb } from './helpers';

function draft(): DraftPlan {
  return {
    title: 'Estimate', summary: '', scope: 'Retrofit', rooms: ['Office'], openQuestions: [], assumptions: [],
    finished: true, labor: [], lines: [{
      key: 'ap', productId: 'ap', source: 'pricelist', sku: 'U7-Pro', manufacturer: 'Ubiquiti', model: '',
      category: 'equipment', room: 'Office', name: 'Wireless Access Point', system: 'Network',
      quantity: 4, laborHoursPerUnit: 0.5, priceCents: 2500, costCents: 1000, taxable: true,
      note: '', imageUrl: '', msrpCents: null,
    }],
  };
}

const id = (i: number) => '22222222-0000-4000-8000-11111111111' + i;
async function seed(i: number, addWire: boolean | 'flat' = false) {
  const job = id(i);
  const reference = 'source-' + i;
  const stamp = '2024-01-01T00:00:00.000Z';
  const lines = draft().lines.map(l => ({
    id: l.key, sku: l.sku, quantity: l.quantity, manufacturer: l.manufacturer,
    name: l.name, priceCents: 2500, costCents: 1000, location: l.room,
    laborHours: l.laborHoursPerUnit, ruleKey: 'unifi_markup',
  }));
  if (addWire) lines.push({
    ...lines[0], id: 'wire', sku: 'cat6', name: 'Cat6 cable', quantity: 6, laborHours: 0, ruleKey: '',
    ...(addWire === 'flat' && { laborBasis: 'total', laborHours: 6 }),
  });
  const content = JSON.stringify({
    title: 'Private Title', scope: 'Retrofit', lines,
    paymentSchedule: [{ id: 'deposit', basisPoints: 10000, label: 'Deposit' }],
  });
  // An imported project can predate its local record. Use its source date.
  await db.execute(sql`insert into core.projects(id,name,status,dtools_id,dtools_created_at,created_at,completed_at)
    values (${job},'Private Job','completed',${reference},'2024-01-01','2026-01-01','2024-03-31')`);
  await db.execute(sql`insert into proposals.clients(id,tenant_id,name,rev,created_at,updated_at)
    values (${reference},'protech','Private Name',1,${stamp},${stamp})`);
  await db.execute(sql`insert into proposals.opportunities(id,tenant_id,client_id,core_project_id,name,stage,rev,created_at,updated_at)
    values (${reference},'protech',${reference},${job},'Private Name','won',1,${stamp},${stamp})`);
  await db.execute(sql`insert into proposals.quotes(id,tenant_id,opportunity_id,number,version,status,expires_on,content,rev,created_at,updated_at)
    values (${reference},'protech',${reference},${'Q-'+i},1,'accepted','',${content},1,${stamp},${stamp})`);
  await db.execute(sql`insert into timeclock.projects(id,name,core_project_id) values(${reference},'Private Job',${job})`);
  // Use distinct crews. Same time on different jobs for the same user is a conflict.
  await db.execute(sql`insert into timeclock.time_entries(user_id,project_id,location_type,clock_in_time,clock_out_time,break_minutes)
    values (${'a'+i},${reference},'on-site','2024-02-01 08:00','2024-02-01 11:00',0),
           (${'b'+i},${reference},'on-site','2024-02-01 09:00','2024-02-01 10:00',0)`);
}

const compare = (plan = draft()) => compareHistory(db, plan, { before: new Date('2025-01-01') });

describe('elapsed crew comparisons', () => {
  beforeEach(async () => {
    await resetDb();
    await db.execute(sql`insert into proposals.tenants(id,name,company,created_at,updated_at)
      values ('protech','Main','{}','2024-01-01','2024-01-01')`);
    await seed(1);
    await seed(2);
  });

  it('includes marked-up UniFi hardware, counting two overlapping visits as one crew', async () => {
    const report = await compare();
    expect(report.matches).toHaveLength(2);
    expect(report.matches[0]).toMatchObject({ actualHours: 4, elapsedCrewHours: 3, hours: 2 });
    expect(report.crewVariance).toEqual({ samples: 2, medianRatio: 1.5, lowRatio: 1.5, highRatio: 1.5 });
    expect(JSON.stringify(report)).not.toMatch(/Private|scopeUncertain/);
  });

  it('ignores material quantities when comparing work and never fills missing hours from prior quotes', async () => {
    await seed(3, true);
    const plan = draft();
    plan.lines[0].laborHoursPerUnit = 0;
    plan.lines.push({ ...plan.lines[0], key: 'wire', sku: 'cat6', name: 'Cat6 cable', quantity: 6 });
    const one = await compare(plan);
    expect(one.adjustments).toEqual([]);
    expect(new Set(one.matches.map(m => m.score)).size).toBe(1);
    plan.lines[1].quantity = 1200;
    await seed(4, true);
    const two = await compare(plan);
    expect(new Set(two.matches.map(m => m.score)).size).toBe(1);
    expect(two.adjustments).toEqual([]);
    expect(plan.lines[0].laborHoursPerUnit).toBe(0);
    expect(plan.lines[1].laborHoursPerUnit).toBe(0);
  });

  it('keeps flat routing hours in the sold total without treating them as a product rate', async () => {
    await seed(3, 'flat');
    const plan = draft();
    plan.lines.push({ ...plan.lines[0], key: 'wire', sku: 'cat6', name: 'Cat6 cable', quantity: 6, laborHoursPerUnit: 0 });
    const report = await compare(plan);
    expect(report.matches.find(m => m.quoteId === 'source-3')?.hours).toBe(8);
    expect(report.benchmarks?.some(b => b.sku === 'cat6')).toBe(false);
    expect(report.wiring).toBeUndefined();
  });

  it('does not use installed jobs to set hours on a parts-only order', async () => {
    const plan = draft();
    const report = await compareHistory(db, plan, { transcript: 'Equipment only.' });
    expect(report.matches).toEqual([]);
    expect(report.adjustments).toEqual([]);
    expect(report.crewVariance).toBeUndefined();
  });

  it.each([
    ['breaks without timestamps', sql`update timeclock.time_entries set break_minutes=15 where project_id='source-2'`],
    ['an unfinished break', sql`update timeclock.time_entries set break_start_time='2024-02-01 09:45' where project_id='source-2'`],
    ['a visit before project creation', sql`update core.projects set dtools_created_at='2024-02-05' where id=${id(2)}`],
    ['a visit after completion', sql`update core.projects set completed_at='2024-01-31' where id=${id(2)}`],
    ['a service visit', sql`update timeclock.time_entries set location_type='service-call' where project_id='source-2' and user_id='b2'`],
    ['a pending change', sql`insert into core.change_orders(job_id,seq,status,ready_at) values (${id(2)},1,'ready','2024-01-31')`],
    ['an imported change', sql`insert into proposals.dt_history(kind,source_id,parent_id,published,payload)
       values ('change','ref','source-2',true,'Private payload')`],
  ] as const)('keeps actuals but holds the comparison for %s', async (_, update) => {
    await db.execute(update);
    const report = await compare();
    expect(report.matches).toHaveLength(2);
    expect(report.matches[1]).toMatchObject({ elapsedCrewHours: 3, completedBeforeVisit: true });
    expect(report.crewVariance).toBeUndefined();
    expect(report.notes.join(' ')).toContain('Crew comparison excludes');
    expect(JSON.stringify(report)).not.toMatch(/Private|scopeUncertain/);
  });

  it.each(['drive','warehouse','remote','consultation','service-call','on-site'])(
    'withholds only the job whose crew member is also recorded at %s', async (activity) => {
      await seed(3);
      const plan = draft();
      const before = await compare(plan);
      expect(before.crewVariance?.samples).toBe(3);
      await db.execute(sql`insert into timeclock.time_entries(user_id,project_id,location_type,clock_in_time,clock_out_time)
        values ('a2',${activity === 'on-site' ? 'unassigned' : null},${activity},'2024-02-01 10:59','2024-02-01 11:30')`);
      const after = await compare(plan);
      expect(after.crewVariance).toEqual({ samples:2, medianRatio:1.5, lowRatio:1.5, highRatio:1.5 });
      expect(after.matches).toEqual(before.matches);
      expect(after.adjustments).toEqual(before.adjustments);
      expect(plan.lines[0].laborHoursPerUnit).toBe(0.5);
      expect(JSON.stringify(after)).not.toMatch(/unassigned|private|conflicted|scopeUncertain/i);
    },
  );

  it('withholds both linked jobs when the same person is clocked at two sites', async () => {
    await seed(3);
    await db.execute(sql`update timeclock.time_entries set user_id='a1' where user_id='a2'`);
    const result = await compare();
    expect(result.matches).toHaveLength(3);
    expect(result.crewVariance).toBeUndefined();
    expect(result.matches.every(m => m.elapsedCrewHours === 3)).toBe(true);
  });

  it('ignores another shift closing at or after the cutoff, then catches it once it closes', async () => {
    const asOf = (before:string) => compareHistory(db, draft(), { before:new Date(before) });
    await db.execute(sql`insert into timeclock.time_entries(user_id,project_id,location_type,clock_in_time,clock_out_time)
      values ('a1',null,'drive','2024-02-01 11:00','2024-02-01 12:00'),
             ('b1',null,'drive','2024-02-01 09:00','2024-02-01 09:00'),
             ('b1',null,'drive','2024-02-01 09:00',null)`);
    expect((await compare()).crewVariance?.samples).toBe(2);
    await db.execute(sql`update core.projects set completed_at='2024-02-01T12:00:00Z'`);
    await db.execute(sql`insert into timeclock.time_entries(user_id,project_id,location_type,clock_in_time,clock_out_time)
      values ('a2',null,'drive','2024-02-01 10:00','2024-02-01 13:00')`);
    expect((await asOf('2024-02-01T12:30:00Z')).crewVariance?.samples).toBe(2);
    expect((await asOf('2024-02-01T13:00:00Z')).crewVariance?.samples).toBe(2);
    expect((await asOf('2024-02-01T13:00:01Z')).crewVariance).toBeUndefined();
  });

  it('does not assume a presented scope change was free work or count it as accepted', async () => {
    await db.execute(sql`insert into proposals.projects(
      id,tenant_id,number,name,client_id,opportunity_id,quote_id,status,accepted,bom,
      contract_cents,base_contract_cents,payment_schedule,contract_quote,rev,created_at,updated_at)
      values ('project','protech','P-2','Private','source-2','source-2','source-2','complete','{}','[]',
        10000,10000,'[]','{}',1,'2024-01-01','2024-03-31')`);
    await db.execute(sql`insert into proposals.change_orders(
      id,tenant_id,project_id,number,title,status,base_revision,base_contract_cents,base_lines,proposed,
      delta_cents,rev,created_at,updated_at)
      values ('co','protech','project','CO-1','Private','presented',1,10000,'[]','[]',
        5000,1,'2024-02-01','2024-02-02')`);
    const report = await compare();
    expect(report.matches[1]).toMatchObject({ changeOrders: 0, elapsedCrewHours: 3 });
    expect(report.crewVariance).toBeUndefined();
    await db.execute(sql`update proposals.change_orders set status='declined' where id='co'`);
    expect((await compare()).crewVariance?.samples).toBe(2);
  });
});
