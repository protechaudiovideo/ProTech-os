import { randomBytes, randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enrichProject, syncFiles } from '../../server/dtools/extras';
import { resetEnvCache } from '../../server/env';
import { dtools } from '../../server/integrations/dtools';
import { seal } from '../../server/lib/seal';
import { setStorage } from '../../server/platform/files';
import { db, resetDb } from './helpers';

const pdf = Buffer.from('%PDF-1.4\n%Fixture\n%%EOF\n');
const doc = { id: randomUUID(), name: 'Room.pdf?sig=private', url: 'https://files.d-tools.com/example.pdf?sig=private' };
const retrieve = vi.fn(async () => new Response(pdf, { headers: { 'content-type': 'application/pdf' } }));
const read = vi.fn(async (id: string) => ({ ...doc, id }));
const bytes = new Map<string, Buffer>();

beforeEach(async () => {
  await resetDb();
  vi.stubEnv('DATA_ENCRYPTION_KEY', randomBytes(32).toString('base64'));
  resetEnvCache();
  vi.spyOn(dtools, 'file').mockImplementation(read.mockClear());
  vi.stubGlobal('fetch', retrieve.mockClear());
  bytes.clear();
  setStorage({
    kind: 'local',
    async get(key) { return bytes.get(key) ?? null; },
    async put(key, content) { bytes.set(key, content); },
    async delete(key) { bytes.delete(key); },
  });
});

afterEach(() => {
  setStorage(undefined);
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  resetEnvCache();
});

describe('D-Tools time and purchase order reconciliation', () => {
  it('keeps time and products on the assigned projects and reads the sealed directory only once per run', async () => {
    const mixed = { id: 'po1', number: 'PO-100', supplier: 'Supplier', total: 500,
      products: [{ projectId: 'a', quantity: 1 }, { projectId: 'b', quantity: 2 }, { quantity: 3 }] };
    const rows = [
      { kind: 'time', source_id: 't1', sealed: seal({ projectId: 'b', hoursWorkedInMinutes: 32 }) },
      { kind: 'time', source_id: 't2', sealed: seal({ hoursWorkedInMinutes: 5 }) },
      { kind: 'order', source_id: 'po1', sealed: seal(mixed) },
      { kind: 'order', source_id: 'po2', sealed: seal({ id: 'po2', products: [{ quantity: 7 }] }) },
    ];
    await db.execute(sql`insert into core.dt_sync_runs (id,actor,status) values(1,'test','complete'),(2,'test','running')`);
    for (const row of rows) {
      await db.execute(sql`insert into core.dt_sync_records(kind,source_id,run_id,sealed,digest,outcome)
        values(${row.kind},${row.source_id},1,${row.sealed},'test','created')`);
    }
    const execute = vi.spyOn(db, 'execute');
    const a = { id: 'a' };
    const b = { id: 'b' };
    await Promise.all([enrichProject(db, 1, a), enrichProject(db, 1, b)]);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(a).toEqual({ id: 'a', timeEntries: [], purchaseOrders: [
      { id: 'po1', number: 'PO-100', supplier: 'Supplier', products: [mixed.products[0]] },
    ] });
    expect(b).toEqual({ id: 'b', timeEntries: [{ projectId: 'b', hoursWorkedInMinutes: 32 }], purchaseOrders: [
      { id: 'po1', number: 'PO-100', supplier: 'Supplier', products: [mixed.products[1]] },
    ] });
    await enrichProject(db, 2, b, { orders: false, time: true });
    expect(execute).toHaveBeenCalledTimes(2);
    expect(b).toMatchObject({ timeEntries: [], purchaseOrders: [{ id: 'po1', products: [mixed.products[1]] }] });
  });

  it('refuses inconsistent order IDs, preserves the previous data and can retry', async () => {
    await db.execute(sql`insert into core.dt_sync_runs (id,actor) values(3,'test')`);
    await db.execute(sql`insert into core.dt_sync_records(kind,source_id,run_id,sealed,digest,outcome)
      values('order','po1',3,${seal({id:'other'})},'test','updated')`);
    const raw = { id: 'a', purchaseOrders: [{ id: 'po0' }] };
    await expect(enrichProject(db, 3, raw)).rejects.toThrow(/Invalid D-Tools order/);
    expect(raw.purchaseOrders).toEqual([{ id: 'po0' }]);
    await db.execute(sql`delete from core.dt_sync_records where run_id=3`);
    await enrichProject(db, 3, raw);
    expect(raw.purchaseOrders).toEqual([]);
  });
});

describe('D-Tools attachment sync', () => {
  it('links nested files and plan views once per record and reuses a verified asset across runs and owners', async () => {
    const a = { id: 'project1', files: [doc], items: [{ planViews: [doc] }] };
    const b = { id: 'quote1', files: [doc] };
    await db.execute(sql`insert into proposals.dt_history(kind,source_id,payload,published)
      values('project',${a.id},${seal(a)},true),('quote',${b.id},${seal(b)},true)`);
    expect(await syncFiles(db, 'project', a)).toEqual({ created: 1, unchanged: 0, failed: 0 });
    expect(await syncFiles(db, 'project', a)).toEqual({ created: 0, unchanged: 1, failed: 0 });
    expect(await syncFiles(db, 'quote', b)).toEqual({ created: 0, unchanged: 1, failed: 0 });
    expect(read).toHaveBeenCalledTimes(1);
    expect(retrieve).toHaveBeenCalledTimes(1);
    expect(bytes.size).toBe(1);
    expect((await db.execute(sql`select * from proposals.dt_history_links`)).rows).toHaveLength(2);
    expect((await db.execute(sql`select name,file_id,attempted from proposals.dt_history_files`)).rows)
      .toEqual([{ name: 'Room.pdf', file_id: expect.any(String), attempted: true }]);
  });

  it('refuses unresolved owners and reports bad file references without leaking storage locations', async () => {
    const raw = { id: 'project1', files: [doc, { id: 'not-a-file' }] };
    expect(await syncFiles(db, 'project', raw)).toEqual({ created: 0, unchanged: 0, failed: 2 });
    await db.execute(sql`insert into proposals.dt_history(kind,source_id,payload,published)
      values('project',${raw.id},${seal({ id: raw.id, files: [] })},true)`);
    expect(await syncFiles(db, 'project', raw)).toEqual({ created: 0, unchanged: 0, failed: 2 });
    expect(read).not.toHaveBeenCalled();
    expect((await db.execute(sql`select * from proposals.dt_history_files`)).rows).toEqual([]);
  });

  it('retries unavailable private attachments and never stores signed source URLs in file names or errors', async () => {
    const raw = { id: 'c1', files: [doc] };
    await db.execute(sql`insert into proposals.dt_history(kind,source_id,payload,published)
      values('client',${raw.id},${seal(raw)},true)`);
    retrieve.mockRejectedValueOnce(new Error(doc.url));
    expect(await syncFiles(db, 'client', raw)).toEqual({ created: 0, unchanged: 0, failed: 1 });
    const row = (await db.execute(sql`select name,note,file_id,attempted from proposals.dt_history_files`)).rows[0];
    expect(row).toMatchObject({ name: 'Room.pdf', file_id: null, attempted: true });
    expect(JSON.stringify(row)).not.toContain('sig=');
    expect(await syncFiles(db, 'client', raw)).toEqual({ created: 1, unchanged: 0, failed: 0 });
    expect((await db.execute(sql`select note from proposals.dt_history_files`)).rows).toEqual([{ note: null }]);
  });
});
