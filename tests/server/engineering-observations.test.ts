import { expect, it, beforeEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import {
  customers,
  projects,
  dailyReports,
  serviceTickets,
  engineeringSettings,
  engineeringField,
  engineeringRuns,
} from '@shared/schema';
import * as P from '@shared/schema/projects';
import { fieldWarnings, observationTick } from '../../server/engineering/observations';
import { environment } from '../../server/engineering/settings';
import { createUser, db, loggedIn, resetDb } from './helpers';
import { setProposalsContext } from '../../server/proposals';
const base = '/api/proposals/os/engineering';
const url = base + '/observations';
beforeEach(async () => {
  await resetDb();
  setProposalsContext(undefined);
});
async function setup() {
  const u = await createUser({ email: 'owner@example.test', role: 'admin' });
  const a = await loggedIn(u.email);
  await db.insert(engineeringSettings).values({ environment: environment(), approverId: u.id });
  const [c] = await db.insert(customers).values({ displayName: 'Theater' }).returning();
  const [job] = await db.insert(projects).values({ name: 'Original job', customerId: c.id }).returning();
  const [p] = await db.insert(P.projects).values({ name: 'List', coreProjectId: job.id }).returning();
  await db
    .insert(P.items)
    .values({ projectId: p.id, itemName: 'Mount', brand: 'Vista', modelPartSku: 'F20', qtyRequired: 1 });
  const {
    body: { quoteId },
  } = await a.post('/api/proposals/os/proposals').send({ customerId: c.id, name: 'New job' }).expect(201);
  async function change(manufacturer = 'Vista', selected = true) {
    const w = '/api/proposals/workspace';
    await a
      .post(w)
      .send({
        revision: (await a.get(w)).body.revision,
        command: {
          type: 'quote.save',
          quoteId,
          patch: {
            scope: 'Install the display',
            lines: [
              {
                id: 'mount',
                name: 'Mount',
                manufacturer,
                model: 'F20',
                optional: true,
                selected,
                quantity: 1,
                location: 'Office',
                priceCents: 1000,
                costCents: 500,
              },
            ],
          },
        },
      })
      .expect(200);
  }
  await change();
  return { u, a, job, change, q: base + '/quotes/' + quoteId };
}
it('uses only new reports, combines accounts of a problem, and does not leak field text or charge for warnings', async () => {
  const { u, a, job, q, change } = await setup();
  const problem = 'F20 mount failed to fit for PRIVATE TEST HOUSE';
  await db
    .insert(dailyReports)
    .values({
      jobId: job.id,
      reportDate: '2026-12-18',
      authorId: u.id,
      authorName: 'Tech',
      sections: { done: '', left: '', wentWell: '', didntGoWell: problem, notes: '', changeOrders: '' },
    });
  await db.insert(serviceTickets).values({ jobId: job.id, title: problem });
  await db
    .insert(engineeringField)
    .values({
      jobId: job.id,
      userId: u.id,
      requestId: randomUUID(),
      question: problem,
      modelNames: ['F20'],
      outcome: 'stuck',
    });
  await observationTick(db);
  await observationTick(db);
  const {
    body: { observations, impacts },
  } = await a.get(url).expect(200);
  expect(observations).toHaveLength(1);
  expect(observations[0].sources.sort()).toEqual(['Daily report', 'Field answer', 'Service ticket']);
  expect(impacts).toHaveLength(0);
  const warnings = await fieldWarnings(db, job.id);
  expect(warnings).toHaveLength(1);
  expect(warnings[0]).not.toContain('PRIVATE');
  const read = async () => (await a.get(q).expect(200)).body;
  const before = await read();
  expect(JSON.stringify(before)).not.toContain('PRIVATE');
  expect(JSON.stringify(before)).toContain('Unconfirmed report');
  const { id, revision, issue, parts } = observations[0];
  const edit = { id, revision, issue, parts, status: 'confirmed', reference: '', evidence: '' };
  await a.post(url).send(edit).expect(400);
  const saved = {
    ...edit,
    reference: 'https://example.test/f20',
    evidence: 'Actual mounting range is too narrow for the tested configuration.',
  };
  await a.post(url).send(saved).expect(200);
  await a.post(url).send(saved).expect(409);
  const confirmed = (await a.get(url).expect(200)).body;
  expect(confirmed.impacts).toHaveLength(2);
  const actions = () =>
    db.execute(sql`select 1 from core.inbox_items where dedupe_key like 'engineering.impact:%' and status='open'`);
  expect((await actions()).rows).toHaveLength(2);
  expect(JSON.stringify(await read())).toContain('Documented check');
  await change('Vista', false);
  expect(JSON.stringify(await read())).not.toContain('Documented check');
  expect((await a.get(url).expect(200)).body.impacts).toHaveLength(1);
  await change('Similar');
  expect(JSON.stringify(await read())).not.toContain('Documented check');
  await a
    .post(url)
    .send({ ...edit, status: 'retired', revision: confirmed.observations[0].revision })
    .expect(200);
  expect(await fieldWarnings(db, job.id)).toHaveLength(0);
  expect(await db.select().from(engineeringRuns)).toHaveLength(0);
  expect((await actions()).rows).toHaveLength(0);
});
it('keeps unknown matches private, rejects unverified evidence and removes stale candidates after edits', async () => {
  const { a, job } = await setup();
  const [ticket] = await db
    .insert(serviceTickets)
    .values({ jobId: job.id, title: 'F200 model failed to fit' })
    .returning();
  await observationTick(db);
  expect(await fieldWarnings(db, job.id)).toHaveLength(0);
  const { id, revision, issue, parts } = (await a.get(url).expect(200)).body.observations[0];
  expect(parts).toHaveLength(0);
  await a
    .post(url)
    .send({
      id,
      revision,
      issue,
      parts: [{ brand: 'Fake', model: 'FAKE' }],
      status: 'confirmed',
      reference: 'bench-test',
      evidence: 'This is not a documented test.',
    })
    .expect(400);
  const other = await createUser({ email: 'other@example.test', role: 'admin' });
  await (await loggedIn(other.email)).get(url).expect(403);
  await db.update(serviceTickets).set({ title: 'All set' }).where(eq(serviceTickets.id, ticket.id));
  await observationTick(db);
  expect((await a.get(url)).body.observations).toHaveLength(0);
});
it('classifies service notes, substitutions, material notes and returns while ignoring unrelated orders', async () => {
  const { a, u, job } = await setup();
  const [t] = await db.insert(serviceTickets).values({ jobId: job.id, title: 'Appointment' }).returning();
  await db.execute(
    sql`insert into core.service_work_logs(ticket_id,user_name,minutes,worked_on,note) values(${t.id},'Tech',22,current_date,'F20 has a power issue')`,
  );
  await db.execute(sql`update projects.items set comments='F20 has a firmware problem'`);
  const {
    rows: [o],
  } = await db.execute<{ id: string }>(
    sql`insert into purchasing.orders(core_project_id,vendor,po_name,ship_to_label) values (${job.id},'Supplier','PO','Test') returning id`,
  );
  await db.execute(sql`insert into purchasing.order_events(order_id,kind,actor_kind,summary,data) values
 (${o.id},'changed','person','Revised','{"changes":[{"item":"F20","kind":"substitution","detail":"Will not fit"}]}'),
 (${o.id},'mismatch','system','Change','{"mismatches":[{"kind":"substitution","message":"Will not fit F20"}]}'),
 (${o.id},'mismatch','system','Price','{"mismatches":[{"kind":"price"}]}')`);
  await db.execute(
    sql`insert into purchasing.native_returns(requested_by,source,status,details) values (${u.id},'app','approved','{"item":"Other","note":"Wrong model"}')`,
  );
  await observationTick(db);
  const {
    body: { observations },
  } = await a.get(url).expect(200);
  expect(observations).toHaveLength(4);
  expect(observations.flatMap((r: { sources: string[] }) => r.sources).sort()).toEqual([
    'Materials note',
    'Return',
    'Service note',
    'Vendor change',
    'Vendor change',
  ]);
  expect(await fieldWarnings(db, job.id)).toHaveLength(3);
});
