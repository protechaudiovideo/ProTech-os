import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { companycamProjects, companycamRuns, companycamPhotos } from '@shared/schema';
import { resetEnvCache } from '../../server/env';
import { setCompanyCamFetch } from '../../server/datamove/companycam/client';
import { createUser, db, loggedIn, resetDb } from './helpers';

const path = '/api/admin/datamove/companycam/source-counts';
const requests: string[] = [];
beforeEach(async () => {
  await resetDb();
  vi.stubEnv('COMPANYCAM_ACCESS_TOKEN', 'private-test-token');
  resetEnvCache();
  await createUser({ email: 'admin@example.invalid', role: 'admin' });
  requests.length = 0;
  setCompanyCamFetch(async (url, init) => {
    expect(init?.method).toBe('GET');
    requests.push(url);
    const page = Number(new URL(url).searchParams.get('page'));
    const count = page <= 5 ? 100 : 2;
    return Response.json(Array.from({ length: count }, (_, i) => ({
      id: 'private-photo-' + page + '-' + i, status: i === 0 ? 'deleted' : 'active',
    })));
  });
});
afterEach(() => { setCompanyCamFetch(null); vi.unstubAllEnvs(); resetEnvCache(); });

it('counts paginated live metadata including archived unresolved projects without copying or disclosing identifiers', async () => {
  const admin = await loggedIn('admin@example.invalid');
  const rows = await db.insert(companycamProjects).values([
    { ccId: 'private-matched', decision: 'matched' },
    { ccId: 'private-unresolved', archived: true, name: 'private-name' },
    { ccId: 'private-skipped', decision: 'skipped' },
  ]).returning();
  const first = await admin.get(path).query({ view: 'unresolved' }).expect(200);
  expect(first.body).toMatchObject({ scope: 'ledger-projects-only', archived: true, ledgerProjectId: rows[1]!.id,
    pages: 5, sourcePhotos: 495, complete: false, next: { after: 0, page: 6, view: 'unresolved' } });
  expect(first.text).not.toContain('private-');
  const last = await admin.get(path).query(first.body.next).expect(200);
  expect(last.body).toMatchObject({ sourcePhotos: 1, complete: true, next: null });
  expect(requests).toHaveLength(6);
  expect(requests.every(url => url.includes('/projects/private-unresolved/photos?'))).toBe(true);
  const all = await admin.get(path).query({ page: 6 }).expect(200);
  expect(all.body.next).toEqual({ view: 'all', after: rows[0]!.id, page: 1 });
  const skipped = await admin.get(path).query({ view: 'skipped', page: 6 }).expect(200);
  expect(skipped.body.ledgerProjectId).toBe(rows[2]!.id);
  expect(await db.select().from(companycamRuns)).toHaveLength(0);
  expect(await db.select().from(companycamPhotos)).toHaveLength(0);
  expect(await db.select().from(companycamProjects)).toEqual(rows);
});

it('enforces session admin access and fails closed on invalid pages or malformed responses', async () => {
  await createUser({ email: 'field@example.invalid', role: 'project_manager' });
  await (await loggedIn('field@example.invalid')).get(path).expect(403);
  const admin = await loggedIn('admin@example.invalid');
  await admin.get(path).query({ page: 0 }).expect(400);
  expect(requests).toHaveLength(0);
  await db.insert(companycamProjects).values({ ccId: 'private-project' });
  setCompanyCamFetch(async () => Response.json({ error: 'private' }));
  const failed = await admin.get(path).expect(502);
  expect(failed.body).toEqual({ scope: 'ledger-projects-only', error: 'source_unavailable' });
});
