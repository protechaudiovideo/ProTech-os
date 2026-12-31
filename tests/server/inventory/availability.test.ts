// SPN-060..062: stock can't be promised twice (the "Sanus mount" bug). A job line set to "Inventory" promises
// stock that has not moved yet; search and the availability endpoint subtract it, and stock already in a
// project folder counts as reserved, never as available.
import { beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { folders, items, locations } from '@shared/schema/inventory';
import * as P from '@shared/schema/projects';
import { db } from '../../../server/inventory/db';
import { allocatePromises, openInventoryPromises } from '../../../server/inventory/availability';
import { botUser, inventoryApi, resetInventory, tool } from './support';

async function place(locationName: string, folderName: string) {
  let [loc] = await db.select().from(locations).where(eq(locations.name, locationName));
  if (!loc) [loc] = await db.insert(locations).values({ name: locationName }).returning();
  const [folder] = await db.insert(folders).values({ locationId: loc!.id, name: folderName }).returning();
  return folder!;
}

async function jobLine(projectName: string, itemName: string, qty: number, status = 'Inventory', extra: Partial<typeof P.items.$inferInsert> = {}) {
  const [project] = await db.insert(P.projects).values({ name: projectName }).returning();
  const [line] = await db.insert(P.items).values({ projectId: project!.id, itemName, qtyRequired: qty, lastUpdatedStatus1: status, ...extra }).returning();
  return line!;
}

beforeEach(async () => {
  await resetInventory();
});

describe('Inventory availability counts reservations everywhere', () => {
  it('subtracts units promised to jobs, counts project-folder stock as reserved, and never goes below zero', async () => {
    const { token } = await botUser('technician', 'Remy');
    const shelf = await place('Warehouse', 'Mounts');
    const [mount] = await db.insert(items).values({ folderId: shelf.id, name: 'Sanus VLT7', category: 'equipment', quantity: 2 }).returning();
    const smith = await place('Projects', 'Smith kitchen');
    await db.insert(items).values({ folderId: smith.id, name: 'Sanus VLT7', category: 'equipment', quantity: 1, originFolderId: shelf.id, sourceItemId: 'moved-line' });

    // Before any promise: 2 free on the shelf, 1 already in Smith's folder.
    let avail = await tool(token, 'check_availability', { query: { q: 'sanus' } });
    expect(avail[0]).toMatchObject({ name: 'Sanus VLT7', onHand: 2, inProjectFolders: 1, promised: 0, available: 2 });

    // Emil's job promises one from stock ("Inventory" status): only one is left for anyone else.
    await jobLine('Emil theater', 'Sanus VLT7', 1);
    avail = await tool(token, 'check_availability', { query: { q: 'sanus' } });
    expect(avail[0]).toMatchObject({ onHand: 2, promised: 1, available: 1, promisedTo: [{ projectName: 'Emil theater', quantity: 1 }] });

    const search = (await inventoryApi(token).get('/api/items/search?q=sanus')).body as Array<{ id: string; availableQuantity: number; promisedQuantity: number; isReserved: boolean }>;
    expect(search.find((r) => r.id === mount!.id)).toMatchObject({ availableQuantity: 1, promisedQuantity: 1, isReserved: false });
    expect(search.find((r) => r.isReserved)).toMatchObject({ availableQuantity: 0 });

    // Olivia's job promises two more: nothing is free, and it never shows a negative number.
    await jobLine('Olivia whole home', 'Sanus VLT7', 2);
    avail = await tool(token, 'check_availability', { query: { q: 'sanus' } });
    expect(avail[0]).toMatchObject({ promised: 2, available: 0 });
  });

  it('ignores lines that moved stock into a project folder, were deducted, or are not in the Inventory status', async () => {
    const { token } = await botUser('viewer', 'Viewer bot');
    const shelf = await place('Warehouse', 'Network');
    await db.insert(items).values({ folderId: shelf.id, name: 'U7 Pro', category: 'device', quantity: 3, barcode: 'U7-PRO' });
    const moved = await jobLine('Moved job', 'U7 Pro', 1);
    const proj = await place('Projects', 'Moved job');
    await db.insert(items).values({ folderId: proj.id, name: 'U7 Pro', category: 'device', quantity: 1, sourceItemId: moved.id });
    await jobLine('Ordered job', 'U7 Pro', 2, 'Ordered');
    await jobLine('By part number', 'UniFi access point', 1, 'Inventory', { modelPartSku: 'U7-PRO' });
    const avail = await tool(token, 'check_availability', { query: { q: 'u7' } });
    expect(avail[0]).toMatchObject({ onHand: 3, inProjectFolders: 1, promised: 1, available: 2, promisedTo: [{ projectName: 'By part number', quantity: 1 }] });
  });

  it('keeps installed lines off the pull list while protecting unresolved stock', async () => {
    const installed = await jobLine('Den', 'Panel', 1, 'Inventory', { installed: 'Yes' });
    await jobLine('Study', 'Panel', 2, 'Inventory', { qtyInstalled: 2 });
    const open = await jobLine('Hall', 'Panel', 3, 'Inventory', { qtyInstalled: 1 });
    expect(await openInventoryPromises(db, {})).toEqual([
      expect.objectContaining({ projectItemId: open.id, quantity: 2 }),
    ]);
    expect(await openInventoryPromises(db)).toContainEqual(
      expect.objectContaining({ projectItemId: installed.id, quantity: 1 }),
    );
  });

  it('protects room holds and explicit shelf links before allocating a legacy name or model', () => {
    const rows = [
      { id: 'held', name: 'Plate', quantity: 1, barcode: 'W' },
      { id: 'linked', name: 'Plate', quantity: 1, barcode: 'W' },
      { id: 'wall', name: 'Plate', quantity: 1, barcode: 'W' },
      { id: 'other', name: 'Plate', quantity: 1, barcode: 'R' },
    ];
    const line = (id: string, linkedItemId: string | null, sku: string | null) =>
      ({ projectItemId: id, projectId: id, projectName: id, itemName: 'Plate', quantity: 1, linkedItemId, sku });
    const credits = new Map<string, Map<string, number>>();
    const out = allocatePromises(rows, [
      line('', 'held', null), line('name', null, null), line('model', null, 'w'), line('link', 'linked', null),
    ], credits);
    expect(out.size).toBe(4);
    expect(credits.has('')).toBe(false);
    expect(credits.get('link')?.get('linked')).toBe(1);
    expect(credits.get('model')?.get('wall')).toBe(1);
    expect(credits.get('name')?.get('other')).toBe(1);
    // Preserve an old hold even if a shelf has no verified model yet.
    expect(allocatePromises([rows[3]!], [line('legacy', null, 'unknown')]).get('other')?.promisedQuantity).toBe(1);
  });

  it('counts promised warehouse units when a shelf label or model has extra whitespace', async () => {
    const { token } = await botUser('viewer', 'Warehouse viewer');
    const shelf = await place('Warehouse', 'Panels');
    await db.insert(items).values([
      { folderId: shelf.id, name: '  Wall    plate  ', category: 'equipment', quantity: 1 },
      { folderId: shelf.id, name: 'Panel', category: 'equipment', quantity: 2, barcode: '  PR  23  ' },
    ]);
    await jobLine('Den', 'Wall plate', 1);
    await jobLine('Garage', 'Other item', 1, 'Inventory', { modelPartSku: 'PR 23' });
    for (const q of ['Wall', 'Panel']) {
      const avail = await tool(token, 'check_availability', { query: { q } });
      expect(avail[0]).toMatchObject({ promised: 1, available: q === 'Panel' ? 1 : 0 });
    }
  });

  it('a line linked to one stock item takes from that item only', async () => {
    const a = { id: 'a', name: 'Mount', quantity: 1, locationName: 'Van' };
    const b = { id: 'b', name: 'Mount', quantity: 5, locationName: 'Warehouse' };
    const promises = [{ projectItemId: 'l1', projectId: 'p', projectName: 'Job', itemName: 'Mount', quantity: 2, linkedItemId: 'b', sku: null }];
    const out = allocatePromises([a, b], promises);
    expect(out.get('a')).toBeUndefined();
    expect(out.get('b')).toMatchObject({ promisedQuantity: 2 });
    // Unlinked: fills rows in order.
    const greedy = allocatePromises([a, b], [{ ...promises[0]!, linkedItemId: null }]);
    expect(greedy.get('a')?.promisedQuantity).toBe(1);
    expect(greedy.get('b')?.promisedQuantity).toBe(1);
  });
});
