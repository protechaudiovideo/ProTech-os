import request from 'supertest';
import { beforeEach, expect, it } from 'vitest';
import { setProposalsContext } from '../../server/proposals';
import { app, createUser, loggedIn, resetDb } from './helpers';

beforeEach(async () => {
  await resetDb();
  setProposalsContext(undefined);
});

it('reads fixed copies, acceptance and handoff without changing the proposal or disclosing signer evidence', async () => {
  const owner = await createUser({ email: 'owner@example.com', role: 'admin' });
  const pm = await createUser({ email: 'pm@example.com', role: 'project_manager' });
  const tech = await createUser({ email: 'tech@example.com', role: 'technician' });
  const session = await loggedIn(owner.email);
  const mint = async (userId: string, scope: string) => (await session.post('/api/admin/tokens')
    .send({ name: 'Fixture', userId, scopes: [scope] }).expect(201)).body.token as string;
  const reader = await mint(pm.id, 'proposals:read');
  const denied = await mint(tech.id, 'proposals:write');
  const other = await mint(pm.id, 'sign:read');
  const call = (name: string, args: object, t = reader) => request(app).post('/api/agent/tools/proposals_' + name)
    .set('Authorization', 'Bearer ' + t).send(args);
  const read = async (name: string, args: object) => {
    const response = await call(name, args).expect(200);
    expect(response.text).not.toContain('Private fixture');
    return response.body.result;
  };
  const revision = async () => (await session.get('/api/proposals/workspace').expect(200)).body.revision;
  const run = async (command: object) => (await session.post('/api/proposals/workspace')
    .send({ command, revision: await revision() }).expect(200)).body.selectedId as string;
  const clientId = await run({ type: 'client.save', client: { name: 'Test Family', email: 'fixture@example.com' } });
  const opportunityId = await run({ type: 'opportunity.create', clientId, name: 'Theater' });
  const unrelated = await run({ type: 'client.save', client: { name: 'Other client' } });
  const otherJob = await run({ type: 'opportunity.create', clientId: unrelated, name: 'Network' });
  await run({ type: 'quote.create', opportunityId: otherJob });
  const first = await run({ type: 'quote.create', opportunityId });
  const quoteId = await run({ type: 'quote.create', opportunityId });
  await run({ type: 'quote.save', quoteId, patch: { lines: [
    { id: 'l1', kind: 'allowance', name: 'Screen', quantity: 1, priceCents: 50_000, location: 'Theater', system: 'Video' },
  ] } });
  const discovery = await request(app).get('/api/agent/tools').set('Authorization', 'Bearer ' + reader).expect(200);
  expect(discovery.body).toContainEqual(expect.objectContaining({
    name: 'proposals_workspace', input: expect.objectContaining({ properties: { opportunityId: expect.objectContaining({ type: 'string' }) } }),
  }));
  expect(discovery.body.find((t: { name: string }) => t.name === 'proposals_pricing_check')).toMatchObject({
    description: expect.stringContaining('$125 per technician per hour'),
    input: { properties: { technicians: { type: 'integer', minimum: 1, maximum: 20 } } },
  });
  await call('workspace', { opportunityId }, denied).expect(403);
  await call('workspace', { opportunityId }, other).expect(403);
  await call('workspace', { opportunity: opportunityId }).expect(400);
  const focused = await read('workspace', { opportunityId });
  expect(focused.clients).toMatchObject([{ id: clientId, name: 'Test Family' }]);
  expect(focused.opportunities).toMatchObject([{ id: opportunityId, clientId, clientName: 'Test Family', name: 'Theater', stage: 'estimating' }]);
  expect(focused.proposals).toMatchObject([{ id: quoteId, version: 2 }, { id: first, version: 1 }]);
  expect(focused.guidance).toContain('proposals_proposal');
  expect((await read('proposal', { quoteId })).quote.lines).toMatchObject([{ location: 'Theater', system: 'Video' }]);
  const preview=await read('service_offers',{totalCents:3_200_000});
  expect(preview.support[0]).toMatchObject({tier:'priority',annualCents:182520,recommended:true});
  expect(preview.monitoring[1]).toMatchObject({tier:'intrusion_fire',monthlyCents:6000});
  await call('service_offers',{totalCents:100},denied).expect(403);
  await call('service_offers',{totalCents:100},other).expect(403);
  await call('service_offers',{totalCents:100,accept:true}).expect(400);
  await call('history', { quoteId }, denied).expect(403);
  await call('history', { quoteId }, other).expect(403);
  await call('history', { quoteId, accept: true }).expect(400);
  await call('history', { quoteId: 'missing' }).expect(404);
  expect(await read('pricing_check', { quoteId })).toMatchObject({ checked: true, quoteStatus: 'open',
    newChangeOrder: { rateCents: 12_500, laborUnit: 'capped_technician_hour', technicianCap: 2, technicians: null, hourlyCents: null } });
  for (const technicians of [1, 2, 3, 20]) {
    expect((await read('pricing_check', { quoteId, technicians })).newChangeOrder).toMatchObject({
      technicians, billedTechnicians: Math.min(technicians, 2), hourlyCents: technicians === 1 ? 12_500 : 25_000,
    });
  }
  for (const technicians of [0, 1.5, 21]) await call('pricing_check', { quoteId, technicians }).expect(400);
  await call('pricing_check', { quoteId, technicians: 3 }, denied).expect(403);
  expect((await read('history', { quoteId })).publications).toEqual([]);
  const expectedFingerprint = (await session.get('/api/proposals/proposals?quoteId=' + quoteId).expect(200)).body.current.fingerprint;
  const publicationId = (await session.post('/api/proposals/proposals')
    .send({ quoteId, expectedFingerprint, action: 'present' }).expect(201)).body.publication.id;
  expect((await read('snapshot', { publicationId })).accepted).toBe(false);
  await session.post('/api/proposals/proposals/' + publicationId + '/accept').send({
    expectedFingerprint, approverName: 'Private fixture', note: 'Private fixture note', acknowledgeOffline: true,
  }).expect(200);

  const before = await revision();
  const history = await read('history', { quoteId });
  expect(history.publications[0]).toMatchObject({ publicationId, accepted: true });
  expect(history.publications[0].events).toContainEqual({ kind: 'offline_acceptance', at: expect.any(String) });
  expect(await read('pricing_check', { quoteId })).toMatchObject({ checked: false, blockingCount: null });
  const copy = await read('snapshot', { publicationId });
  expect(copy).toMatchObject({ accepted: true, quoteId, allowanceCents: 50_000 });
  expect(await read('sharing_status', { quoteId })).toMatchObject({ shared: [] });
  expect((await read('workspace', { opportunityId })).projects).toMatchObject([
    { id: copy.projectId, quoteId, opportunityId, clientName: 'Test Family' },
  ]);
  expect((await read('workspace', { opportunityId: otherJob })).projects).toEqual([]);
  const { handoff } = await read('handoff', { projectId: copy.projectId });
  expect(handoff.coreProjectId).toEqual(expect.any(String));
  expect(await read('change_order_links', { jobId: handoff.coreProjectId })).toMatchObject({ links: [] });
  expect(await revision()).toBe(before);
});
