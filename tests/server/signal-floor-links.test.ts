import { randomUUID } from 'node:crypto';
import { beforeEach, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { projects } from '@shared/schema/core';
import { layoutPlans } from '@shared/schema/layout';
import { emptyDoc } from '@shared/layout/types';
import { floorLink, socketFloorLink } from '@shared/signal-floor-links';
import type { WiringPlan } from '@shared/rack-wiring';
import type { Principal } from '../../server/access/permissions';
import { floorLinksFor } from '../../server/rackbuilder/lib/floor-links';
import request from 'supertest';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

beforeEach(resetDb);

const viewer: Principal = {
  userId: 'fixture', name: 'Installer', email: 'tester@example.com', roleId: 'test', roleName: 'Installer',
  isAdmin: false, via: 'session', access: { rackbuilder: 'view', layout: 'view' },
};

async function fixture() {
  const [job, other] = await db.insert(projects).values([{ name: 'A' }, { name: 'B' }]).returning();
  const doc = emptyDoc({ address: 'Private street address' });
  doc.floors.push({ id: 'main', name: 'Main', fileId: randomUUID(), pageIndex: 0, widthPt: 500, heightPt: 500, rotation: 0,
    legend: { x: 0, y: 0, scale: 1, visible: true } });
  doc.rooms.push(
    { id: 'room', floorId: 'main', name: 'Living room', points: [[0,0],[180,0],[180,100],[0,100]] },
    { id: 'nook', floorId: 'main', name: 'Reading nook', points: [[10,10],[50,10],[50,50],[10,50]] },
  );
  const device = { floorId: 'main', x: 20, y: 20, type: 'tv', size: 1, rot: 0, note: 'Private service note' };
  doc.devices.push({ ...device, id: 'display', label: 'Samsung TV', wireLabel: 'LR-TV' },
    { ...device, id: 'ap', x: 250, type: 'ap', wireLabel: 'EXT-AP' },
    { ...device, id: 'camera', type: 'camera', wireLabel: 'EXT-CAM' });
  const [plan] = await db.insert(layoutPlans).values([
    { doc, coreProjectId: job!.id, name: 'Main drawing', version: 2 },
    { doc, coreProjectId: other!.id, name: 'Same codes, other job' },
    { doc, coreProjectId: job!.id, name: 'Deleted drawing', deletedAt: new Date() },
  ]).returning();
  const wiring: WiringPlan = {
    panels: [{ name:'Switch', deviceId:'switch', sourceKey:'s', kind:'network', layout:'paired',
      budgetW:null, usedW:0, sockets:[{ number:1, label:'EXT-AP', autoLabel:'Access point' }, { number:2, label:'EXT-CAM' }] }],
    signals: { units: [], links: [{ from:{unit:'1',port:'hdmi'}, to:{unit:'2',port:'av'}, label:'LR-TV' }] },
    warnings: [],
  };
  const view = { id:randomUUID(), job: { id: job!.id }, project: { coreProjectId: job!.id }, version: 2, viewingVersion: 2, locked: null, wiring };
  return { plan: plan!, view };
}

it('cross-references exact wire labels in the same job, using the smallest enclosing room without exposing private fields', async () => {
  const { plan, view } = await fixture();
  const before = structuredClone(view);
  const links = await floorLinksFor(view, viewer);
  expect(Object.keys(links!).sort()).toEqual(['EXT-AP','LR-TV']);
  expect(floorLink(links, 'LR-TV')).toEqual({
    planId:plan.id, planVersion:2, planName:'Main drawing', floorId:'main', floorName:'Main',
    deviceId:'display', deviceName:'Samsung TV', roomId:'nook', roomName:'Reading nook',
    wireLabel:'LR-TV', href:'/layout/plans/' + plan.id + '?device=display&rack=' + view.id + '&version=2',
  });
  expect(floorLink(links, 'lr-tv')).toBeUndefined();
  expect(floorLink(links, 'LR-TV 2')).toBeUndefined();
  expect(floorLink(links, 'toString')).toBeUndefined();
  expect(socketFloorLink(links, view.wiring.panels[0]!.sockets[0]!)).toMatchObject({ deviceId:'ap', roomName:null, roomId:null });
  expect(socketFloorLink(links, { number:1, label:'LR-TV' })).toBeUndefined();
  expect(JSON.stringify(links)).not.toContain('Private');
  expect(view).toEqual(before);
});

it('prefers a marked run over the socket label and drops ambiguous, missing and stale matches', async () => {
  const { plan, view } = await fixture();
  const socket = { number: 1, label:'EXT-AP', autoLabel:'Camera', path:{ run:'EXT-CAM' } };
  view.wiring.panels[0]!.sockets = [socket];
  const copy = { ...plan.doc, devices: plan.doc.devices.filter(d => d.id === 'display') };
  await db.insert(layoutPlans).values({ coreProjectId:plan.coreProjectId, name:'Alternate', doc:copy });
  const links = await floorLinksFor(view, viewer);
  expect(Object.keys(links!)).toEqual(['EXT-CAM']);
  expect(socketFloorLink(links, socket)?.deviceId).toBe('camera');
  expect(socketFloorLink(links, { ...socket, path: { run:'MISSING' } })).toBeUndefined();
  view.wiring.signals!.links[0]!.issue = 'Removed';
  await db.update(layoutPlans).set({ deletedAt: new Date() }).where(eq(layoutPlans.id, plan.id));
  expect(await floorLinksFor(view, viewer)).toBeUndefined();
});

it('requires both module permissions and both MCP scopes on a current, linked, editable-version rack', async () => {
  const { view } = await fixture();
  const token = { ...viewer, via:'token' as const };
  for (const scopes of [['rackbuilder:read'], ['layout:read'], []]) {
    expect(await floorLinksFor(view, { ...token, scopes })).toBeUndefined();
  }
  const both = { ...token, scopes:['layout:read','rackbuilder:read'] };
  expect(await floorLinksFor(view, both)).toMatchObject({ 'LR-TV': { deviceId:'display' } });
  expect(await floorLinksFor(view, { ...both, access:{ rackbuilder:'manage' } })).toBeUndefined();
  expect(await floorLinksFor(view, { ...both, access:{ layout:'manage' } })).toBeUndefined();
  expect(await floorLinksFor(view, { ...viewer, via:'device' })).toBeUndefined();
  expect(await floorLinksFor(view)).toBeUndefined();
  expect(await floorLinksFor({ ...view, viewingVersion:1 }, viewer)).toBeUndefined();
  expect(await floorLinksFor({ ...view, locked:{ at:'fixture', byId:null, byName:null, version:2 } }, viewer)).toBeUndefined();
  expect(await floorLinksFor({ ...view, job:null }, viewer)).toBeUndefined();
  expect(await floorLinksFor({ ...view, job:{ id:randomUUID() } }, viewer)).toBeUndefined();
});

it('shows a live location on REST and the authorized MCP mirror without persisting it in rack history', async () => {
  const { plan } = await fixture();
  const user = await createUser({ role: 'admin', email: 'floor-links@example.com' });
  const session = await loggedIn(user.email);
  const device = (await session.post('/api/rackbuilder/devices').send({
    manufacturer:'Fixture', model:'8-port switch', networkPorts:8, category:'networking', ru:1, depthIn:12, watts:20, weightLb:5,
  }).expect(201)).body;
  const rack = (await session.post('/api/rackbuilder/jobs/' + plan.coreProjectId + '/racks')
    .send({ heightU:24, depthIn:24, type:'floor' }).expect(201)).body;
  const url = '/api/rackbuilder/racks/' + rack.id;
  const doc = { ...rack.doc, devices:[{ id:'sw', modelId:device.id, name:'Switch', uBottom:20 }] };
  const saved = (await session.put(url).send({
    expectedVersion:rack.version, doc, labelEdit:{ deviceId:'sw', number:1, label:'EXT-AP' },
  }).expect(200)).body;
  const href = '/layout/plans/' + plan.id + '?device=ap&rack=' + rack.id + '&version=2';
  expect(saved.floorLinks?.['EXT-AP']?.href).toEqual(href);
  expect((await session.get(url).expect(200)).body.floorLinks).toEqual(saved.floorLinks);

  const read = async (scopes:string[], includeWiring = true) => {
    const token = (await session.post('/api/admin/tokens').send({ name:'Fixture', userId:user.id, scopes }).expect(201)).body.token;
    return (await request(app).post('/api/agent/tools/rackbuilder_rack_get')
      .set('Authorization','Bearer ' + token).send({ rackId:rack.id, includeWiring }).expect(200)).body.result;
  };
  const both = ['rackbuilder:read','layout:read'];
  expect((await read(both)).floorLinks).toEqual(saved.floorLinks);
  expect((await read(both, false)).floorLinks).toBeUndefined();
  const restricted = await read(['rackbuilder:read']);
  expect(restricted.floorLinks).toBeUndefined();
  expect(JSON.stringify(restricted)).not.toContain(plan.id);
  expect(restricted.wiringRevision).toBe(saved.wiringRevision);
  await session.post(url + '/lock').send({ expectedVersion:saved.version }).expect(200);
  expect((await read(both)).floorLinks).toBeUndefined();
});

it('ignores identical wire labels in drafts and superseded revisions', async () => {
  const { plan, view } = await fixture();
  const common = { seriesId: plan.id, coreProjectId: plan.coreProjectId, doc: plan.doc };
  const [draft] = await db.insert(layoutPlans).values([
    { ...common, name: 'Draft', status: 'draft' },
    { ...common, name: 'Old', status: 'previous', issued: true },
  ]).returning();
  expect((await floorLinksFor(view, viewer))?.['LR-TV']?.planId).toBe(plan.id);
  await db.update(layoutPlans).set({ status: 'previous', issued: true }).where(eq(layoutPlans.id, plan.id));
  await db.update(layoutPlans).set({ status: 'current', issued: true }).where(eq(layoutPlans.id, draft!.id));
  expect((await floorLinksFor(view, viewer))?.['LR-TV']?.planId).toBe(draft!.id);
});
