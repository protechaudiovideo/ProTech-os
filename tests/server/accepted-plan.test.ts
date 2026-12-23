import { expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { quoteLineSchema } from '@shared/proposals/schemas';
import { technicianChecklistSectionsSchema } from '@shared/schema/projects';
import { acceptedPlan } from '../../server/projects/accepted-plan';
import { recordManualPayment, voidManualPayment } from '../../server/money/payments';
import { setProposalsContext } from '../../server/proposals';
import { createUser, db, loggedIn, resetDb } from './helpers';

it('uses selected room equipment and labor only, with bounded drafts and no prices', () => {
  const line = quoteLineSchema.parse({
    id: 'ln_tv',
    name: 'Wall display',
    quantity: 2,
    model: 'XR75',
    laborHours: 1,
    location: 'Theater',
    priceCents: 200000,
  });
  const draft = acceptedPlan('p', 'Scope', [
    line,
    { ...line, name: 'Optional', optional: true, selected: false },
    { ...line, name: 'Allowance', kind: 'allowance' },
    { ...line, name: 'Overhead', ruleKey: 'pm' },
    { ...line, name: 'Commission', kind: 'labor', quantity: 1.5 },
  ]);
  expect(draft.sections[0]?.tasks.map((t) => t.text)).toEqual([
    'Install and test 2 × Wall display (XR75)',
    'Commission · 1.5 crew h',
  ]);
  expect(JSON.stringify(draft)).not.toContain('200000');
  const large = acceptedPlan(
    'p',
    '',
    Array.from({ length: 970 }, (_, i) => ({ ...line, location: 'Room ' + i })),
  );
  expect(technicianChecklistSectionsSchema.parse(large.sections)).toHaveLength(30);
  expect(large.sections.at(-1)?.tasks.at(-1)?.text).toContain('remaining 71');
});

it('creates a draft on acceptance, allows planning and releases checklist completion only on cleared deposit', async () => {
  await resetDb();
  setProposalsContext(undefined);
  const owner = await createUser({ email: 'planning@example.com', role: 'admin' });
  const session = await loggedIn(owner.email);
  const run = async (command: object) => {
    const { revision } = (await session.get('/api/proposals/workspace').expect(200)).body;
    return (await session.post('/api/proposals/workspace').send({ command, revision }).expect(200)).body
      .selectedId as string;
  };
  const clientId = await run({ type: 'client.save', client: { name: 'Theater', email: 'theater@example.com' } });
  const opportunityId = await run({ type: 'opportunity.create', clientId, name: 'Theater' });
  const quoteId = await run({ type: 'quote.create', opportunityId });
  await run({
    type: 'quote.save',
    quoteId,
    patch: {
      lines: [
        {
          id: 'tv',
          name: 'Wall display',
          quantity: 2,
          priceCents: 200000,
          costCents: 100000,
          laborHours: 2,
          location: 'Theater',
        },
      ],
    },
  });
  const expectedFingerprint = (await session.get('/api/proposals/proposals?quoteId=' + quoteId).expect(200)).body
    .current.fingerprint;
  const pub = await session.post('/api/proposals/proposals').send({ quoteId, expectedFingerprint, action: 'present' });
  expect(pub.status, pub.text.slice(0, 300)).toBe(201);
  await session
    .post('/api/proposals/proposals/' + pub.body.publication.id + '/accept')
    .send({
      expectedFingerprint,
      approverName: 'Example',
      note: 'Approved by phone',
      acknowledgeOffline: true,
    })
    .expect(200);
  const [h] = (await db.execute(sql`select * from proposals.job_handoffs where quote_id = ${quoteId}`)).rows;
  const id = h!.materials_project_id as string;
  const path = '/api/projects/projects/' + id;
  const plans = await session.post('/api/agent/tools/projects_list_daily_checklists').send({ id }).expect(200);
  expect(plans.body.result).toMatchObject({ data: [], workRelease: 'pending_deposit' });
  const read = async () =>
    (await session.post('/api/agent/tools/projects_get_technician_checklist').send({ id }).expect(200)).body.result;
  const { checklist, workRelease } = await read();
  expect(workRelease).toBe('pending_deposit');
  expect(checklist.sections[0].tasks[0]).toMatchObject({ text: 'Install and test 2 × Wall display', completed: false });
  checklist.sections[0].tasks[0].completed = true;
  const body = { sections: checklist.sections, revision: checklist.revision };
  await session
    .patch(path + '/technician-checklist')
    .send(body)
    .expect(423);
  const url = path + '/daily-checklist';
  const task = { id: 't', text: 'Mount', done: false, comments: [], warning: '', steps: [] };
  const day = {
    date: '2027-04-10',
    revision: 0,
    intent: '',
    critical: '',
    crew: [{ id: 'a', name: 'Alex', summary: '', tasks: [task] }],
  };
  await session.put(url).send(day).expect(200);
  task.done = true;
  day.revision++;
  await session.put(url).send(day).expect(423);
  const [deposit] = (
    await db.execute(sql`select id, amount_cents from core.invoice_milestones
    where job_id = ${h!.core_project_id} and trigger = 'acceptance' and archived_at is null`)
  ).rows;
  const pay = (amountCents: number) =>
    recordManualPayment(db, {
      method: 'check',
      milestoneId: String(deposit!.id),
      amountCents,
      userId: owner.id,
    });
  const partial = await pay(100);
  expect((await read()).workRelease).toBe('pending_deposit');
  await pay(Number(deposit!.amount_cents) - 100);
  expect((await read()).workRelease).toBe('released');
  await voidManualPayment(db, partial.id, owner.id, 'Fixture');
  expect((await read()).workRelease).toBe('pending_deposit');
  const racks = await db.execute(sql`select * from rackbuilder.draft_requests where job_id = ${h!.core_project_id}`);
  expect(racks.rows).toHaveLength(1);
  await db.execute(sql`update purchasing.job_flags set deposit_cleared_at = now() where project_id = ${id}`);
  expect((await read()).workRelease).toBe('pending_deposit');
  await pay(100);
  expect((await read()).workRelease).toBe('released');
  await session
    .patch(path + '/technician-checklist')
    .send(body)
    .expect(200);
  await session.put(url).send(day).expect(200);
  await session
    .post('/api/proposals/os/projects/' + h!.project_id + '/handoff')
    .send({})
    .expect(200);
  expect((await read()).checklist.sections[0].tasks[0].completed).toBe(true);
});

it('carries the saved physical port through acceptance to the exact rack job and held technician plan', async () => {
  await resetDb();
  setProposalsContext(undefined);
  const owner = await createUser({ email: 'planning@example.com', role: 'admin' });
  const session = await loggedIn(owner.email);
  const run = async (command: object) => {
    const { revision } = (await session.get('/api/proposals/workspace').expect(200)).body;
    return (await session.post('/api/proposals/workspace').send({ command, revision }).expect(200)).body
      .selectedId as string;
  };
  const clientId = await run({ type: 'client.save', client: { name: 'Theater', email: 'theater@example.com' } });
  const opportunityId = await run({ type: 'opportunity.create', clientId, name: 'Theater' });
  const quoteId = await run({ type: 'quote.create', opportunityId });
  await run({
    type: 'quote.save',
    quoteId,
    patch: {
      lines: [
        {
          id: 'core',
          sku: 'USW-Pro-24-PoE',
          name: 'Network switch',
          quantity: 1,
          priceCents: 70000,
          costCents: 40000,
          location: 'Rack',
        },
        {
          id: 'cam',
          sku: 'UVC-G6-Turret-W',
          name: 'IP Camera',
          quantity: 1,
          priceCents: 30000,
          costCents: 20000,
          location: 'Garage',
        },
      ],
    },
  });
  const url = '/api/proposals/os/engineering/network-plan';
  const { plan, revision } = (await session.get(url).query({ proposalId: quoteId }).expect(200)).body;
  plan.nodes.find((n: { lineId: string }) => n.lineId === 'cam').port = 9;
  await session.post(url).send({ proposalId: quoteId, plan, revision }).expect(200);
  const expectedFingerprint = (await session.get('/api/proposals/proposals?quoteId=' + quoteId).expect(200)).body
    .current.fingerprint;
  const pub = await session.post('/api/proposals/proposals').send({ quoteId, expectedFingerprint, action: 'present' });
  expect(pub.status, pub.text.slice(0, 300)).toBe(201);
  await session
    .post('/api/proposals/proposals/' + pub.body.publication.id + '/accept')
    .send({
      expectedFingerprint,
      approverName: 'Example',
      note: 'Approved by phone',
      acknowledgeOffline: true,
    })
    .expect(200);
  const [h] = (await db.execute(sql`select * from proposals.job_handoffs where quote_id = ${quoteId}`)).rows;
  const id = h!.materials_project_id as string;

  const projectId = h!.core_project_id as string;
  const map = (await session.post('/api/agent/tools/rackbuilder_network_plan').send({ projectId }).expect(200)).body
    .result;
  expect(map.prices).toEqual({});
  expect(map.result.links).toContainEqual(expect.objectContaining({ id: 'cam.1', port: 9 }));
  const { jobEquipment } = await import('../../server/rackbuilder/lib/job-link');
  const equipment = await jobEquipment(projectId);
  expect(equipment.endpoints.flatMap((e) => e.networkClients ?? [])).toContainEqual(
    expect.objectContaining({ number: 9, watts: 12.5 }),
  );
  const held = (await session.post('/api/agent/tools/projects_get_technician_checklist').send({ id }).expect(200)).body
    .result;
  expect(held.workRelease).toBe('pending_deposit');
  expect(JSON.stringify(held.checklist.sections)).toContain('port 9');
});
