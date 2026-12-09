// Ported from the Inventory app's server/integrations/project-deductions.test.ts (a tsx script with a check()
// counter): the Projects → Inventory deduction receiver, its lifetime dedup, matching rules, revert flags and
// the one-open-flag lifecycle, over real HTTP and PostgreSQL. Every original check is kept with the same
// meaning, except these, which no longer apply in ProTech OS:
//  - NODE_ENV/production and current_database() === "heliumdb" guards, and "PROJECTS_API_KEY must be set":
//    the ProTech OS test database replaces the guards, and the receiver is reached the way the Projects
//    module reaches it (Inventory's private server with the in-process key, server/inventory/projects-key.ts).
//  - "legacy Projects webhook is byte-for-byte unchanged" (a `git show HEAD:server/routes.ts` comparison):
//    the port is a different repository, so there is no HEAD copy of the app to compare against.
//  - "pre-existing public.<table> rows remain byte-for-byte unchanged": the test database is reset, so the
//    same check now runs over the `inventory` schema tables (rows present after the reset and seeding).
//  - "MCP transport returned 200" for the app's own /mcp server and issueMcpToken() users: the app's MCP
//    server, tokens and OAuth are gone; the same tools are called as inventory_<name> on ProTech OS's tool
//    endpoint with ProTech OS bot tokens (each call still asserts HTTP 200 and success).
//  - The generated-artifacts JSON/HTML report files (not checks).
import { beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { eq, sql } from 'drizzle-orm';
import { db } from '../../../server/inventory/db';
import { storage } from '../../../server/inventory/storage';
import { locations, folders, items, auditLogs, projectInventoryDeductions as deductions, projectDeductionFlags as flags } from '@shared/schema/inventory';
import { projectDeductionSchema } from '@shared/inventory/project-deductions';
import { app } from '../helpers';
import { botUser, Exclusions, fingerprint, inventoryTables, receiver, resetInventory, tool, toolNames } from './support';

const run = `zz-auto-deduct-${randomUUID()}`;
const short = run.slice(-8);
const ex = new Exclusions();
let tableNames: string[] = [];
let baseline: Record<string, { count: number; digest: string }> = {};
const scenarios: Array<Record<string, unknown>> = [];

async function req(path: string, body?: unknown, key = true) {
  return receiver(path, body, key ? {} : { key: null });
}
function event(label: string, override: Record<string, unknown> = {}) {
  const projectItemId = `${run}-${label}`;
  ex.track('project_inventory_deductions', projectItemId, 'project_item_id');
  ex.track('project_item_inventory_links', projectItemId, 'project_item_id');
  ex.track('project_deduction_flags', projectItemId, 'project_item_id');
  return {
    eventId: `${run}-event-${label}`, projectItemId, projectId: run,
    projectName: `ZZ TEST Auto Deduct ${short}`, itemName: '', modelPartSku: '',
    quantity: 1, fromStatus: 'Inventory', toStatus: 'Van',
    actorName: 'ZZ TEST Projects Integration', occurredAt: new Date().toISOString(), ...override,
  } as Record<string, any>;
}
async function deduct(body: object) {
  const r = await req('/api/integrations/projects/deduct', body);
  expect(r.status, 'receiver returned 200').toBe(200);
  const result = await r.json();
  expect(result.ledger?.id, 'response includes ledger row').toBeTruthy();
  return result;
}
async function qty(id: string) {
  return (await db.select({ quantity: items.quantity }).from(items).where(eq(items.id, id)))[0]!.quantity;
}
async function addItem(folderId: string, name: string, quantity: number | null, extra: object = {}) {
  const [item] = await db.insert(items).values({ folderId, name, category: 'equipment', quantity, ...extra } as typeof items.$inferInsert).returning();
  ex.track('items', item!.id);
  return item!;
}
function scenario(number: number, title: string, before: number, result: any, after: number) {
  scenarios.push({ number, title, before, after, result: result.result, ledgerId: result.ledger.id, attempts: result.ledger.attempts });
}

// Shared fixtures, built up in order like the original script.
let admin = '', technician = '', viewer = '';
let folder: typeof folders.$inferSelect;
let widget: typeof items.$inferSelect;
let reserved: typeof items.$inferSelect;
let first: Record<string, any>, unknown: Record<string, any>, insufficient: Record<string, any>;
let installed: typeof items.$inferSelect, installedEvent: Record<string, any>, installedReplay: any;
let vanFolder: typeof folders.$inferSelect, vanOnly: typeof items.$inferSelect, vanEvent: Record<string, any>;
let orphan: Record<string, any>;

beforeAll(async () => {
  await resetInventory();
  admin = (await botUser('admin', `ZZ TEST Auto Deduct admin ${short}`)).token;
  technician = (await botUser('technician', `ZZ TEST Auto Deduct technician ${short}`)).token;
  viewer = (await botUser('viewer', `ZZ TEST Auto Deduct viewer ${short}`)).token;
  tableNames = await inventoryTables();
  baseline = Object.fromEntries(await Promise.all(tableNames.map(async (t) => [t, await fingerprint(t)])));
});

describe('Projects deduction receiver (project-deductions)', () => {
  it('scenarios 1-10: lifetime dedup, concurrency, matching and reserved-copy priority', async () => {
    const [location] = await db.insert(locations).values({ name: 'ZZ TEST Auto Deduct', type: 'warehouse', slug: `${run}-warehouse` }).returning();
    ex.track('locations', location!.id);
    [folder] = (await db.insert(folders).values({ name: 'ZZ TEST Auto Deduct', locationId: location!.id, slug: `${run}-folder` }).returning()) as [typeof folder];
    ex.track('folders', folder.id);
    const nameExists = (await db.select({ id: items.id }).from(items).where(eq(items.name, 'TEST Auto Deduct Widget'))).length;
    widget = await addItem(folder.id, nameExists ? `TEST Auto Deduct Widget ${short}` : 'TEST Auto Deduct Widget', 10);
    first = event('first', { itemName: widget.name, quantity: 2 });

    let r = await deduct(first);
    expect(r.result === 'applied' && (await qty(widget.id)) === 8, 'scenario 1: 10 -> 8').toBe(true);
    scenario(1, 'Inventory to Van, qty 2', 10, r, 8);
    r = await deduct(first);
    expect(r.result === 'already_processed' && (await qty(widget.id)) === 8, 'scenario 2: replay does not deduct').toBe(true);
    r = await deduct({ ...first, eventId: `${run}-new-event`, fromStatus: 'Van', toStatus: 'Onsite' });
    expect(r.result === 'already_processed' && (await qty(widget.id)) === 8, 'scenario 3: lifetime dedup survives new event/status').toBe(true);

    const concurrent = event('concurrent', { itemName: widget.name });
    const five = await Promise.all(Array.from({ length: 5 }, () => deduct(concurrent)));
    expect(five.filter((x) => x.result === 'applied').length, 'scenario 4: five concurrent deliveries deduct once').toBe(1);
    expect(five.filter((x) => x.result === 'already_processed').length).toBe(4);
    expect(await qty(widget.id)).toBe(7);

    unknown = event('unknown', { itemName: `TEST Auto Deduct Unknown ${short}` });
    r = await deduct(unknown);
    expect(r.result === 'needs_match' && r.ledger.reason.includes('[]') && (await qty(widget.id)) === 7, 'scenario 5: no candidates, no change').toBe(true);

    const duplicateName = `TEST Auto Deduct Duplicate ${short}`;
    const duplicate1 = await addItem(folder.id, duplicateName, 4);
    const duplicate2 = await addItem(folder.id, duplicateName, 4);
    r = await deduct(event('ambiguous', { itemName: duplicateName }));
    expect(r.result === 'needs_match' && r.ledger.reason.includes(duplicate1.id) && r.ledger.reason.includes(duplicate2.id) &&
      (await qty(duplicate1.id)) === 4 && (await qty(duplicate2.id)) === 4 && (await qty(widget.id)) === 7,
    'scenario 6: ambiguity reports both ids, no change').toBe(true);

    insufficient = event('insufficient', { itemName: widget.name, quantity: 50 });
    r = await deduct(insufficient);
    expect(r.result === 'needs_review' && r.ledger.reason.includes('insufficient') && (await qty(widget.id)) === 7, 'scenario 7: insufficient, never negative').toBe(true);

    r = await tool(technician, 'link_project_item', { data: { projectItemId: unknown.projectItemId, inventoryItemId: widget.id } });
    expect(r.result === 'applied' && r.ledger.attempts === 2 && (await qty(widget.id)) === 6, 'scenario 8: explicit link retries original pending row once').toBe(true);
    const linkedReplay = await tool(admin, 'retry_project_deduction', { projectItemId: unknown.projectItemId });
    expect(linkedReplay.result === 'already_processed' && (await qty(widget.id)) === 6, 'linked row cannot apply twice').toBe(true);

    r = await deduct(event('ignored', { itemName: widget.name, toStatus: 'Locker' }));
    expect(r.result === 'ignored' && (await qty(widget.id)) === 6, 'scenario 9: Locker ignored').toBe(true);

    let [projectLocation] = await db.select().from(locations).where(eq(locations.name, 'Projects')).limit(1);
    if (!projectLocation) {
      [projectLocation] = await db.insert(locations).values({ name: 'Projects', type: 'warehouse', slug: `${run}-projects` }).returning();
      ex.track('locations', projectLocation!.id);
    }
    const [projectFolder] = await db.insert(folders).values({ name: first.projectName, locationId: projectLocation!.id, slug: `${run}-reserved` }).returning();
    ex.track('folders', projectFolder!.id);
    reserved = await addItem(folder.id, widget.name, 4);
    await storage.updateItem(reserved.id, { folderId: projectFolder!.id });
    r = await deduct(event('reserved', { itemName: widget.name, quantity: 2 }));
    expect(r.result === 'applied' && r.ledger.inventoryItemId === reserved.id && (await qty(reserved.id)) === 2 &&
      (await qty(widget.id)) === 6, 'scenario 10: reserved copy takes priority over warehouse stock').toBe(true);
  });

  it('MCP tools: retries, filtered reads and role restrictions; HTTP key and body validation', async () => {
    const retried = await tool(admin, 'retry_project_deduction', { projectItemId: insufficient.projectItemId });
    expect(retried.result === 'needs_review' && retried.ledger.attempts === 2 && (await qty(widget.id)) === 6,
      'pending insufficient row increments attempts, without stock change').toBe(true);
    const filtered = await tool(viewer, 'list_project_deductions', { query: { result: 'needs_match', projectId: run } });
    expect(filtered.deductions.length === 1 && filtered.deductions[0].projectItemId.endsWith('ambiguous'), 'MCP read filters by project/result').toBe(true);
    for (const [token, writeAllowed] of [[viewer, false], [technician, true], [admin, true]] as const) {
      const available = await toolNames(token);
      expect(available, 'all roles can list deductions').toContain('inventory_list_project_deductions');
      expect(available.includes('inventory_link_project_item') === writeAllowed &&
        available.includes('inventory_retry_project_deduction') === writeAllowed &&
        available.includes('inventory_resolve_project_deduction_flag') === writeAllowed &&
        available.includes('inventory_list_project_deduction_flags'), 'MCP mutation role restrictions').toBe(true);
    }
    const viaHttp = await request(app).post('/api/inventory/integrations/projects/links').set('Authorization', `Bearer ${viewer}`)
      .send({ projectItemId: unknown.projectItemId, inventoryItemId: widget.id });
    expect(viaHttp.status, 'viewer cannot bypass MCP scopes through HTTP').toBe(403);
    expect((await req('/api/integrations/projects/deduct', first, false)).status, 'API key required').toBe(401);
    expect((await req('/api/integrations/projects/deduct', { ...first, projectItemId: undefined })).status, 'projectItemId required').toBe(400);
    expect((await req('/api/integrations/projects/deduct', { ...first, quantity: 0 })).status, 'positive integer quantity required').toBe(400);
    expect((await req('/api/integrations/projects/deduct', { ...first, quantity: 1.5 })).status, 'positive integer quantity required').toBe(400);
  });

  it('outbox payload shape and nullable/invalid field normalization', async () => {
    // Exact outbox payload: parse only, never deliver real production identifiers.
    const outboxPayload = {
      eventId: '33557f7a-17dd-4f6f-8e6a-46fadcfd1e9f', itemName: 'TEST AUTO-DEDUCT - DELETE',
      quantity: 2, toStatus: 'Van', actorName: 'Benjamin Longjohn', eventKind: 'deduct',
      projectId: '4250f45f-cfee-4caf-9d95-8af878921130', fromStatus: 'Inventory',
      occurredAt: '2026-11-23T21:52:17.788Z', deductCycle: 1,
      projectName: 'ZZ TEST AUTO-DEDUCT - DELETE', modelPartSku: null,
      projectItemId: '6d09a568-a13b-45f4-99c2-57f4cd7a9d89',
    };
    const outboxParsed = projectDeductionSchema.safeParse(outboxPayload);
    expect(outboxParsed.success && outboxParsed.data.modelPartSku === '', 'exact production payload normalizes null SKU').toBe(true);
    const nullableWidget = await addItem(folder.id, `TEST Nullable Outbox ${short}`, 10);
    const nullableEvent = {
      ...outboxPayload,
      ...event('nullable-outbox', { itemName: nullableWidget.name, quantity: 2, modelPartSku: null, occurredAt: outboxPayload.occurredAt }),
    };
    const nullableResponse = await deduct(nullableEvent);
    expect(nullableResponse.result === 'applied' && (await qty(nullableWidget.id)) === 8 &&
      nullableResponse.ledger.modelPartSku === '', 'outbox payload shape deducts successfully through HTTP').toBe(true);

    const optionalFields = ['modelPartSku', 'projectId', 'projectName', 'itemName', 'actorName', 'occurredAt'] as const;
    const stockBeforeNullableReplays = await qty(widget.id);
    for (const field of optionalFields) {
      for (const value of [null, undefined, '']) {
        const payload = { ...first, [field]: value };
        const parsed = projectDeductionSchema.safeParse(payload);
        expect(parsed.success && parsed.data[field] === '', `${field} null/missing/empty normalizes to empty`).toBe(true);
        const response = await req('/api/integrations/projects/deduct', payload);
        const body = await response.json();
        expect(response.status === 200 && body.result === 'already_processed', `${field} normalization accepted over HTTP without another deduction`).toBe(true);
      }
    }
    const invalidCases: Array<[string, unknown]> = [
      ...optionalFields.map((field) => [field, 123] as [string, unknown]),
      ...optionalFields.filter((field) => field !== 'occurredAt').map((field) => [field, 'x'.repeat(501)] as [string, unknown]),
      ['occurredAt', 'not-a-date'], ['occurredAt', '2026-11-23'],
      ...['projectItemId', 'quantity', 'fromStatus', 'toStatus'].flatMap((field) => [null, undefined, ''].map((value) => [field, value] as [string, unknown])),
      ['quantity', '2'], ['quantity', -1], ['quantity', 2_147_483_648],
      ['projectItemId', ' '], ['fromStatus', ' '], ['toStatus', ' '],
      ['eventId', null], ['eventKind', null], ['deductCycle', null],
      ['unexpectedField', true],
    ];
    for (const [field, value] of invalidCases) {
      const response = await req('/api/integrations/projects/deduct', { ...first, [field]: value });
      const body = await response.json();
      expect(response.status === 400 && response.headers.get('content-type')?.includes('application/json') &&
        body.issues?.some((issue: { field: string }) => issue.field === field) &&
        body.message.includes(field), `${field}=${JSON.stringify(value)} invalid value gets field-specific JSON 400`).toBe(true);
    }
    const rootResponse = await req('/api/integrations/projects/deduct', []);
    expect(rootResponse.status === 400 && (await rootResponse.json()).issues[0].field === '$body', 'invalid body shape has JSON body-level error').toBe(true);
    const allNull = { ...first, ...Object.fromEntries(optionalFields.map((field) => [field, null])) };
    expect((await req('/api/integrations/projects/deduct', allNull)).status, 'all optional text fields can be null together').toBe(200);
    expect((await req('/api/integrations/projects/deduct', allNull, false)).status, 'normalization does not bypass API key').toBe(401);
    const wrongKeyResponse = await receiver('/api/integrations/projects/deduct', allNull, { key: 'invalid-test-key' });
    expect(wrongKeyResponse.status, 'wrong API key still rejected').toBe(401);
    expect(await qty(widget.id), 'nullable replays leave existing stock unchanged').toBe(stockBeforeNullableReplays);
  });

  it('untracked quantities, oversell serialization and coordinator rules (scenarios 11-15)', async () => {
    for (const [label, extra, expected] of [
      ['sundry', { category: 'consumable', sundryTrackingMode: 'status', consumableStatus: 'good' }, 'status_tracked_sundry'],
      ['wire', { category: 'wire', wireLengthFt: '100' }, 'non_each_unit'],
      ['null', {}, 'invalid_on_hand_quantity'],
    ] as const) {
      const item = await addItem(folder.id, `TEST Auto Deduct ${label} ${short}`, label === 'null' ? null : 10, extra);
      const result = await deduct(event(label, { itemName: item.name }));
      expect(result.result === (label === 'wire' ? 'needs_match' : 'needs_review') && result.ledger.reason.includes(expected) &&
        (await qty(item.id)) === (label === 'null' ? null : 10), `untracked quantities cannot be deducted (${label})`).toBe(true);
    }
    const scarce = await addItem(folder.id, `TEST Auto Deduct Scarce ${short}`, 1, { barcode: `${run}-sku` });
    const differentIds = await Promise.all(Array.from({ length: 5 }, (_, i) =>
      deduct(event(`competing-${i}`, { itemName: '', modelPartSku: `${run}-sku`, fromStatus: 'inventory', toStatus: i % 2 ? 'ON-SITE' : 'onsite' }))));
    expect(differentIds.filter((x) => x.result === 'applied').length === 1 && differentIds.filter((x) => x.result === 'needs_review').length === 4 &&
      (await qty(scarce.id)) === 0, 'different project items serialize on stock row and never oversell').toBe(true);

    installed = await addItem(folder.id, `TEST Auto Deduct Installed ${short}`, 10);
    installedEvent = event('installed', { itemName: installed.name, quantity: 3, toStatus: 'iNsTaLlEd' });
    let r = await deduct(installedEvent);
    expect(r.result === 'applied' && (await qty(installed.id)) === 7, 'Installed uses the sent quantity, without conversion').toBe(true);
    installedReplay = await deduct({ ...installedEvent, eventId: `${run}-installed-again`, toStatus: 'Van', quantity: 2 });
    expect(installedReplay.result === 'already_processed' && (await qty(installed.id)) === 7, "Installed still deducts once for the item's whole life").toBe(true);
    r = await deduct(event('ordered', { itemName: installed.name, fromStatus: 'ORDERED' }));
    expect(r.result === 'ignored' && (await qty(installed.id)) === 7, 'Ordered to Van cannot deduct').toBe(true);
    for (const fromStatus of ['In Transit', 'Staples', 'Locker', 'Van']) {
      const ignored = await deduct(event(`ignored-${fromStatus}`, { itemName: installed.name, fromStatus, toStatus: 'Installed' }));
      expect(ignored.result === 'ignored' && (await qty(installed.id)) === 7, `only Inventory is a deducting source status (${fromStatus})`).toBe(true);
    }
    const feet = await addItem(folder.id, `TEST Auto Deduct Feet ${short}`, 100, { category: 'wire', wireLengthFt: '100' });
    r = await deduct(event('feet', { itemName: feet.name, quantity: 2 }));
    expect(r.result === 'needs_match' && r.ledger.reason === 'non_each_unit' && (await qty(feet.id)) === 100, 'feet-unit wire is never quantity converted or deducted').toBe(true);
    for (const [label, unit] of [['length-only', { wireLengthFt: '50' }], ['low-stock-feet', { lowStockLengthFt: '0' }]] as const) {
      const unitItem = await addItem(folder.id, `TEST Auto Deduct ${label} ${short}`, 10, unit);
      const blocked = await deduct(event(label, { itemName: unitItem.name }));
      expect(blocked.result === 'needs_match' && blocked.ledger.reason === 'non_each_unit' && (await qty(unitItem.id)) === 10,
        'any recorded feet field, including zero low-stock feet, blocks even equipment-category items').toBe(true);
    }
    vanFolder = await mobileFolder('van');
    vanOnly = await addItem(vanFolder.id, `TEST Auto Deduct Van Only ${short}`, 10);
    vanEvent = event('van-only', { itemName: vanOnly.name });
    r = await deduct(vanEvent);
    expect(r.result === 'needs_review' && r.ledger.reason === 'van_stock' && (await qty(vanOnly.id)) === 10, 'van-only stock cannot be deducted').toBe(true);
    const mixedName = `TEST Auto Deduct Mixed ${short}`;
    const mixedVan = await addItem(vanFolder.id, mixedName, 10);
    const mixedWarehouse = await addItem(folder.id, mixedName, 10);
    r = await deduct(event('mixed', { itemName: mixedName }));
    expect(r.result === 'needs_review' && r.ledger.reason === 'van_vs_warehouse' &&
      (await qty(mixedVan.id)) === 10 && (await qty(mixedWarehouse.id)) === 10,
    'van and warehouse candidates are not guessed or filtered into an automatic warehouse match').toBe(true);
  });

  it('revert flags, packout rules, explicit links and orphan reverts (scenarios 16-20)', async () => {
    const revert = { ...installedEvent, eventKind: 'revert', eventId: `${run}-revert-installed`, fromStatus: 'INSTALLED', toStatus: 'Inventory', quantity: undefined };
    const firstFlagResponse = await req('/api/integrations/projects/deduct', revert);
    expect(firstFlagResponse.status, 'revert without quantity is accepted').toBe(200);
    const flagged = await firstFlagResponse.json();
    expect(flagged.result === 'flagged_for_review' && flagged.flag.ledgerId === installedReplay.ledger.id &&
      (await qty(installed.id)) === 7, 'revert flags the original deduction without restoring stock').toBe(true);
    const auditCount = async (action: string) => Number((await db.select({ n: sql<number>`count(*)` }).from(auditLogs)
      .where(sql`${auditLogs.action} = ${action} AND ${auditLogs.afterValues}->>'eventId' = ${revert.eventId}`))[0]!.n);
    expect(await auditCount('project_deduction_revert_flag'), 'revert creates one audit').toBe(1);
    const replayResponses = await Promise.all(Array.from({ length: 5 }, async () => {
      const response = await req('/api/integrations/projects/deduct', revert);
      expect(response.status, 'concurrent revert replay returns 200').toBe(200);
      return response.json();
    }));
    expect(replayResponses.every((x) => x.result === 'already_flagged' && x.flag.id === flagged.flag.id && x.replayed) &&
      (await auditCount('project_deduction_revert_flag')) === 1 &&
      (await db.select().from(flags).where(eq(flags.sourceEventId, revert.eventId))).length === 1 &&
      (await qty(installed.id)) === 7, 'five revert replays create neither new flags nor audits nor stock changes').toBe(true);
    const openFlags = await tool(viewer, 'list_project_deduction_flags', { query: { projectId: run } });
    expect(openFlags.flags.length === 1 && openFlags.flags[0].id === flagged.flag.id, 'viewer can list project review flags').toBe(true);
    const viewerResolve = await request(app).post(`/api/inventory/integrations/projects/deduction-flags/${flagged.flag.id}/resolve`)
      .set('Authorization', `Bearer ${viewer}`).send({});
    expect(viewerResolve.status, 'viewer cannot resolve a flag').toBe(403);
    const resolved = await tool(technician, 'resolve_project_deduction_flag', { flagId: flagged.flag.id });
    const resolvedAgain = await tool(admin, 'resolve_project_deduction_flag', { flagId: flagged.flag.id });
    expect(resolved.result === 'resolved' && !!resolved.flag.resolvedAt && resolvedAgain.result === 'already_resolved' &&
      (await qty(installed.id)) === 7, 'technician/admin resolution is idempotent and changes no stock').toBe(true);
    const afterResolvedReplay = await (await req('/api/integrations/projects/deduct', revert)).json();
    expect(afterResolvedReplay.result === 'already_flagged' && !!afterResolvedReplay.flag.resolvedAt && afterResolvedReplay.replayed,
      'revert replay cannot reopen a resolved flag').toBe(true);
    const closedFlags = await tool(viewer, 'list_project_deduction_flags', { query: { projectId: run, status: 'resolved' } });
    expect(closedFlags.flags.length === 1 && (await tool(viewer, 'list_project_deduction_flags', { query: { projectId: run } })).flags.length === 0,
      'MCP open/resolved filters work').toBe(true);
    expect((await req('/api/integrations/projects/deduct', { ...revert, eventId: undefined })).status, 'revert requires an event id').toBe(400);
    const conflictBody = event('event-conflict', { projectItemId: first.projectItemId, eventKind: 'revert', eventId: revert.eventId, fromStatus: 'Van', toStatus: 'Inventory' });
    expect((await req('/api/integrations/projects/deduct', conflictBody)).status, 'event id cannot be reused for another project item').toBe(409);

    const packoutFolder = await mobileFolder('packout');
    const packoutItem = await addItem(packoutFolder.id, `TEST Auto Deduct Packout ${short}`, 10);
    let r = await deduct(event('packout', { itemName: packoutItem.name }));
    expect(r.result === 'needs_review' && r.ledger.reason === 'packout_stock' && (await qty(packoutItem.id)) === 10, 'packout-only match never deducts').toBe(true);
    const warehouseFallback = await addItem(folder.id, vanOnly.name, 10);
    const explicitlyVan = await tool(technician, 'link_project_item', { data: { projectItemId: vanEvent.projectItemId, inventoryItemId: vanOnly.id } });
    expect(explicitlyVan.result === 'needs_review' && explicitlyVan.ledger.reason === 'van_stock' &&
      (await qty(vanOnly.id)) === 10 && (await qty(warehouseFallback.id)) === 10, 'explicit van mapping cannot fall back to warehouse').toBe(true);
    const vanReservedCompetitor = await addItem(vanFolder.id, widget.name, 10);
    const reservedPriority = event('reserved-before-link', { itemName: widget.name });
    const priority = await tool(admin, 'link_project_item', { data: { projectItemId: reservedPriority.projectItemId, inventoryItemId: widget.id } });
    expect(priority.result, 'pre-linking does not create or execute a deduction').toBe('linked');
    const priorityResult = await deduct(reservedPriority);
    expect(priorityResult.ledger.inventoryItemId === reserved.id && (await qty(reserved.id)) === 1 && (await qty(widget.id)) === 6,
      'reserved copy takes priority even when an outside explicit link exists').toBe(true);
    expect(await qty(vanReservedCompetitor.id), 'reserved copy also wins over mixed van/warehouse candidates').toBe(10);
    const packoutMixedWarehouse = await addItem(folder.id, packoutItem.name, 10);
    r = await deduct(event('packout-mixed', { itemName: packoutItem.name }));
    expect(r.result === 'needs_review' && r.ledger.reason === 'van_vs_warehouse' &&
      (await qty(packoutItem.id)) === 10 && (await qty(packoutMixedWarehouse.id)) === 10, 'packout is mobile stock for mixed-location review').toBe(true);

    orphan = event('orphan-revert', { eventKind: 'revert', fromStatus: 'vAn', toStatus: 'INVENTORY', quantity: undefined });
    const orphanReplays = await Promise.all(Array.from({ length: 5 }, async () => {
      const response = await req('/api/integrations/projects/deduct', orphan);
      expect(response.status, 'concurrent initial orphan reverts accepted').toBe(200);
      return response.json();
    }));
    expect(orphanReplays.every((x) => x.result === 'ignored_no_deduction' && x.ledger === null && x.flag === null) &&
      (await db.select().from(flags).where(eq(flags.projectItemId, orphan.projectItemId))).length === 0,
    'concurrent orphan reverts are ignored without any flag').toBe(true);
    expect((await db.select().from(deductions).where(eq(deductions.projectItemId, orphan.projectItemId))).length,
      'orphan revert never consumes a lifetime deduction key').toBe(0);
    const minimalRevert = await (await req('/api/integrations/projects/deduct', {
      eventKind: 'revert', eventId: `${run}-minimal-revert`, projectItemId: first.projectItemId,
      fromStatus: 'On-Site', toStatus: 'Inventory', actorName: 'ZZ TEST Projects Integration',
    })).json();
    expect(minimalRevert.result === 'flagged_for_review' && minimalRevert.flag.details.projectId === run &&
      minimalRevert.flag.ledgerId === scenarios[0]!.ledgerId && (await qty(widget.id)) === 6,
    'minimal On-Site revert recovers original project context without restoring stock').toBe(true);
    const invalidRevert = event('invalid-revert', { eventKind: 'revert', fromStatus: 'Ordered', toStatus: 'Inventory' });
    const invalidResponse = await (await req('/api/integrations/projects/deduct', invalidRevert)).json();
    expect(invalidResponse.result === 'ignored_no_deduction' && invalidResponse.flag === null &&
      (await db.select().from(flags).where(eq(flags.sourceEventId, invalidRevert.eventId))).length === 0,
    'a revert without an applied deduction cannot create a review flag').toBe(true);
  });

  it('one-open-flag lifecycle: stock stays 8 through every revert, resolve, duplicate and race', async () => {
    const cycleItem = await addItem(folder.id, `TEST Auto Deduct Flag Cycle ${short}`, 10);
    const cycleEvent = event('flag-cycle', { itemName: cycleItem.name, quantity: 2 });
    const cycleDeduction = await deduct(cycleEvent);
    const cycleAfterDeduction = (await db.select().from(items).where(eq(items.id, cycleItem.id)))[0];
    const stockUnchanged = async () => expect(await qty(cycleItem.id), 'stock never changes during flag lifecycle').toBe(8);
    await stockUnchanged();
    async function cycleRevert(eventId: string, fromStatus = 'Van') {
      const response = await req('/api/integrations/projects/deduct', {
        ...cycleEvent, eventKind: 'revert', eventId: `${run}-${eventId}`, quantity: undefined, fromStatus, toStatus: 'Inventory',
      });
      expect(response.status, 'lifecycle revert returns 200').toBe(200);
      return response.json();
    }
    async function cycleCounts() {
      return {
        flags: (await db.select().from(flags).where(eq(flags.projectItemId, cycleEvent.projectItemId))).length,
        audits: (await db.select().from(auditLogs).where(sql`${auditLogs.afterValues}->>'projectItemId' = ${cycleEvent.projectItemId}`)).length,
      };
    }
    const flag1 = await cycleRevert('cycle-event-1');
    expect(flag1.result, 'first revert opens flag 1').toBe('flagged_for_review');
    await stockUnchanged();
    await tool(technician, 'resolve_project_deduction_flag', { flagId: flag1.flag.id });
    await stockUnchanged();
    const closedCounts = await cycleCounts();
    const oldReplayBefore = await cycleRevert('cycle-event-1');
    expect(oldReplayBefore.result === 'already_flagged' && !!oldReplayBefore.flag.resolvedAt &&
      JSON.stringify(await cycleCounts()) === JSON.stringify(closedCounts), 'resolved event never reopens a flag even when none is open').toBe(true);
    await stockUnchanged();
    // EVERY revert to Inventory after an applied deduction, not a from-status allowlist.
    const flag2 = await cycleRevert('cycle-event-2', 'Ordered');
    expect(flag2.result === 'flagged_for_review' && flag2.flag.id !== flag1.flag.id, 'new revert after resolution opens flag 2').toBe(true);
    await stockUnchanged();
    const openCounts = await cycleCounts();
    const whileOpen = await cycleRevert('cycle-event-suppressed');
    expect(whileOpen.result === 'already_flagged' && whileOpen.flag.id === flag2.flag.id &&
      JSON.stringify(await cycleCounts()) === JSON.stringify(openCounts), 'new event while flag 2 is open inserts no flag or audit').toBe(true);
    await stockUnchanged();
    const oldReplayDuring = await cycleRevert('cycle-event-1');
    expect(oldReplayDuring.flag.id === flag1.flag.id && !!oldReplayDuring.flag.resolvedAt &&
      JSON.stringify(await cycleCounts()) === JSON.stringify(openCounts), 'old event stays attached to its resolved flag, not the later open flag').toBe(true);
    await stockUnchanged();
    await tool(admin, 'resolve_project_deduction_flag', { flagId: flag2.flag.id });
    await stockUnchanged();
    const suppressedCounts = await cycleCounts();
    const suppressedReplay = await cycleRevert('cycle-event-suppressed');
    expect(suppressedReplay.result === 'already_flagged' && suppressedReplay.flag.id === flag2.flag.id &&
      !!suppressedReplay.flag.resolvedAt && JSON.stringify(await cycleCounts()) === JSON.stringify(suppressedCounts),
    'suppressed event is remembered and cannot open a flag after resolution').toBe(true);
    await stockUnchanged();
    const sameEvents = await Promise.all(Array.from({ length: 5 }, () => cycleRevert('cycle-same-event')));
    expect(sameEvents.filter((x) => x.result === 'flagged_for_review').length === 1 &&
      sameEvents.filter((x) => x.result === 'already_flagged').length === 4 &&
      new Set(sameEvents.map((x) => x.flag.id)).size === 1, 'five concurrent resends with none open create exactly one flag').toBe(true);
    const flag3 = sameEvents.find((x) => x.result === 'flagged_for_review');
    await stockUnchanged();
    await tool(technician, 'resolve_project_deduction_flag', { flagId: flag3.flag.id });
    await stockUnchanged();
    const differentEvents = await Promise.all(Array.from({ length: 5 }, (_, i) => cycleRevert(`cycle-different-${i}`)));
    expect(differentEvents.filter((x) => x.result === 'flagged_for_review').length === 1 &&
      differentEvents.filter((x) => x.result === 'already_flagged').length === 4 &&
      new Set(differentEvents.map((x) => x.flag.id)).size === 1, 'five concurrent different events create exactly one open flag').toBe(true);
    const flag4 = differentEvents.find((x) => x.result === 'flagged_for_review');
    await stockUnchanged();
    const cycleFlags = await db.select().from(flags).where(eq(flags.projectItemId, cycleEvent.projectItemId));
    expect(cycleFlags.length === 4 && cycleFlags.filter((f) => f.resolvedAt === null).length === 1, 'lifecycle has four historical flags but only one open').toBe(true);
    const bypassValues = { projectItemId: cycleEvent.projectItemId, kind: 'revert' as const,
      ledgerId: cycleDeduction.ledger.id, fromStatus: 'Van', toStatus: 'Inventory', sourceEventId: `${run}-db-constraint-check` };
    expect((await db.insert(flags).values(bypassValues).onConflictDoNothing().returning()).length,
      'partial unique index blocks a second open flag even without receiver locks').toBe(0);
    expect((await db.insert(flags).values({ ...bypassValues, projectItemId: `${run}-other-item`, sourceEventId: flag4.flag.sourceEventId })
      .onConflictDoNothing().returning()).length, 'source_event_id unique constraint remains enforced').toBe(0);
    const noDeduction = await (await req('/api/integrations/projects/deduct', { ...orphan, eventId: `${run}-no-deduction-again` })).json();
    expect(noDeduction.result === 'ignored_no_deduction' && noDeduction.flag === null, 'no applied deduction returns ignored_no_deduction').toBe(true);
    await stockUnchanged();
    for (const pendingId of [vanEvent.projectItemId, `${run}-ordered`]) {
      const ignoredPending = await (await req('/api/integrations/projects/deduct', {
        ...orphan, projectItemId: pendingId, eventId: `${run}-pending-revert-${pendingId}`,
      })).json();
      expect(ignoredPending.result === 'ignored_no_deduction' && ignoredPending.flag === null, 'needs_review and ignored ledgers are not applied deductions').toBe(true);
    }
    const finalCycleLedger = (await db.select().from(deductions).where(eq(deductions.id, cycleDeduction.ledger.id)))[0];
    expect(JSON.parse(JSON.stringify(finalCycleLedger)), 'flag operations never rewrite the lifetime deduction ledger').toEqual(cycleDeduction.ledger);
    expect((await db.select().from(items).where(eq(items.id, cycleItem.id)))[0], 'flag operations never write inventory, including its timestamps').toEqual(cycleAfterDeduction);
  });

  it('one audit per applied ledger, flag and resolution; pre-existing inventory rows unchanged', async () => {
    const ledger = await db.select().from(deductions).where(eq(deductions.projectId, run));
    const runFlags = await db.select().from(flags).where(sql`${flags.details}->>'projectId' = ${run}`);
    const audits = await db.select().from(auditLogs).where(sql`${auditLogs.afterValues}->>'projectId' = ${run}`);
    for (const audit of audits) ex.track('audit_logs', audit.id);
    for (const row of ledger) {
      const associated = audits.filter((a: any) => a.action === 'project_deduction' && a.afterValues.projectItemId === row.projectItemId);
      expect(associated.length, 'one and only one audit per applied ledger, zero for unapplied').toBe(row.result === 'applied' ? 1 : 0);
    }
    expect(audits.filter((a) => a.action === 'project_deduction_revert_flag').length, 'one revert audit per flag').toBe(runFlags.length);
    expect(audits.filter((a) => a.action === 'project_deduction_flag_resolved').length, 'one resolution audit per resolved flag despite repeats')
      .toBe(runFlags.filter((f) => f.resolvedAt !== null).length);
    for (const table of tableNames) {
      expect(await fingerprint(table, ex.get(table)), `pre-existing inventory.${table} rows remain byte-for-byte unchanged`).toEqual(baseline[table]);
    }
  });
});

async function mobileFolder(type: 'van' | 'packout') {
  const [mobileLocation] = await db.insert(locations).values({
    name: `ZZ TEST Auto Deduct ${type === 'van' ? 'Van Stock' : 'Packout'} ${short}`, type, slug: `${run}-${type}`,
  }).returning();
  ex.track('locations', mobileLocation!.id);
  const [mobile] = await db.insert(folders).values({ name: 'ZZ TEST Auto Deduct', locationId: mobileLocation!.id, slug: `${run}-${type}-folder` }).returning();
  ex.track('folders', mobile!.id);
  return mobile!;
}
