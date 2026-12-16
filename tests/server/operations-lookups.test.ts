import type { Request } from 'express';
import { beforeEach, expect, it } from 'vitest';
import { z } from 'zod';
import { folders, items, locations } from '@shared/schema/inventory';
import { projects, items as lines } from '@shared/schema/projects';
import { packages, users as owners } from '@shared/schema/protrack';
import type { Principal } from '../../server/access/permissions';
import { visibleTools } from '../../server/platform/mcp';
import { db, resetDb } from './helpers';
import '../../server/platform/operations-lookups';

const principal: Principal = {
  userId: 'reader', email: 'reader@example.test', name: 'Reader', roleId: 'viewer', roleName: 'Viewer',
  access: { projects: 'view', inventory: 'view', protrack: 'view' }, via: 'token', scopes: ['operations:read'], isAdmin: false,
};
const ctx = { principal, db, req: {} as Request };
const tools = visibleTools(principal);
const run = (name: string, input: Record<string, string>) => {
  const tool = tools.find(t => t.name === name)!;
  return tool.handler(z.object(tool.input).parse(input), ctx);
};
const stock = (productName: string) => run('inventory_stock_status', { productName });
const delivery = (trackingNumber: string) => run('protrack_delivery_status', { trackingNumber });
const readiness = (input: Record<string, string>) => run('projects_readiness_status', input);

beforeEach(async () => { await resetDb(); });

it('reads inbound delivery dates without disclosing the package, recipient, tracking number or owner', async () => {
  const date = new Date('2026-04-18T12:00:00Z');
  await db.insert(owners).values({ id: 'owner' });
  await db.insert(packages).values([
    { userId: 'owner', trackingNumber: 'Box-123', carrier: 'ups', status: 'delivered', actualDelivery: date, lastUpdated: date,
      deliveryLocation: 'Private home', poNumber: 'Private job', name: 'Private product', emailSubject: 'Private email' },
    { userId: 'owner', trackingNumber: 'Return-123', carrier: 'fedex', isReturn: true },
  ]);
  expect(await delivery(' box-123 ')).toEqual({
    result: 'found', status: 'delivered', carrier: 'ups', actualDelivery: date.toISOString(),
    estimatedDelivery: null, lastUpdated: date.toISOString(),
  });
  expect(await delivery('Return-123')).toEqual({ result: 'missing' });
  expect(await delivery('box')).toEqual({ result: 'missing' });
  await db.insert(packages).values({ userId: 'owner', trackingNumber: 'BOX-123', carrier: 'other' });
  expect(await delivery('box-123')).toEqual({ result: 'ambiguous' });
  expect(await db.select().from(owners)).toHaveLength(1);
});

it('counts the same lines as Projects and keeps all free text, costs, contact and WiFi fields out', async () => {
  await db.insert(projects).values({ id: 'job-1', name: 'Exact Job', projectDate: '2026-04-18', notes: 'private',
    clientEmail: 'contact@example.test', wifiCurrentPassword: 'synthetic', scopeOfWork: 'hidden' });
  await db.insert(lines).values([
    { projectId: 'job-1', qtyRequired: 1, inBinReady: 'Yes', installed: 'Yes', costPerUnit: '215.99' },
    { projectId: 'job-1', qtyRequired: 2, inBinReady: 'No' },
    { projectId: 'job-1', qtyRequired: 1, lastUpdatedStatus1: 'Returned' },
    { projectId: 'job-1', qtyRequired: 0 },
  ]);
  const expected = { result: 'found', status: 'Active', projectDate: '2026-04-18', totalItems: 2, readyItems: 1, installedItems: 1, missingItems: 1 };
  expect(await readiness({ projectName: ' exact JOB ' })).toEqual(expected);
  expect(await readiness({ projectName: '%' })).toEqual({ result: 'missing' });
  await db.insert(projects).values({ name: 'exact job' });
  expect(await readiness({ projectName: 'exact job' })).toEqual({ result: 'ambiguous' });
  expect(await readiness({ projectId: 'job-1' })).toEqual(expected);
  expect(await readiness({ projectId: 'job-1', projectName: 'Exact Job' })).toEqual({ result: 'invalid' });
  expect(await readiness({})).toEqual({ result: 'invalid' });
});

it('reports exact stock across folders minus promises, excluding reserved units and refusing ambiguous or uncounted stock', async () => {
  await db.insert(locations).values([{ id: 'warehouse', name: 'Warehouse' }, { id: 'reserved', name: 'Projects' }]);
  await db.insert(folders).values([
    { id: 'f1', locationId: 'warehouse', name: 'Stock' },
    { id: 'f2', locationId: 'reserved', name: 'Private job' },
  ]);
  const base = { folderId: 'f1', category: 'equipment' as const, name: 'Switch', quantity: 4, cost: '20', salePrice: '50' };
  await db.insert(items).values([
    { ...base, quantity: 2, barcode: 'ABC' }, base, { ...base, folderId: 'f2', quantity: 1 },
    { ...base, name: 'Switch XL', quantity: 23 }, { ...base, name: 'Tape', category: 'consumable', quantity: null },
  ]);
  await db.insert(projects).values({ id: 'job', name: 'Second private job' });
  await db.insert(lines).values({ projectId: 'job', itemName: 'Switch', qtyRequired: 3, lastUpdatedStatus1: 'Inventory' });
  expect(await stock('switch')).toEqual({ result: 'found', onHand: 6, inProjectFolders: 1, promised: 3, available: 3 });
  expect(await stock('Sw%')).toEqual({ result: 'missing' });
  expect(await stock('Tape')).toEqual({ result: 'unavailable' });
  await db.insert(items).values({ ...base, barcode: 'XYZ' });
  expect(await stock('Switch')).toEqual({ result: 'ambiguous' });
});

it('enforces module view and substitutes a fixed response for database errors', async () => {
  const tool = tools.find(t => t.name === 'projects_readiness_status')!;
  const input = { projectId: 'job' };
  await expect(tool.handler(input, { ...ctx, principal: { ...principal, access: {} } })).rejects.toMatchObject({ status: 403 });
  const offline = { execute() { throw new Error('sensitive details'); } } as unknown as typeof db;
  expect(await tool.handler(input, { ...ctx, db: offline })).toEqual({ result: 'unavailable' });
});
