import { beforeEach, describe, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { emptyDoc, type PlanDoc } from '@shared/layout/types';
import { projects as jobs } from '@shared/schema';
import { projects, items } from '@shared/schema/projects';
import { layoutPlans } from '@shared/schema/layout';
import * as rack from '@shared/schema/rackbuilder';
import { calculateNetwork } from '@shared/network-planner';
import type { QuoteLine } from '@shared/proposals/schemas';
import { fromQuote, digest } from '../../server/engineering/network-map';
import { listProjects, projectDevices } from '../../server/conduit/devices';
import type { Principal } from '../../server/access/permissions';
import { createUser, db, resetDb } from './helpers';

const reader: Principal = {
  via: 'token', userId: 'user', name: 'Test', email: 'test@example.test', isAdmin: false, roleId: 'role', roleName: 'Test',
  access: { projects: 'view', layout: 'view', rackbuilder: 'view' },
  scopes: ['projects:read','layout:read','rackbuilder:read'],
};
const basic: Principal = { ...reader, scopes: ['projects:read'] };
const cat6 = [{ id: 'cat6', qty: 1 }];

async function fixture() {
  const [job] = await db.insert(jobs).values({ name: 'Example' }).returning();
  const [project] = await db.insert(projects).values({
    name: 'Lake House', dtoolsProjectNumber: 'P-104', coreProjectId: job.id,
    wifiCurrentPassword: 'private', siteAddress: 'private', clientPhone: 'private', notes: 'private',
  }).returning();
  return { job: job.id, projectId: project.id };
}

function drawing(): PlanDoc {
  const doc = emptyDoc({ address: 'private' });
  doc.floors = ['First Floor','Second Floor'].map((name, index) => ({
    id: String(index), name, fileId: 'file', pageIndex: index, widthPt: 500, heightPt: 500, rotation: 0,
    legend: { x: 0, y: 0, scale: 1, visible: false },
  }));
  doc.rooms = [
    { id: '1', floorId: '1', name: 'Office', points: [[0,0],[50,0],[50,50],[0,50]] },
    { id: '2', floorId: '0', name: 'Hall', points: [[0,0],[50,0],[50,50],[0,50]] },
    { id: '3', floorId: '1', name: 'Hall', points: [[100,0],[150,0],[150,50],[100,50]] },
  ];
  const ap = { id: 'a', floorId: '1', type: 'ap', x: 25, y: 25, rot: 0, size: 1, note: 'private' };
  doc.devices = [ap, { ...ap, id: 'b', flagged: true }];
  return doc;
}

describe('conduit device import', () => {
  beforeEach(resetDb);

  it('checks both Projects permission and token scope, excludes archived lists, exposes no private fields', async () => {
    const { projectId } = await fixture();
    const [old] = await db.insert(projects).values({name: 'Old', status: 'Archived'}).returning();
    for (const denied of [{ ...reader, scopes: ['layout:read'] }, { ...reader, access: {} }, { ...reader, via: 'device' as const }]) {
      await expect(listProjects(db, denied, '')).rejects.toMatchObject({ status: 403 });
      await expect(projectDevices(db, denied, projectId)).rejects.toMatchObject({ status: 403 });
    }
    for (const query of ['', 'p-104', 'LaKe', projectId]) {
      expect(await listProjects(db, basic, query)).toEqual([{ id: projectId, name: 'Lake House · P-104' }]);
    }
    expect(await listProjects(db, basic, '%')).toEqual([]);
    await expect(projectDevices(db, basic, old.id)).rejects.toMatchObject({ status: 404 });
  });

  it('counts physical units once, leaves unknown cables and multiport equipment manual and uses unambiguous floors', async () => {
    const { projectId, job } = await fixture();
    await db.insert(layoutPlans).values({ coreProjectId: job, name: 'Drawing', doc: drawing() });
    const item = { projectId, qtyRequired: 1, comments: 'private', serialMacIp: 'private', itemDescription: 'private' };
    await db.insert(items).values([
      { ...item, itemName: 'AP', location: 'office', qtyRequired: 3, modelPartSku: 'U7-Pro' },
      { ...item, itemName: 'Camera', modelPartSku: 'UVC-G6-Turret-W', location: 'Hall' },
      { ...item, itemName: 'IP Camera', modelPartSku: 'UVC-G6-INS', location: 'First Floor > Hall' },
      { ...item, itemName: '24-port PoE switch', modelPartSku: 'USW-Pro-24-PoE' },
      { ...item, itemName: 'Cat6A data jack' },
      { ...item, itemName: 'In-ceiling speaker' },
      { ...item, itemName: 'Wired shade' },
      { ...item, itemName: 'Lutron motorized shade', modelPartSku: 'Sivoia QS' },
      { ...item, itemName: 'Wireless shade', modelPartSku: 'Sivoia QS' },
      { ...item, itemName: 'Unknown' },
      { ...item, itemName: 'Cat6 1000 ft', qtyRequired: 300 },
      { ...item, itemName: 'Camera junction box' },
      { ...item, itemName: 'Drop', qtyRequired: 0 },
      { ...item, itemName: 'Plan', itemType: 'Labor' },
      { ...item, itemName: '[Add wireless AP]' },
      { ...item, itemName: 'PoE camera', lastUpdatedStatus1: 'Returned' },
    ]);
    const devices = await projectDevices(db, reader, projectId);
    expect(devices).toEqual(await projectDevices(db, reader, projectId));
    expect(devices).toHaveLength(10);
    expect(JSON.stringify(devices)).not.toContain('private');
    const byName = (name: string) => devices.find(d => d.name === name);
    expect(byName('AP')).toMatchObject({ floor: 'Second Floor', qty: 3, suggestions: cat6 });
    expect(byName('Camera')).toMatchObject({ floor: '', suggestions: cat6 });
    expect(byName('IP Camera')).toMatchObject({ floor: 'First Floor', suggestions: [] });
    expect(byName('24-port PoE switch')?.suggestions).toEqual([]);
    expect(byName('Unknown')?.suggestions).toEqual([]);
    expect(byName('Cat6A data jack')?.suggestions).toEqual([{ id: 'cat6a', qty: 1 }]);
    expect(byName('In-ceiling speaker')?.suggestions).toEqual([{ id: 'speaker-16-2', qty: 1 }]);
    expect(byName('Lutron motorized shade')?.suggestions).toEqual([{ id: 'shade', qty: 1 }]);
    expect(byName('Wireless shade')?.suggestions).toEqual([]);
    expect(byName('Wired shade')?.suggestions).toEqual([{ id: 'shade', qty: 1 }]);
    expect((await projectDevices(db, basic, projectId)).find(d => d.name === 'AP')?.floor).toBe('');
  });

  it('uses only unflagged symbols on a single active drawing when the materials are empty', async () => {
    const { projectId, job } = await fixture();
    const plan = { coreProjectId: job, name: 'Drawing', doc: drawing() };
    await db.insert(layoutPlans).values([plan, { ...plan, deletedAt: new Date() },
      { ...plan, status: 'draft' }, { ...plan, status: 'previous', issued: true }]);
    expect(await projectDevices(db, basic, projectId)).toEqual([]);
    const devices = await projectDevices(db, reader, projectId);
    expect(devices).toHaveLength(1);
    expect(devices[0]).toMatchObject({ name: 'Wireless Access Point', room: 'Office', floor: 'Second Floor', suggestions: cat6 });
    expect(JSON.stringify(devices)).not.toContain('private');
    await db.insert(layoutPlans).values(plan);
    expect(await projectDevices(db, reader, projectId)).toEqual([]);
  });

  it('imports only current locked rack network assignments, leaving spares and partial lines for manual selection', async () => {
    const { projectId, job } = await fixture();
    const [one, many, spare] = await db.insert(items).values([
      { projectId, itemName: 'Box', qtyRequired: 1 },
      { projectId, itemName: 'Screens', qtyRequired: 2 },
      { projectId, itemName: 'AVR', qtyRequired: 1 },
    ]).returning();
    const [p] = await db.insert(rack.projects).values({ coreProjectId: job, name: 'Rack', clientName: 'private', jobAddress: 'private' }).returning();
    const [r] = await db.insert(rack.projectRacks).values({ projectId: p.id, approvedVersion: 1 }).returning();
    const wiring = { panels: [{
      kind: 'network' as const, name: 'Switcher', deviceId: 'device', sourceKey: 'parent', layout: 'linear' as const,
      sockets: [one, many, spare].map((item, index) => ({
        number: index + 1, label: 'private', sourceKey: item.id + ':0', reserved: item === spare,
      })), budgetW: 0, usedW: 0,
    }], warnings: [] };
    const actor = await createUser({ email: 'a@example.test', role: 'admin' });
    await db.insert(rack.rackVersions).values({
      rackId: r.id, version: 1, doc: {}, deviceSnapshots: {}, totals: {}, findings: [],
      unverifiedDraft: false, actorId: actor.id, actorEmail: actor.email, wiring,
    });
    const devices = await projectDevices(db, reader, projectId);
    expect(devices.find(d => d.id === one.id)?.suggestions).toEqual(cat6);
    expect(devices.filter(d => d.id !== one.id).every(d => !d.suggestions.length)).toBe(true);
    expect(JSON.stringify(devices)).not.toContain('private');
    expect((await projectDevices(db, basic, projectId)).every(d => !d.suggestions.length)).toBe(true);
    await db.update(rack.projectRacks).set({ currentVersion: 2 }).where(eq(rack.projectRacks.id, r.id));
    expect((await projectDevices(db, reader, projectId)).every(d => !d.suggestions.length)).toBe(true);
  });

  it('uses the exact accepted network line and ignores stale assignments', async () => {
    const { projectId, job } = await fixture();
    const [box] = await db.insert(items).values({ projectId, itemName: 'Controller', modelPartSku: 'C4-CORE1', qtyRequired: 1 }).returning();
    const lines = [
      { id: 'switch', sku: 'USW-Pro-Max-24-PoE', name: 'Switch', quantity: 1, kind: 'equipment' },
      { id: 'box', sku: 'C4-CORE1', name: 'Controller', quantity: 1, kind: 'equipment' },
    ] as QuoteLine[];
    const signed = JSON.stringify({ lines });
    const plan = fromQuote(lines);
    const result = calculateNetwork(plan);
    expect(result.status).toBe('pass');
    await db.execute(sql`insert into proposals.tenants(id,name,company,created_at,updated_at) values ('protech','Test','{}','now','now')`);
    await db.execute(sql`insert into proposals.clients(id,tenant_id,name,rev,created_at,updated_at) values ('c','protech','Test',1,'now','now')`);
    await db.execute(sql`insert into proposals.opportunities(id,tenant_id,client_id,name,stage,rev,created_at,updated_at)
      values ('o','protech','c','Test','won',1,'now','now')`);
    await db.execute(sql`insert into proposals.quotes(id,tenant_id,opportunity_id,number,version,status,expires_on,content,rev,created_at,updated_at)
      values ('q','protech','o','Q',1,'accepted','',${signed},1,'now','now')`);
    await db.execute(sql`insert into proposals.projects(id,tenant_id,number,name,client_id,opportunity_id,quote_id,status,accepted,bom,
      contract_cents,base_contract_cents,payment_schedule,contract_quote,rev,core_project_id,created_at,updated_at)
      values ('p','protech','P','Test','c','o','q','planning','{}','[]',41200,41200,'[]',${signed},1,${job},'now','now')`);
    await db.execute(sql`insert into proposals.job_handoffs(project_id,tenant_id,quote_id,core_project_id,materials_project_id,created_at)
      values ('p','protech','q',${job},${projectId},'now')`);
    await db.execute(sql`insert into core.engineering_material_links(quote_id,line_id,item_id) values ('q','box',${box.id})`);
    await db.execute(sql`insert into core.network_plans(quote_id,revision,basis,plan,result,applied)
      values ('q',1,${digest(plan)},${JSON.stringify(plan)},${JSON.stringify(result)},true)`);
    const read = async (principal = reader) => (await projectDevices(db, principal, projectId))[0];
    expect(await read()).toMatchObject({ suggestions: cat6, reason: expect.stringContaining('Copper link') });
    expect((await read(basic)).suggestions).toEqual([]);
    await db.execute(sql`update core.network_plans set stale=true where quote_id='q'`);
    expect((await read()).suggestions).toEqual([]);
  });
});
