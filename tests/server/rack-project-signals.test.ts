import { describe, expect, it } from 'vitest';
import { customers, projects as jobs } from '@shared/schema';
import { items, projects as lists } from '@shared/schema/projects';
import { devices } from '@shared/schema/rackbuilder';
import type { SignalChange } from '@shared/signal-types';
import { createRack, getRack, linkProject, lockRack, restoreRack, saveRack, unlockRack, type RackView } from '../../server/rackbuilder/lib/racks';
import { ownedSignals } from '../../server/rackbuilder/lib/project-signals';
import { signalRuns } from '@shared/signal-wiring';
import { createUser, db, resetDb } from './helpers';

async function setup() {
  await resetDb();
  const actor = await createUser({ email:'wiring@e2e.test', role:'project_manager' });
  const [client] = await db.insert(customers).values({ displayName:'Room test', source:'dtools' }).returning();
  const [job, other] = await db.insert(jobs).values(['P1', 'P2'].map(number => ({
    number, name:'Identical project name', customerId:client!.id, status:'active', dtoolsId:number,
  }))).returning();
  const [list] = await db.insert(lists).values({ name:'Room test', coreProjectId:job!.id }).returning();
  await db.insert(items).values({ projectId:list!.id, itemName:'LG TV', brand:'LG', modelPartSku:'OLED65C4PUA',
    location:'Den', qtyRequired:1, itemType:'Equipment' });
  const [player, matrix] = await db.insert(devices).values([
    { manufacturer:'Apple', model:'A1842', category:'source', ru:1 },
    { manufacturer:'AVPro Edge', model:'AC-MX-42', category:'source', ru:1 },
  ]).returning();
  const make = (name: string, device = player!, jobId = job!.id) =>
    createRack(jobId, { name, heightU:24, depthIn:24, type:'floor' }, actor,
      { devices:[{ id:'same-local-id', modelId:device.id, name:device.model, uBottom:8 }] });
  const edit = (v: RackView, change: SignalChange) =>
    saveRack(v.id, v.version, v.doc, actor, 'ai', change, v.wiringRevision);
  return {make,edit,actor,matrix:matrix!,other:other!};
}

const graph = (v: RackView) => v.wiring.signals!;
const local = (v: RackView) => graph(v).units.find(u=>u.placementId)!;
const out = (v: RackView) => ({ unit:local(v).id, port:'hdmi-out-1' });
const tv = (v: RackView) => ({ unit:graph(v).units.find(u=>u.label.startsWith('LG TV'))!.id, port:'hdmi-in-1' });

describe('Job-wide signal wiring', () => {
  it('serializes two rack edits of one room input and isolates jobs with the same name', async () => {
    const { make, edit, other } = await setup();
    const a = await make('North');
    const b = await make('South');
    const third = await make('Elsewhere', undefined, other.id);
    const pair = [await getRack(a.id), b];
    expect(local(pair[0]!).id).not.toBe(local(b).id);
    expect(tv(pair[0]!)).toEqual(tv(b));
    expect(graph(third).units).toHaveLength(1);
    await expect(linkProject(a.project.id, other.id)).rejects.toMatchObject({ status:409 });
    const results = await Promise.allSettled(pair.map(v => edit(v, { terminal:out(v), connect:tv(v) })));
    expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(1);
    expect(results.find(r=>r.status==='rejected')).toMatchObject({ reason:{ status:409 } });
    const otherRack = await getRack(pair[results.findIndex(r=>r.status==='rejected')]!.id);
    expect(graph(otherRack).links[0]?.owner).toBeDefined();
    await expect(edit(otherRack, { terminal:out(otherRack), connect:tv(otherRack) })).rejects.toMatchObject({ status:409 });
    await expect(edit(otherRack, { terminal:tv(otherRack), connect:null })).rejects.toMatchObject({ status:409 });
    expect(graph(await getRack(third.id)).links).toEqual([]);
  });

  it('shows both ends, protects the other rack, preserves history and refreshes after unlocking', async () => {
    const {make, edit, matrix, actor} = await setup();
    const start = await make('Sources');
    const remote = await make('Theater', matrix);
    const a = await getRack(start.id);
    const input = { unit:local(remote).id, port:'hdmi-in-2' };
    expect(graph(a).units.find(u=>u.id===input.unit)?.peer).toMatchObject({ id:remote.id, locked:false });
    await expect(edit(a, {unit:input.unit,fieldPort:{label:'Field',kind:'hdmi',direction:'in',face:'front'}})).rejects.toMatchObject({status:409});
    const wired = await edit(a, {terminal:out(a),connect:input,label:'Theater feed'});
    expect(graph(wired).links[0]?.description).toContain('Theater');
    expect(graph(wired).links[0]?.issue).toBeUndefined();
    const b = await getRack(remote.id);
    expect(graph(b).links[0]).toMatchObject({from:out(a),to:input,owner:{id:a.id,name:'Sources'}});
    await expect(edit(b, { terminal:input, connect:null })).rejects.toMatchObject({ status:409 });
    const frozen = await lockRack(b.id, b.version, actor);
    const upstream = await getRack(a.id);
    expect(graph(upstream).links[0]?.frozenBy).toBe('Theater');
    await expect(edit(upstream, {terminal:out(a),connect:null})).rejects.toMatchObject({status:409});
    await expect(restoreRack(a.id, start.version, upstream.version, actor)).rejects.toMatchObject({status:409});
    await expect(saveRack(a.id, upstream.version, {...upstream.doc,devices:[]}, actor)).rejects.toMatchObject({status:409});
    expect(graph(await getRack(b.id))).toEqual(graph(frozen));
    await unlockRack(b.id);
    const fresh = await getRack(a.id);
    expect(graph(fresh).links[0]?.frozenBy).toBeUndefined();
    const gone = await edit(fresh, {terminal:out(a), connect:null});
    expect(graph(gone).links).toHaveLength(0);
    expect(graph(await getRack(b.id)).links).toHaveLength(0);
    expect(graph(await getRack(a.id, wired.version)).links[0]?.label).toBe('Theater feed');
  });

  it('shares a confirmed matrix route without letting a sibling rack change its source', async () => {
    const {make, edit, matrix, actor} = await setup();
    const a = await make('Source rack');
    const b = await make('Media rack', matrix);
    const input = {unit:local(b).id,port:'hdmi-in-3'};
    const feed = await edit(b, {terminal:input, connect:out(a)});
    const output = await edit(feed, {terminal:out(feed),connect:tv(feed)});
    const route = await edit(output, {route:out(output), input});
    const receiver = await getRack(a.id);
    expect(graph(receiver).routes?.[0]).toMatchObject({owner:{id:b.id},source:out(a),destination:tv(route)});
    expect(signalRuns(graph(receiver)).map(run=>run.length)).toEqual([2]);
    await expect(edit(receiver,{route:out(output),input:null})).rejects.toMatchObject({status:409});
    expect(graph(await getRack(b.id)).routes).toHaveLength(1);
    await lockRack(a.id, receiver.version, actor);
    await expect(restoreRack(b.id,output.version,route.version,actor)).rejects.toMatchObject({status:409});
    expect(graph(await getRack(b.id)).routes).toHaveLength(1);
  });

  it('will not restore a cable over a room assignment now held by another rack', async () => {
    const {make, edit, actor} = await setup();
    const a = await make('North');
    const b = await make('South');
    const connected = await edit(await getRack(a.id), {terminal:out(a),connect:tv(a)});
    const released = await edit(connected, {terminal:out(a),connect:null});
    await edit(await getRack(b.id), {terminal:out(b),connect:tv(b)});
    await expect(restoreRack(a.id, connected.version, released.version, actor)).rejects.toMatchObject({status:409});
    expect(graph(await getRack(a.id)).links[0]?.owner?.id).toBe(b.id);
  });

  it('reserves a recorded cable run across the job while allowing room-local jack names', async () => {
    const {make, actor} = await setup();
    const [sw] = await db.insert(devices).values({manufacturer:'Araknis',model:'AN-220-SW-R-16-POE',category:'networking',ru:1}).returning();
    const a = await make('North',sw!);
    const b = await make('South',sw!);
    async function record(id: string, run: string) {
      const v = await getRack(id);
      const panel = v.wiring.panels[0]!;
      const socket = panel.sockets.find(s=>s.sourceKey && !s.reserved)!;
      return saveRack(v.id,v.version,v.doc,actor,'ai',{
        deviceId:panel.deviceId, number:socket.number, path:{run,jack:'Wall 1'},
      },v.wiringRevision);
    }
    await record(a.id,'Den 01');
    await expect(record(b.id,'DEN  01')).rejects.toMatchObject({status:409});
    await expect(record(b.id,'Den 02')).resolves.toMatchObject({id:b.id});
  });

  it('retains a legacy manual port and all its circuit branches after scoping', () => {
    const unit = 'placement:amp/abc/';
    const first = {unit:'room',port:'speaker'};
    const second = {unit:'placement:extra/def/',port:'speaker'};
    const scoped = ownedSignals('rack-A',{units:[{
      id:unit, placementId:'amp', name:'Amp', label:'Amp', sourceKey:'placement:amp',
      ports:[{id:'out',label:'Out',direction:'out',kind:'speaker',manual:true}],
    }, {
      id:second.unit, placementId:'extra', name:'Speaker', label:'Speaker', sourceKey:'placement:extra',
      ports:[{id:'speaker',label:'Input',direction:'in',kind:'speaker'}],
    }],links:[{from:{unit,port:'out'},to:first,circuit:{mode:'parallel',drops:[{terminal:first},{terminal:second}]}}]});
    expect(scoped.units[0]?.id).toBe('placement:rack-A:amp/abc/');
    expect(scoped.units[0]?.ports[0]?.manual).toBe(true);
    expect(scoped.links[0]?.from.unit).toBe(scoped.units[0]?.id);
    expect(scoped.links[0]?.circuit?.drops.map(d=>d.terminal.unit)).toEqual(['room','placement:rack-A:extra/def/']);
    expect(ownedSignals('rack-A',scoped)).toEqual(scoped);
  });
});
