// Ported from the Inventory app's server/integrations/reserved-items.test.ts (a tsx script with a check()
// counter): reserved project stock in search, page data, stats and MCP reads; move provenance (who, when,
// source, origin folder) through the API, MCP and UI; reserved-conflict flags and their hard lock on deduct,
// retry, link, sync and the legacy webhook; mount titles from exact tags only. Every original check is kept
// with the same meaning, except these, which no longer apply in ProTech OS:
//  - snapshotDev()/cleanupDevFixtures()/devTestBase() and "database: heliumdb" (the Replit dev DB and its
//    running dev server): the test database is reset, and requests go to ProTech OS (/api/inventory/...).
//  - The "--skip-existing" block: re-running project-deductions / project-deduction-restores as child tsx
//    processes (both are ported next to this file and run on their own), the app's OAuth and OAuth-resilience
//    and MCP smoke suites (the app's MCP server, tokens and OAuth are gone), and `npm run build` with
//    "Production bundle build succeeds without publishing" (not a test of this behavior).
//  - Report-only data (mountBaseline, generated-artifacts files, shared/schema.ts text search for the
//    source-item unique index): not checks. The public-schema "development schema changed unexpectedly"
//    fingerprint is kept over the `inventory` schema's columns and indexes.
//  - "Reserved link resolves to app page" fetched the link from the app's dev server and expected text/html.
//    ProTech OS's test app serves no client pages, so this checks the link is the client's
//    /location/:locationId/:folderId route (under /inventory) for the reserving project folder instead.
// The app's own sign-in, issueMcpToken() and /mcp are ProTech OS's: the suite's admin is a ProTech OS user with
// a bot token (the "api" audit source on /api/inventory, the "mcp" source through the inventory_* tools) and a
// signed-in session (the "ui" source). The legacy webhook and sync_project_item still read PROJECTS_API_KEY, so
// it is set to the in-process Projects key while this file runs and restored afterwards.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Router } from 'wouter';
import { eq, sql } from 'drizzle-orm';
import { ReservedItemRow } from '@/pages/inventory-app/components/inventory/reserved-item-row';
import { db } from '../../../server/inventory/db';
import { internalProjectsKey } from '../../../server/inventory/projects-key';
import { items, folders, locations, auditLogs, projectItemInventoryLinks as links, projectInventoryDeductions as ledger, projectDeductionFlags as flags } from '@shared/schema/inventory';
import { loggedIn } from '../helpers';
import { botUser, inventoryApi, pool, receiver, resetInventory, tool } from './support';

const savedProjectsKey = process.env.PROJECTS_API_KEY;
const run = `zz-reserved-${randomUUID()}`;
async function schemaFingerprint() {
  return (await pool.query(`SELECT md5(jsonb_build_object(
    'columns',(SELECT jsonb_agg(to_jsonb(c) ORDER BY table_name,ordinal_position) FROM information_schema.columns c WHERE table_schema='inventory'),
    'indexes',(SELECT jsonb_agg(to_jsonb(i) ORDER BY indexname) FROM pg_indexes i WHERE schemaname='inventory')
  )::text) AS digest`)).rows[0].digest as string;
}
let schemaBefore = '';
let token = '';
let user: { id: string; name: string; email: string };
let ui: Awaited<ReturnType<typeof loggedIn>>;

async function api(path: string, body?: object, method?: string) {
  const http = inventoryApi(token);
  const response = body === undefined ? await http.get(path) : method === 'PATCH' ? await http.patch(path, body) : await http.post(path, body);
  expect(response.status < 300, `${path} status ${response.status}: ${JSON.stringify(response.body)}`).toBe(true);
  return response.body;
}
async function uiApi(path: string, body: object, method = 'POST') {
  const at = `/api/inventory${path.replace(/^\/api/, '')}`;
  const response = method === 'PATCH' ? await ui.patch(at).send(body) : await ui.post(at).send(body);
  expect(response.status < 300, `UI session request ${path} succeeds: ${JSON.stringify(response.body)}`).toBe(true);
  return response.body;
}
async function deduct(projectItemId: string, projectName: string, extra: object = {}) {
  const response = await receiver('/api/integrations/projects/deduct', {
    eventId: `${projectItemId}-event`, projectItemId, projectName, projectId: run,
    itemName: 'ZZ TEST Reserved Widget', quantity: 1, fromStatus: 'Inventory', toStatus: 'Van',
    actorName: 'ZZ TEST Reserved Suite', ...extra,
  });
  expect(response.status, 'deduction returns 200').toBe(200);
  return response.json();
}
const mcp = (name: string, args: object) => tool(token, name, args);
async function webhook(body: object) {
  return receiver('/api/integrations/projects/webhook', body);
}
const qty = async (id: string) => (await db.select().from(items).where(eq(items.id, id)))[0]?.quantity;
async function addItem(folderId: string, name: string, quantity = 3, extra: object = {}) {
  return (await db.insert(items).values({ folderId, name, quantity, category: 'equipment', ...extra } as typeof items.$inferInsert).returning())[0]!;
}

type Folder = typeof folders.$inferSelect;
type Location = typeof locations.$inferSelect;
let warehouse: Location, projects: Location;
let stockFolder: Folder, projectFolder: Folder, otherFolder: Folder;
let warehouseItemId = '';
let reserved: any, reservedItem: typeof items.$inferSelect, sanus: typeof items.$inferSelect, unknownOrigin: typeof items.$inferSelect;

beforeAll(async () => {
  await resetInventory();
  process.env.PROJECTS_API_KEY = internalProjectsKey();
  schemaBefore = await schemaFingerprint();
  const made = await botUser('admin', 'ZZ TEST Reserved Suite', { password: run });
  token = made.token;
  user = made.user;
  // The app's seed has no Projects location; the Projects webhook creates it on first use. Make it here.
  await db.insert(locations).values({ name: 'Projects', type: 'warehouse', slug: 'projects', sortOrder: 999 });
});

afterAll(() => {
  if (savedProjectsKey === undefined) delete process.env.PROJECTS_API_KEY;
  else process.env.PROJECTS_API_KEY = savedProjectsKey;
});

describe('Reserved project stock (reserved-items)', () => {
  it('search, availability and the reserved sections of location pages', async () => {
    [warehouse] = (await db.select().from(locations).where(eq(locations.name, 'Warehouse')).limit(1)) as [Location];
    [projects] = (await db.select().from(locations).where(eq(locations.name, 'Projects')).limit(1)) as [Location];
    expect(!!warehouse && !!projects, 'Existing development locations are present and left unchanged').toBe(true);
    [stockFolder] = (await db.insert(folders).values({ name: 'ZZ TEST Reserved Warehouse', slug: `${run}-warehouse`, locationId: warehouse.id }).returning()) as [Folder];
    [projectFolder] = (await db.insert(folders).values({ name: 'ZZ TEST Project Reserved', slug: `${run}-project`, locationId: projects.id }).returning()) as [Folder];
    [otherFolder] = (await db.insert(folders).values({ name: 'ZZ TEST Other Project', slug: `${run}-other`, locationId: projects.id }).returning()) as [Folder];
    ui = await loggedIn(user.email, run);
    expect(ui, 'Fixture user can establish a UI session for move provenance tests').toBeTruthy();

    const warehouseItem = await addItem(stockFolder.id, 'ZZ TEST Reserved Widget', 5);
    reservedItem = await addItem(stockFolder.id, 'ZZ TEST Reserved Widget', 2);
    await api('/api/items/move', { itemIds: [reservedItem.id], targetFolderId: projectFolder.id });
    expect((await api(`/api/items/${reservedItem.id}`)).originFolderId, 'Whole-row move records origin').toBe(stockFolder.id);
    const statsBeforeReservedZero = await api('/api/stats');
    const lowBeforeReservedZero = await api('/api/items/low-stock');

    const found = await api('/api/items/search?q=ZZ%20TEST%20Reserved%20Widget');
    reserved = found.find((item: any) => item.id === reservedItem.id);
    const available = found.find((item: any) => item.id === warehouseItem.id);
    expect(reserved?.isReserved && reserved.reservedProjectName === projectFolder.name &&
      reserved.reservedProjectFolderId === projectFolder.id, 'Search includes project item with badge fields').toBe(true);
    expect(reserved.reservedQuantity === 2 && reserved.availableQuantity === 0 &&
      available?.isReserved === false && available.availableQuantity === 5 && available.reservedQuantity === 0,
    'Available stock is 5 and reserved stock is 2').toBe(true);
    expect(reserved.reservedStatus === 'reserved' && reserved.reservedOriginLocationName === warehouse.name &&
      reserved.reservedOriginLocationId === warehouse.id && reserved.reservedLocationLabel === warehouse.name,
    'Known-origin reservation uses only recorded origin location').toBe(true);
    expect(reserved.reservedLink, 'Reserved link is the client route of the reserving project folder').toBe(`/location/${projects.slug}/${projectFolder.slug}`);
    expect(readFileSync('client/src/pages/inventory-app/InventoryApp.tsx', 'utf8')).toContain('<Route path="/location/:locationId/:folderId">');
    const linkedPage = await api(`/api/locations/${projects.id}/page-data?folderId=${projectFolder.id}`);
    expect(linkedPage.currentFolder.id, 'Reserved link targets the actual project folder').toBe(reserved.reservedProjectFolderId);
    const warehousePage = await api(`/api/locations/${warehouse.id}/page-data`);
    expect(warehousePage.reservedItems.some((item: any) => item.id === reserved.id), 'Warehouse has read-only reserved section data').toBe(true);
    expect(warehousePage.folderAvailability[stockFolder.id].availableQuantity === 5 &&
      warehousePage.folderAvailability[stockFolder.id].reservedQuantity === 2, 'Folder count splits available and reserved quantities').toBe(true);
    const stockPage = await api(`/api/locations/${warehouse.id}/page-data?folderId=${stockFolder.id}`);
    expect(stockPage.items.every((item: any) => item.id !== reserved.id) &&
      stockPage.reservedItems.some((item: any) => item.id === reserved.id), 'Reserved row is separated from editable folder items').toBe(true);

    unknownOrigin = await addItem(projectFolder.id, `ZZ TEST Unknown Origin ${run}`, 0, { projectStatus: 'van' });
    const unknownRead = await api(`/api/items/${unknownOrigin.id}`);
    expect(unknownRead.originFolderId === null && unknownRead.reservedStatus === 'under_review_origin_unknown' &&
      unknownRead.reservedLocationLabel === 'Location unconfirmed' && unknownRead.reservedOriginLocationName === null &&
      unknownRead.reservedOriginLocationId === null, 'Unknown origin has review status and no guessed location, despite Van project status').toBe(true);
    const unknownProjectView = await api(`/api/locations/${projects.id}/page-data?folderId=${projectFolder.id}`);
    expect(unknownProjectView.items.some((item: any) => item.id === unknownOrigin.id &&
      item.reservedStatus === 'under_review_origin_unknown' && item.reservedLocationLabel === 'Location unconfirmed'),
    'Projects view receives unknown-origin reservation badge fields').toBe(true);
    const warehousePage2 = await api(`/api/locations/${warehouse.id}/page-data`);
    expect(warehousePage2.reservedItems.some((item: any) => item.id === unknownOrigin.id), 'Unknown origin is not guessed').toBe(false);
    expect((await api(`/api/items/search?q=${encodeURIComponent(unknownOrigin.name)}`)).some((item: any) => item.id === unknownOrigin.id),
      'Unknown-origin reserved stock remains searchable').toBe(true);
    expect(JSON.stringify(await api('/api/stats')), 'Adding zero-quantity reserved stock does not change available stats').toBe(JSON.stringify(statsBeforeReservedZero));
    expect(JSON.stringify(await api('/api/items/low-stock')), 'Reserved zero does not create a low-stock alert').toBe(JSON.stringify(lowBeforeReservedZero));
    warehouseItemId = warehouseItem.id;
  });

  it('MCP reads, the Sanus null-origin fixture and its rendered row, and recorded van/packout origins', async () => {
    const mcpSearch = await mcp('search_items', { query: { q: 'ZZ TEST Reserved Widget' } });
    expect(mcpSearch.some((item: any) => item.id === reserved.id && item.isReserved && item.availableQuantity === 0),
      'MCP unscoped search includes reservation fields').toBe(true);
    const mcpItem = await mcp('get_item', { id: reserved.id });
    expect(mcpItem.isReserved && mcpItem.reservedLink === reserved.reservedLink, 'MCP get_item includes reservation fields').toBe(true);
    const mcpUnknown = await mcp('get_item', { id: unknownOrigin.id });
    expect(mcpUnknown.reservedStatus === 'under_review_origin_unknown' &&
      mcpUnknown.reservedLocationLabel === 'Location unconfirmed' && mcpUnknown.availableQuantity === 0,
    'MCP returns computed review and unconfirmed-location fields').toBe(true);
    sanus = await addItem(projectFolder.id, 'ZZ TEST Sanus Advanced Tilt 4D Wall Mount', 1);
    const sanusResults = await api(`/api/items/search?q=${encodeURIComponent(sanus.name)}`);
    const sanusRead = sanusResults.find((item: any) => item.id === sanus.id);
    expect(sanusRead.originFolderId === null && sanusRead.reservedStatus === 'under_review_origin_unknown' &&
      sanusRead.availableQuantity === 0 && sanusRead.reservedQuantity === 1 &&
      sanusRead.reservedLocationLabel === 'Location unconfirmed' && sanusRead.reservedOriginLocationName === null,
    'Sanus null-origin fixture is reserved, under review, unavailable and location unconfirmed').toBe(true);
    expect(sanusResults.some((item: any) => !item.isReserved && item.name === sanus.name), 'Sanus fixture has no unreserved Warehouse copy').toBe(false);
    const sanusMarkup = renderToStaticMarkup(createElement(Router, { ssrPath: '/search', children: createElement(ReservedItemRow, { item: sanusRead }) }));
    expect(sanusMarkup.includes('Under review: origin unknown') && sanusMarkup.includes('Location unconfirmed') &&
      sanusMarkup.includes('Not available') && !sanusMarkup.includes('>Van<') && !sanusMarkup.includes('>Packout<'),
    'Sanus reservation component renders exact review, unavailable and unconfirmed labels without inferred locations').toBe(true);
    const sanusMcp = await mcp('get_item', { id: sanus.id });
    expect(sanusMcp.reservedStatus === 'under_review_origin_unknown' && sanusMcp.availableQuantity === 0 &&
      sanusMcp.reservedLocationLabel === 'Location unconfirmed', 'Sanus MCP fields match the computed review status').toBe(true);

    for (const [type, label] of [['van', 'Van Stock'], ['packout', 'Packout']] as const) {
      const [originLocation] = await db.insert(locations).values({ name: `ZZ TEST ${label}`, type, slug: `${run}-${type}` }).returning();
      const [originFolder] = await db.insert(folders).values({ name: `ZZ TEST ${label} Origin`, locationId: originLocation!.id, slug: `${run}-${type}-origin` }).returning();
      const mobile = await addItem(originFolder!.id, `ZZ TEST ${label} Reserved Widget ${run}`, 2);
      await api('/api/items/move', { itemIds: [mobile.id], targetFolderId: projectFolder.id });
      const page = await api(`/api/locations/${originLocation!.id}/page-data`);
      const row = page.reservedItems.find((item: any) => item.id === mobile.id);
      expect(row?.originFolderId === originFolder!.id && row.reservedStatus === 'reserved' &&
        row.reservedOriginLocationId === originLocation!.id && row.reservedLocationLabel === originLocation!.name,
      `${label} known-origin fixture appears in its recorded location reserved section`).toBe(true);
      expect(page.reservedItems.some((item: any) => item.id === sanus.id || item.id === unknownOrigin.id),
        `${label} reserved section excludes null-origin reservations`).toBe(false);
    }
  });

  it('manual project-to-project moves and splits record who, when, source and both folders, and keep the origin', async () => {
    const auditMove = await addItem(stockFolder.id, `ZZ TEST Manual Project Move ${run}`, 1);
    await api('/api/items/move', { itemIds: [auditMove.id], targetFolderId: projectFolder.id });
    async function verifyMoveAudit(id: string, from: string, to: string, source: string, operation: () => Promise<unknown>) {
      const prior = await db.select().from(auditLogs).where(eq(auditLogs.entityId, id));
      await operation();
      const fresh = (await db.select().from(auditLogs).where(eq(auditLogs.entityId, id))).filter((row) => !prior.some((old) => old.id === row.id));
      const audit = fresh[0];
      const details = audit?.afterValues as any;
      expect(fresh.length === 1 && audit!.userId === user.id && audit!.createdAt instanceof Date &&
        details?.actorName === user.name && details.source === source &&
        (audit!.beforeValues as any).folderId === from && details.folderId === to &&
        details.fromFolderId === from && details.toFolderId === to,
      `Manual project-to-project ${source} move records who, when, source and both folders exactly once: ${JSON.stringify(fresh)}`).toBe(true);
    }
    await verifyMoveAudit(auditMove.id, projectFolder.id, otherFolder.id, 'api',
      () => api('/api/items/move', { itemIds: [auditMove.id], targetFolderId: otherFolder.id }));
    await verifyMoveAudit(auditMove.id, otherFolder.id, projectFolder.id, 'mcp',
      () => mcp('move_items', { data: { itemIds: [auditMove.id], targetFolderId: projectFolder.id } }));
    expect((await api(`/api/items/${auditMove.id}`)).originFolderId, 'Manual project-to-project moves preserve a known original stock folder').toBe(stockFolder.id);
    await verifyMoveAudit(sanus.id, projectFolder.id, otherFolder.id, 'ui',
      () => uiApi('/api/items/move', { itemIds: [sanus.id], targetFolderId: otherFolder.id, skipAuditLog: true }));
    await verifyMoveAudit(sanus.id, otherFolder.id, projectFolder.id, 'ui',
      () => uiApi(`/api/items/${sanus.id}`, { folderId: projectFolder.id, skipAuditLog: true }, 'PATCH'));
    expect((await api(`/api/items/${sanus.id}`)).originFolderId, 'Manual project-to-project UI move and PATCH never backfill a null origin, even with skipAuditLog').toBe(null);
    for (const known of [true, false]) {
      const splitSource = await addItem(known ? stockFolder.id : projectFolder.id, `ZZ TEST Project Split ${known ? 'Known' : 'Unknown'} ${run}`, 3);
      if (known) await api('/api/items/move', { itemIds: [splitSource.id], targetFolderId: projectFolder.id });
      const splitBody = { itemIds: [splitSource.id], targetFolderId: otherFolder.id, quantity: 1, skipAuditLog: true };
      const split = known ? await api('/api/items/move', splitBody) : await uiApi('/api/items/move', splitBody);
      const splitCopy = await api(`/api/items/${split.movedItems[0]}`);
      const remaining = await api(`/api/items/${splitSource.id}`);
      expect(splitCopy.quantity === 1 && remaining.quantity === 2 &&
        splitCopy.originFolderId === (known ? stockFolder.id : null) && remaining.originFolderId === (known ? stockFolder.id : null),
      `Project-to-project partial move preserves ${known ? 'known' : 'null'} origin on both split rows`).toBe(true);
      const splitAudit = (await db.select().from(auditLogs).where(eq(auditLogs.entityId, splitSource.id))).find((row) => row.action === 'split');
      const details = splitAudit?.afterValues as any;
      expect(splitAudit?.userId === user.id && splitAudit.createdAt instanceof Date &&
        details.source === (known ? 'api' : 'ui') && details.actorName === user.name &&
        details.fromFolderId === projectFolder.id && details.toFolderId === otherFolder.id,
      `Project-to-project ${known ? 'api' : 'ui'} split records actor, time, source and both folders despite skipAuditLog`).toBe(true);
    }
  });

  it("another project's reservation blocks deduction and opens one conflict flag; the owner deducts once", async () => {
    // Remove only this run's available fixture to leave foreign reserved stock as the only exact match.
    await db.delete(items).where(eq(items.id, warehouseItemId));
    const conflictId = `${run}-conflict`;
    const conflict = await deduct(conflictId, otherFolder.name);
    expect(conflict.result === 'needs_review' && conflict.ledger.reason === 'reserved for another project' &&
      (await qty(reserved.id)) === 2, "Other project's only reserved match blocks deduction").toBe(true);
    const conflictsBeforeReplay = await db.select().from(flags).where(eq(flags.projectItemId, conflictId));
    const details = conflictsBeforeReplay[0]?.details as any;
    expect(conflictsBeforeReplay.length === 1 && conflictsBeforeReplay[0]!.kind === 'reserved_conflict' &&
      details.reservingProjectName === projectFolder.name && details.requestingProject === otherFolder.name &&
      details.itemId === reserved.id && details.quantity === 2, 'Conflict flag identifies reserving/requesting projects, item and quantity').toBe(true);
    const auditsBeforeReplay = (await db.select().from(auditLogs)).length;
    await Promise.all(Array.from({ length: 5 }, () => deduct(conflictId, otherFolder.name)));
    expect((await db.select().from(flags).where(eq(flags.projectItemId, conflictId))).length === 1 &&
      (await db.select().from(ledger).where(eq(ledger.projectItemId, conflictId))).length === 1 &&
      (await db.select().from(auditLogs)).length === auditsBeforeReplay && (await qty(reserved.id)) === 2,
    'Concurrent conflict replays create no additional flag, ledger, audit or stock change').toBe(true);
    const own = await deduct(`${run}-own`, projectFolder.name);
    await deduct(`${run}-own`, projectFolder.name);
    expect(own.result === 'applied' && own.ledger.inventoryItemId === reserved.id && (await qty(reserved.id)) === 1,
      'Owning project deducts reserved copy exactly once').toBe(true);
    const noProject = await deduct(`${run}-no-project`, '');
    expect(noProject.result === 'needs_review' && noProject.ledger.reason === 'reserved for another project' &&
      (await qty(reserved.id)) === 1, 'No-project line cannot take reserved stock').toBe(true);
    const linkedId = `${run}-linked-conflict`;
    await mcp('link_project_item', { data: { projectItemId: linkedId, inventoryItemId: reserved.id } });
    const linkedConflict = await deduct(linkedId, otherFolder.name);
    expect(linkedConflict.result === 'needs_review' && linkedConflict.ledger.reason === 'reserved for another project' &&
      (await qty(reserved.id)) === 1, "Explicit link cannot take a different project's reservation").toBe(true);
    const listed = await mcp('list_project_deduction_flags', { query: { projectItemId: conflictId } });
    expect(listed.flags.length === 1 && listed.flags[0].kind === 'reserved_conflict' &&
      listed.flags[0].title === 'Stock conflict' && listed.flags[0].details.title === 'Stock conflict' &&
      listed.flags[0].details.description.includes(`reserved for ${projectFolder.name}`),
    'MCP lists Stock conflict title and reserving project').toBe(true);
    const bypass = { ...conflictsBeforeReplay[0]!, id: randomUUID(), sourceEventId: `${run}-bypass` };
    expect((await db.insert(flags).values(bypass).onConflictDoNothing().returning()).length, 'Database partial unique index prevents second open conflict').toBe(0);
  });

  it('an open reserved_conflict hard-locks deduct, retry, link, sync_project_item and the legacy webhook', async () => {
    const lockedId = `${run}-open-conflict-lock`;
    const lockedName = `ZZ TEST Conflict Lock ${run}`;
    const lockedReserved = await addItem(stockFolder.id, lockedName, 3);
    await api('/api/items/move', { itemIds: [lockedReserved.id], targetFolderId: projectFolder.id });
    await deduct(lockedId, otherFolder.name, { itemName: lockedName });
    const [openFlag] = await db.select().from(flags).where(eq(flags.projectItemId, lockedId));
    const unlockedStock = await addItem(stockFolder.id, lockedName, 7, { sourceItemId: lockedId });
    const blockedBefore = {
      ledgers: (await db.select().from(ledger)).length, flags: (await db.select().from(flags)).length,
      audits: (await db.select().from(auditLogs)).length, links: (await db.select().from(links)).length,
    };
    const direct = await deduct(lockedId, otherFolder.name, { itemName: lockedName, eventId: `${run}-new-delivery` });
    const retry = await mcp('retry_project_deduction', { projectItemId: lockedId });
    const linked = await mcp('link_project_item', { data: { projectItemId: lockedId, inventoryItemId: unlockedStock.id } });
    expect([direct, retry, linked].every((result) => result.result === 'needs_review' &&
      result.reason === 'reserved_conflict_open' && result.flagId === openFlag!.id),
    'Open reserved_conflict blocks deduct, retry and link even after usable Warehouse stock appears').toBe(true);
    const blockedNextCycle = await deduct(lockedId, otherFolder.name, { itemName: lockedName, deductCycle: 2 });
    expect(blockedNextCycle.result === 'needs_review' && blockedNextCycle.reason === 'reserved_conflict_open',
      'Open conflict is checked before a new deduction cycle can insert a ledger row').toBe(true);
    const syncPayload = { projectName: otherFolder.name, itemName: lockedName, quantity: 1, status: 'Van', itemId: lockedId };
    const sync = await mcp('sync_project_item', { data: syncPayload });
    expect(sync.result === 'needs_review' && sync.reason === 'reserved_conflict_open', 'Open conflict blocks the actual MCP sync_project_item tool').toBe(true);
    for (const status of ['Inventory', 'Locker', 'Van', 'On-Site']) {
      const response = await webhook({ ...syncPayload, status });
      const result = await response.json();
      expect(response.status === 200 && result.result === 'needs_review' && result.reason === 'reserved_conflict_open',
        `Open conflict blocks legacy webhook ${status} without moving, reducing or deleting stock`).toBe(true);
    }
    const noIdSync = await mcp('sync_project_item', { data: { ...syncPayload, itemId: undefined } });
    expect(noIdSync.reason, 'Legacy sync without itemId fails closed on an exact project/item open conflict').toBe('reserved_conflict_open');
    await Promise.all(Array.from({ length: 5 }, () => Promise.all([
      deduct(lockedId, otherFolder.name, { itemName: lockedName }),
      mcp('retry_project_deduction', { projectItemId: lockedId }),
      mcp('link_project_item', { data: { projectItemId: lockedId, inventoryItemId: unlockedStock.id } }),
    ])));
    expect((await qty(unlockedStock.id)) === 7 && (await qty(lockedReserved.id)) === 3 &&
      (await api(`/api/items/${unlockedStock.id}`)).folderId === stockFolder.id &&
      (await db.select().from(ledger)).length === blockedBefore.ledgers &&
      (await db.select().from(flags)).length === blockedBefore.flags &&
      (await db.select().from(auditLogs)).length === blockedBefore.audits &&
      (await db.select().from(links)).length === blockedBefore.links,
    'Open-flag concurrent deduct/retry/link and sync leave stock, ledger, flags, links and audit counts unchanged').toBe(true);
    await mcp('resolve_project_deduction_flag', { flagId: openFlag!.id });
    const afterResolve = await mcp('link_project_item', { data: { projectItemId: lockedId, inventoryItemId: unlockedStock.id } });
    await deduct(lockedId, otherFolder.name, { itemName: lockedName });
    expect(afterResolve.result === 'applied' && (await qty(unlockedStock.id)) === 6 && (await qty(lockedReserved.id)) === 3,
      'Resolving the conflict permits one explicit-link deduction and replay never deducts twice').toBe(true);
    const noLedgerId = `${run}-flag-without-ledger`;
    await db.insert(flags).values({
      projectItemId: noLedgerId, kind: 'reserved_conflict', sourceEventId: `${noLedgerId}-flag`,
      fromStatus: 'Inventory', toStatus: 'Van', actorName: user.name,
      details: { projectId: run, projectName: otherFolder.name, itemName: lockedName },
    });
    const noLedger = await deduct(noLedgerId, otherFolder.name, { itemName: lockedName });
    const noLedgerRetry = await mcp('retry_project_deduction', { projectItemId: noLedgerId });
    expect(noLedger.reason === 'reserved_conflict_open' && noLedgerRetry.reason === 'reserved_conflict_open' &&
      (await db.select().from(ledger).where(eq(ledger.projectItemId, noLedgerId))).length === 0,
    'An open conflict without a ledger blocks initial deduct and retry without inserting a ledger').toBe(true);
  });

  it('mount titles come from an exact tag only; unknown-origin stock is never consumed or reassigned', async () => {
    for (const known of [true, false]) for (const mount of [true, false]) {
      const label = `${known ? 'known' : 'unknown'}-${mount ? 'mount-tagged' : 'name-only-mount'}`;
      const name = `ZZ TEST Mount ${label} ${run}`;
      const fixture = await addItem(known ? stockFolder.id : projectFolder.id, name, 3, {
        tags: mount ? ['MOUNT'] : ['wall mount', 'mounting', ' mount '], projectStatus: 'van', sourceItemId: `${run}-${label}-source`,
      });
      if (known) await api('/api/items/move', { itemIds: [fixture.id], targetFolderId: projectFolder.id });
      const info = await api(`/api/items/${fixture.id}`);
      expect(info.reservedStatus === (known ? 'reserved' : 'under_review_origin_unknown') &&
        info.reservedLocationLabel === (known ? warehouse.name : 'Location unconfirmed') &&
        info.availableQuantity === 0 && info.reservedQuantity === 3, `${label}: reservation status and origin display are computed correctly`).toBe(true);
      const search = await mcp('search_items', { query: { q: name } });
      expect(search.some((item: any) => item.id === fixture.id && item.reservedStatus === info.reservedStatus &&
        item.reservedLocationLabel === info.reservedLocationLabel), `${label}: MCP search exposes review fields`).toBe(true);
      const page = await api(`/api/locations/${warehouse.id}/page-data`);
      expect(page.reservedItems.some((item: any) => item.id === fixture.id), `${label}: location reservation section includes known origin only`).toBe(known);
      const projectItemId = `${run}-${label}`;
      await deduct(projectItemId, otherFolder.name, { itemName: name });
      await Promise.all(Array.from({ length: 5 }, () => deduct(projectItemId, otherFolder.name, { itemName: name })));
      const flagList = await mcp('list_project_deduction_flags', { query: { projectItemId } });
      const expectedTitle = mount ? 'Needs mount / stock conflict' : 'Stock conflict';
      expect(flagList.flags.length === 1 && flagList.flags[0].title === expectedTitle &&
        flagList.flags[0].details.title === expectedTitle && flagList.flags[0].details.description === `reserved for ${projectFolder.name}` &&
        (await qty(fixture.id)) === 3, `${label}: exact-tag title and idempotent conflict leave stock unchanged`).toBe(true);
      expect(mount ? flagList.flags[0].details.mountEvidence?.field === 'tags' && flagList.flags[0].details.mountEvidence.value === 'MOUNT'
        : flagList.flags[0].details.mountEvidence === null, `${label}: only an exact tag decides mount, never the name or fuzzy tags`).toBe(true);
      if (!known) {
        const spare = await addItem(stockFolder.id, name, 9);
        const ownId = `${run}-${label}-own`;
        const unknownOwn = await deduct(ownId, projectFolder.name, { itemName: name });
        const retried = await mcp('retry_project_deduction', { projectItemId: ownId });
        expect(unknownOwn.result === 'needs_review' && unknownOwn.ledger.reason === 'under_review_origin_unknown' &&
          retried.result === 'needs_review' && (await qty(fixture.id)) === 3 && (await qty(spare.id)) === 9,
        `${label}: owning project and retries cannot deduct unknown-origin stock or fall back to Warehouse`).toBe(true);
      }
      const finalItem = await api(`/api/items/${fixture.id}`);
      expect(finalItem.folderId === projectFolder.id && finalItem.originFolderId === (known ? stockFolder.id : null),
        `${label}: no project reassignment or origin backfill`).toBe(true);
      const webhookReview = async (projectName: string, status: string, quantity = 1) => {
        const response = await webhook({ projectName, itemName: name, status, quantity, itemId: fixture.sourceItemId });
        expect(response.status, 'Webhook review guard acknowledges delivery').toBe(200);
        return response.json();
      };
      for (const status of ['Inventory', 'Locker', 'Van', 'On-Site']) {
        const response = await webhookReview(otherFolder.name, status);
        expect(response.action === 'needs_review' && response.title === expectedTitle &&
          (await api(`/api/items/${fixture.id}`)).folderId === projectFolder.id && (await qty(fixture.id)) === 3,
        `${label}: legacy ${status} cannot reassign or remove another project's row`).toBe(true);
      }
      if (!known) {
        for (const status of ['Inventory', 'Locker', 'Van', 'On-Site']) {
          const response = await webhookReview(projectFolder.name, status);
          expect(response.action === 'needs_review' && response.reason === 'under_review_origin_unknown' &&
            (await qty(fixture.id)) === 3, `${label}: legacy ${status} cannot consume unknown-origin stock`).toBe(true);
        }
      }
    }
  });

  it('forward moves (split, PATCH, legacy webhook) record the origin; the webhook audit names its service actor', async () => {
    const splitSource = await addItem(stockFolder.id, `ZZ TEST Split ${run}`, 5);
    const split = await api('/api/items/move', { itemIds: [splitSource.id], targetFolderId: projectFolder.id, quantity: 2 });
    const splitItem = await api(`/api/items/${split.movedItems[0]}`);
    expect((await qty(splitSource.id)) === 3 && splitItem.quantity === 2 && splitItem.originFolderId === stockFolder.id,
      'Partial move records origin on destination and reduces source').toBe(true);
    const patchItem = await addItem(stockFolder.id, `ZZ TEST UI Patch ${run}`);
    await api(`/api/items/${patchItem.id}`, { folderId: projectFolder.id }, 'PATCH');
    expect((await api(`/api/items/${patchItem.id}`)).originFolderId, 'UI drag/PATCH move records origin').toBe(stockFolder.id);
    const webhookItem = await addItem(stockFolder.id, `ZZ TEST Webhook ${run}`);
    const response = await webhook({ projectName: projectFolder.name, itemName: webhookItem.name, quantity: 3, status: 'Inventory', itemId: `${run}-webhook` });
    expect(response.status, 'Legacy webhook still accepts inventory move').toBe(200);
    expect((await api(`/api/items/${webhookItem.id}`)).originFolderId, 'Legacy webhook whole-row move records origin').toBe(stockFolder.id);
    const webhookMoveAudit = (await db.select().from(auditLogs).where(eq(auditLogs.entityId, webhookItem.id))).find((row) => row.action === 'move');
    expect((webhookMoveAudit?.afterValues as any)?.source === 'webhook' &&
      (webhookMoveAudit?.afterValues as any)?.actorName === 'Projects webhook' &&
      webhookMoveAudit?.userId === null && webhookMoveAudit.createdAt instanceof Date,
    'Webhook move audit records its source, service actor and timestamp without inventing a user').toBe(true);
    // Sanity: the run's ledger rows exist (the original wrote them to its report).
    expect((await db.select().from(ledger).where(eq(ledger.projectId, run))).length).toBeGreaterThan(0);
    expect((await db.select().from(flags).where(sql`${flags.details}->>'projectId' = ${run}`)).length).toBeGreaterThan(0);
  });

  it('the inventory schema (columns and indexes) is unchanged by the suite', async () => {
    expect(await schemaFingerprint(), 'Development schema changed unexpectedly').toBe(schemaBefore);
  });
});
