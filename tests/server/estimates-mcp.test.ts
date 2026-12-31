import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import request from 'supertest';
import { beforeEach, expect, it } from 'vitest';
import { consultationRuns, consultations } from '@shared/schema/consultations';
import { app, createUser, db, loggedIn, resetDb } from './helpers';
import { os } from '../../server/proposals/os/context';

beforeEach(resetDb);

it('lets proposal editors find stored estimates and prior consultation links without exposing private data or starting runs', async () => {
  await os();
  const admin = await createUser({ email: 'receipt-admin@example.com', role: 'admin' });
  const pm = await createUser({ email: 'receipt-pm@example.com', role: 'project_manager' });
  const tech = await createUser({ email: 'receipt-tech@example.com', role: 'technician' });
  const session = await loggedIn(admin.email);
  const mint = async (userId: string, scope = 'proposals:write') => (await session.post('/api/admin/tokens')
    .send({ userId, scopes: [scope], name: 'Estimate fixture' }).expect(201)).body.token as string;
  const editor = await mint(pm.id), reader = await mint(admin.id, 'proposals:read'), denied = await mint(tech.id);
  const list = 'proposals_list_estimates', result = 'proposals_estimate_result', link = 'consultations_for_quote';
  const call = (name: string, body = {}, token = editor) => request(app).post('/api/agent/tools/' + name)
    .set('Authorization', 'Bearer ' + token).send(body);
  const guide = 'proposals_design_standards';
  for (const name of [list, result, link, guide, 'proposals_equipment_coverage', 'proposals_recheck_equipment']) {
    for (const token of [reader, denied]) await call(name, {}, token).expect(403);
    await call(name, { start: true }).expect(400);
  }
  const coverage = (await call('proposals_equipment_coverage').expect(200)).body.result;
  expect(coverage.relevant).toEqual(coverage.covered + coverage.missing);
  expect(coverage.calculators.Origin).toMatch(/^[a-f0-9]{16}$/);
  await call('proposals_recheck_equipment',{kind:'studio',sourceId:'blind:'+'a'.repeat(64)}).expect(400);
  const planner='proposals_network_plan';
  for(const token of [reader,denied])await call(planner,{},token).expect(403);
  const plan={ nodes:[{id:'core',sku:'USW-Pro-24-PoE'},{id:'remote',sku:'USW-Flex',parent:'core',port:1},
    ...[1,2].map(i=>({id:'cam'+i,sku:'UVC-G6-Turret-W',parent:'remote'}))] };
  await call(planner,{plan,apply:true}).expect(400);
  const under=(await call(planner,{plan,compareId:'core'}).expect(200)).body.result;
  expect(under.result.status).toBe('fail');
  expect(under.alternatives.length).toBeGreaterThan(0);
  Object.assign(plan.nodes[1], {port:20});
  expect((await call(planner,{plan}).expect(200)).body.result.result.status).toBe('pass');
  const sizing = 'proposals_recording_capacity';
  const mix = { cameras: [{ sku: 'UVC-G6-Turret-W', quantity: 3 }, { sku: 'UVC-G6-Entry', quantity: 1 }] };
  for (const token of [reader, denied]) await call(sizing, mix, token).expect(403);
  await call(sizing, { ...mix, days: 30 }).expect(400);
  await call(sizing, { ...mix, customer: 'forbidden' }).expect(400);
  const storageSku = '10TB WD Purple Pro Surveillance Internal Hard Drive HDD';
  await db.execute(sql`insert into proposals.products(id,tenant_id,name,manufacturer,model,sku,sku_norm,pricing_status,search_text,price_cents,labor_hours,created_at,updated_at)
    values('drive10','protech','Purple Pro Hard Drive','Western Digital',${storageSku},${storageSku},'drive10','verified','drive10',29999,0.083,'2026','2026'),
    ('drive16','protech','UniFi Enterprise Hard Drive','UniFi','UACC-HDD-E-16TB','UACC-HDD-E-16TB','drive16','verified','drive16',40000,0,'2026','2026')`);
  expect((await call(sizing, mix).expect(200)).body.result).toMatchObject({requiredTB:7.49,capacityTB:10,sku:storageSku});
  await db.execute(sql`update proposals.products set name='Internal hard drive, internal notes' where id='drive10'`);
  expect((await call(sizing, mix).expect(200)).body.result.sku).not.toBe(storageSku);
  const index = (await call(guide).expect(200)).body.result;
  expect(index.topics).toHaveLength(15);
  expect(index.designSkus).toEqual(expect.arrayContaining(['NST-CAT6-1000-BLU', 'QC-PROA7PLUS-FA', '0E-WMR8RMS']));
  expect(index).toMatchObject({ principles: 50, lessons: 41 });
  const detail = (await call(guide, { topic: index.topics[1] }).expect(200)).body.result.application;
  expect(detail.topic).toBe(index.topics[1]);
  expect(detail.lessons.length).toBeGreaterThan(0);
  const rack = (await call(guide, { topic: 'Rack build' }).expect(200)).body.result.application;
  expect(rack.principles).toContainEqual({ id: 'N7', rule: expect.stringContaining('incomplete while rack artwork is pending') });
  expect(rack.principles).toContainEqual({ id: 'S19', rule: expect.stringContaining('Strong 2U shelf') });
  await call(guide, { topic: 'unknown guide' }).expect(400);
  const digest = 'b'.repeat(64);
  await call('proposals_blind_result', { digest }).expect(403);
  await call(result, { kind: 'studio', sourceId: 'blind:' + digest }).expect(400);
  await call(list, { limit: 101 }).expect(400);
  await db.execute(sql`
    insert into proposals.clients (id,tenant_id,name,rev,created_at,updated_at)
      values ('c','protech','Client',1,'today','today');
    insert into proposals.opportunities (id,tenant_id,client_id,name,stage,rev,created_at,updated_at)
      values ('o','protech','c','Room','discovery',1,'today','today');
    insert into proposals.quotes (id,tenant_id,opportunity_id,number,version,status,expires_on,content,rev,created_at,updated_at)
      values ('old-quote','protech','o','Q1',1,'open','','{}',1,'today','today'),
             ('new-quote','protech','o','Q2',2,'open','','{}',2,'today','today');
  `);
  const secret = 'PRIVATE_TEXT';
  const [c] = await db.insert(consultations).values({ source: 'paste', title: secret, transcript: secret,
    audioUrl: secret, quoteId: 'new-quote', openQuestions: [secret] }).returning();
  await db.insert(consultationRuns).values({ consultationId: c!.id, kind: 'draft', quoteId: 'old-quote' });
  const report = {
    laborMinutes: { installation: 90, programming: 60, hubs: 10, programmingRateCents: 15000, privateText:secret },
    standards: { edition: index.edition, applications: [{ topic: index.topics[1], rule: secret }, { topic: secret }] },
    version: 1, customer: secret, items: [{ evidence: secret }], questions: [secret], totalCents: 123456,
    timeChecks: [{kind:'total',status:'matches',crewSize:3,statedHours:10,personHours:30,privateText:secret},{status:'review',statedHours:secret},{status:'context'}, {status:secret}],
    hours: 10, taxCents: secret, gaps: [{ critical: true, question: secret }],
    engineering: { findings: [secret], sources: [{ url: secret }] }, previous: { costCents: 900, totalCents: 110000 },
    history: { matches: [{ marginPercent: 59, purchasedCents: 6000, quoteId: secret }] },
    completeness: { status: 'incomplete', blockers: [secret], wiring: { runs: 5, unresolved: 2, notes: secret } },
  };
  await db.execute(sql`insert into proposals.estimate_runs(tenant_id,kind,source_id,request_id,status,started_at,report,error)
    values ('protech','studio','tr1',${randomUUID()},'failed',now()-interval '1 hour',null,${secret}),
      ('protech','studio','tr1',${randomUUID()},'completed',now(),${JSON.stringify(report)}::jsonb,null),
      ('protech','studio',${'blind:' + digest},${randomUUID()},'completed',now(),null,null),
      ('protech','native',${c!.id},${randomUUID()},'running',now()-interval '10 minutes',null,${secret})`);
  const safe = async (name: string, input: object) => {
    const response = await call(name, input).expect(200);
    expect(response.text).not.toMatch(/PRIVATE_TEXT|marginPercent|purchasedCents|costCents|blind:/);
    return response.body.result;
  };
  expect(await safe(link, { quoteId: 'new-quote' })).toMatchObject({ consultation: { id: c!.id, latest: true, openQuestions: 1 } });
  expect(await safe(link, { quoteId: 'old-quote' })).toMatchObject({ consultation: { id: c!.id, latest: false } });
  expect(await safe(link, { quoteId: 'missing' })).toEqual({ consultation: null });
  expect(await safe(list, { limit: 1 })).toMatchObject({ items: [{ sourceId: 'tr1' }], nextOffset: 1 });
  expect(await safe(list, { offset: 1 })).toMatchObject({ items: [{ sourceId: c!.id }], nextOffset: null });
  expect((await safe(list, { status: 'failed' })).items).toMatchObject([{ kind: 'native', sourceId: c!.id }]);
  expect(await safe(result, { kind: 'native', sourceId: c!.id })).toMatchObject({ run: { status: 'failed', report: null } });
  expect(await safe(result, { kind: 'studio', sourceId: 'none' })).toEqual({ run: null });
  expect(await safe(result, { kind: 'studio', sourceId: 'tr1' })).toMatchObject({ run: {
    status: 'completed', upgradeAvailable: true, report: { standards: { edition: index.edition, topics: [index.topics[1]] }, totalCents: 123456, hours: 10, taxCents: null, itemCount: 1,
      timeChecks:{matched:1,review:1,context:1,staffing:[{people:3,elapsedHours:10,personHours:30}]}, criticalGaps: 1, previous: { totalCents: 110000 }, completeness: { blockers: 1, wiring: { unresolved: 2 } } },
  } });
  // Flat headcount would overstate a visit where the helper leaves.
  const mixed = { kind:'total',status:'matches',statedHours:2,personHours:3.5,
    blocks:[{people:2,hours:1.5,raw:secret,cite:11},{people:1,hours:.5,raw:secret,cite:12}] };
  await db.execute(sql`update proposals.estimate_runs set report=${JSON.stringify({ ...report, hours:2, timeChecks:[mixed] })}::jsonb
    where tenant_id='protech' and source_id='tr1' and status='completed'`);
  const amended = await safe(result, {kind:'studio', sourceId:'tr1'});
  expect(amended.run.report.laborMinutes).toEqual({installation:90,programming:60,hubs:10,programmingRateCents:15000});
  expect(amended.run.report.timeChecks.staffing).toEqual([{people:null,elapsedHours:2,personHours:3.5,
    blocks:[{people:2,elapsedHours:1.5},{people:1,elapsedHours:.5}]}]);
  await db.execute(sql`update proposals.estimate_runs set report=${JSON.stringify({ ...report, hours:2, timeChecks:[],
    staffingEstimate:{people:2,estimatedPersonHours:4,raw:secret} })}::jsonb
    where tenant_id='protech' and source_id='tr1' and status='completed'`);
  const roster = await safe(result, {kind:'studio', sourceId:'tr1'});
  expect(roster.run.report.staffingEstimate).toEqual({people:2, estimatedPersonHours:4});
  expect(roster.run.report.timeChecks.staffing).toEqual([]);
  const items = [
    { sku: 'SR-WMS-18U', name: '18U rack', room: 'Office', quantity: 1 },
    { sku: 'Sonos-Amp', name: 'Sonos Amp', room: 'Office', quantity: 2 },
  ];
  await db.execute(sql`update proposals.estimate_runs set report=${JSON.stringify({ ...report, items })}::jsonb
    where tenant_id='protech' and source_id='tr1' and status='completed'`);
  const checked = await safe('proposals_recheck_equipment', { kind: 'studio', sourceId: 'tr1' });
  expect(checked.issues).toContainEqual(expect.stringContaining('Office · Recommend 1 × Strong 2U'));
  expect((await db.execute(sql`select status from proposals.estimate_runs where status='running'`)).rows).toHaveLength(1);
});
