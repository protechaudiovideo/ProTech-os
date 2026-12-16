import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { sql } from 'drizzle-orm';
import { inventoryParity } from '../../../server/datamove/inventory-parity';
import { db, resetDb } from '../helpers';
import { copyApp } from './run-helpers';
import { createSourceDb, dropSourceDb, onSource } from './source-db';

let inventory: string;
let projects: string;
const keys = [
  'locations', 'folders', 'folder_groups', 'folder_sections', 'items', 'quantities', 'assignments', 'reorder', 'outbox',
  'project_inventory_deductions', 'project_item_inventory_links', 'project_deduction_flags', 'promises',
];

beforeAll(async () => {
  inventory = await createSourceDb('parity_inventory', ['inventory-schema.sql', 'inventory-seed.sql']);
  projects = await createSourceDb('parity_projects', ['projects-schema.sql', 'projects-seed.sql']);
  // An active project line with a stock link but no physical reservation or applied deduction.
  await onSource(projects, async client => {
    await client.query(`update public.items set last_updated_status_1 = 'Inventory'
      where id = 'c0000000-0000-4000-8000-000000000005'`);
  });
});
beforeEach(async () => {
  await resetDb();
  vi.stubEnv('SRC_INVENTORY_DATABASE_URL', inventory);
  vi.stubEnv('SRC_PROJECTS_DATABASE_URL', projects);
});
afterEach(() => vi.unstubAllEnvs());
afterAll(async () => {
  await dropSourceDb('parity_inventory');
  await dropSourceDb('parity_projects');
});

it('matches independently computed groups after copying the two fictional source schemas', async () => {
  await copyApp('projects');
  await copyApp('inventory');
  const legacy = await inventoryParity(db, 'legacy');
  expect(legacy.groups.map(g => g.key).sort()).toEqual([...keys].sort());
  expect(legacy.groups.find(g => g.key === 'items')?.rows).toBe(6);
  expect(legacy.groups.find(g => g.key === 'promises')?.rows).toBeGreaterThan(0);
  for (const group of legacy.groups) expect(group.digest.length).toBeGreaterThan(0);
  expect(JSON.stringify(legacy)).not.toMatch(/Sonos|25000000-0000|fixture-|postgres:|@protech/i);

  // OS checks must work without access to either legacy connection.
  vi.stubEnv('SRC_INVENTORY_DATABASE_URL', '');
  vi.stubEnv('SRC_PROJECTS_DATABASE_URL', '');
  const local = await inventoryParity(db, 'os');
  for (const group of legacy.groups) {
    expect(local.groups.find(g => g.key === group.key), group.key).toMatchObject({
      rows: group.rows, digest: group.digest,
    });
  }

  expect(local.items.map(i=>i.fingerprint)).toEqual(legacy.items.map(i=>i.fingerprint));
  expect(local.items.length).toBe(6);
  for(const item of local.items) expect(item.fingerprint).toMatch(/^[a-f0-9]{120}$/);

  // Keep the row counts and original timestamps. A count-only comparison would miss all three.
  await db.execute(sql`
    update inventory.items set quantity = quantity + 1 where id = '25000000-0000-4000-8000-000000000001';
    update inventory.folders set name = 'Renamed shelf' where id = '22000000-0000-4000-8000-000000000002';
    update projects.items set qty_required = 13 where id = 'c0000000-0000-4000-8000-000000000005'
  `);
  const edited = await inventoryParity(db, 'os');
  const moved = edited.items.filter((item,i)=>local.items[i].fingerprint!==item.fingerprint);
  expect(moved).toHaveLength(1);
  expect(local.items.find(i=>i.fingerprint.slice(0,24)===moved[0].fingerprint.slice(0,24))?.fingerprint.slice(0,48)).toBe(moved[0].fingerprint.slice(0,48));
  for (const key of ['quantities', 'folders', 'promises']) {
    const before = local.groups.find(g => g.key === key)!;
    const after = edited.groups.find(g => g.key === key)!;
    expect(after.rows, key).toBe(before.rows);
    expect(after.digest, key).not.toBe(before.digest);
  }
  expect(edited.groups.find(g => g.key === 'locations')?.digest)
    .toBe(local.groups.find(g => g.key === 'locations')?.digest);
});

it.each(['SRC_INVENTORY_DATABASE_URL', 'SRC_PROJECTS_DATABASE_URL'])('fails closed without %s', async name => {
  vi.stubEnv(name, '');
  await expect(inventoryParity(db, 'legacy')).rejects.toThrow();
});
