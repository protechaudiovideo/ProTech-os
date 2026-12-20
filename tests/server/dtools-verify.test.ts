import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { customers, files, projects } from '@shared/schema';
import { db, resetDb } from './helpers';
import { dtools } from '../../server/integrations/dtools';
import { sha256 } from '../../server/lib/crypto';
import { verifyCoverage, verifyInput } from '../../server/money/dtools-verify';
import { setStorage } from '../../server/platform/files';

const body = Buffer.from('proof');
const get = vi.fn(async (_key: string): Promise<Buffer | null> => body);
const put = vi.fn();
const remove = vi.fn();
const a = '00000000-0000-0000-0000-000000000001';
const b = '00000000-0000-0000-0000-000000000002';

beforeEach(async () => {
  await resetDb();
  setStorage({ kind: 'local', get, put, delete: remove });
});
afterEach(() => {
  setStorage(undefined);
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

async function insertFile(source: string) {
  const [row] = await db
    .insert(files)
    .values({
      module: 'proposals-history',
      entity: 'dtools-file',
      entityId: source,
      storageKey: 'proposals-history/' + source,
      contentType: 'application/octet-stream',
      filename: 'private',
      size: body.length,
      sha256: sha256(body),
    })
    .returning();
  await db.execute(sql`insert into proposals.dt_history_files(source_id,name,file_id,attempted)
   values(${source},'private',${row.id},true)`);
  await db.execute(sql`insert into proposals.dt_history_links values('project','p',${source})`);
}

describe('Historical D-Tools readback', () => {
  it('checks the actual bytes in order, including equal-length corruption, storage errors and absent objects', async () => {
    await db.execute(
      sql`insert into proposals.dt_history(kind,source_id,payload,published) values('project','p','sealed',true)`,
    );
    await insertFile(b);
    await insertFile(a);
    expect(await verifyCoverage(db, { kind: 'files', limit: 1 })).toMatchObject({
      checked: 1,
      matched: 1,
      total: 2,
      nextOffset: 1,
      bytes: 5,
      exceptions: [],
    });
    expect(get).toHaveBeenCalledWith('proposals-history/' + a);
    get.mockResolvedValueOnce(Buffer.from('wrong'));
    expect(await verifyCoverage(db, { kind: 'files', offset: 1 })).toMatchObject({
      matched: 0,
      bytes: 0,
      nextOffset: null,
      exceptions: [{ id: b, issue: 'invalidBytes' }],
    });
    get.mockRejectedValueOnce(new Error('private secret')).mockResolvedValueOnce(null);
    const missing = await verifyCoverage(db, { kind: 'files' });
    expect(missing.exceptions).toEqual([
      { id: a, issue: 'storageReadFailed' },
      { id: b, issue: 'missingObject' },
    ]);
    expect(JSON.stringify(missing)).not.toContain('private');
    expect(put).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
  });
  it('rejects unpublished records before reading any bytes', async () => {
    await db.execute(sql`insert into proposals.dt_history(kind,source_id) values('project','p')`);
    await insertFile(a);
    expect((await verifyCoverage(db, { kind: 'files' })).exceptions).toEqual([{ id: a, issue: 'invalidFileLink' }]);
    expect(get).not.toHaveBeenCalled();
  });
  it('compares directories by source ID instead of count and fails closed for an incomplete page', async () => {
    await db.insert(projects).values([
      { name: 'private', dtoolsId: 'a' },
      { name: 'private', dtoolsId: 'c' },
    ]);
    const list = vi.spyOn(dtools, 'projects').mockResolvedValue({ items: [{ id: 'a' }, { id: 'b' }], total: 2 });
    expect(await verifyCoverage(db, { kind: 'projects' })).toMatchObject({
      sourceCount: 2,
      localCount: 2,
      matched: 1,
      exceptions: [
        { id: 'b', issue: 'missingInOS' },
        { id: 'c', issue: 'onlyInOS' },
      ],
    });
    list.mockResolvedValueOnce({ items: [{ id: 'a' }], total: 2 });
    await expect(verifyCoverage(db, { kind: 'projects' })).rejects.toThrow('could not be verified');
    list.mockResolvedValueOnce({ items: [{ id: 'b' }, { id: 'b' }], total: 2 });
    await expect(verifyCoverage(db, { kind: 'projects' })).rejects.toThrow('could not be verified');
    await db.insert(customers).values({ displayName: 'private', dtoolsId: 'client' });
    vi.spyOn(dtools, 'clients').mockResolvedValue({ items: [{ id: 'client' }], total: 1 });
    expect((await verifyCoverage(db, { kind: 'clients' })).matched).toBe(1);
  });
  it('unions child IDs across detail and list, reports missing links and sanitizes failures', async () => {
    await db.execute(sql`insert into proposals.dt_history(kind,source_id,parent_id,payload,published)
    values ('opportunity','a',null,'sealed',true),('opportunity','b',null,'sealed',true),
    ('quote','q','a','sealed',true),('project','p',null,'sealed',true),('change','co','p','sealed',true)`);
    vi.spyOn(dtools, 'opportunity')
      .mockResolvedValueOnce({ id: 'a', quoteIds: ['q', 'old'] })
      .mockRejectedValueOnce(new Error('secret'));
    vi.spyOn(dtools, 'quotes').mockResolvedValue([{ id: 'q' }, { id: 'new' }]);
    const r = await verifyCoverage(db, { kind: 'quotes', limit: 1 });
    expect(r).toMatchObject({ sourceCount: 3, localCount: 1, checked: 1, matched: 0, nextOffset: 1 });
    expect(r.exceptions.map((e) => e.id).sort()).toEqual(['new', 'old', 'q']);
    expect((await verifyCoverage(db, { kind: 'quotes', offset: 1 })).exceptions).toEqual([
      { id: 'b', issue: 'sourceReadFailed' },
    ]);
    vi.spyOn(dtools, 'project').mockResolvedValue({ id: 'p', changeOrderIds: ['co'] });
    vi.spyOn(dtools, 'changeOrders').mockResolvedValue([{ id: 'co' }]);
    expect(await verifyCoverage(db, { kind: 'changes' })).toMatchObject({
      matched: 1,
      sourceCount: 1,
      localCount: 1,
      exceptions: [],
    });
  });
  it('rejects caller-selected IDs, URLs and large batches', () => {
    for (const input of [{ url: 'https://example.invalid' }, { limit: 11 }, { id: 'other' }, { offset: -1 }]) {
      expect(verifyInput.safeParse({ kind: 'files', ...input }).success).toBe(false);
    }
  });
});
