// The old Projects receiver stays compatible with historical ledgers and
// review flags. Only an explicit staging transaction may consume stock.
import { beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { eq, sql } from 'drizzle-orm';
import { db } from '../../../server/inventory/db';
import { locations, folders, items, auditLogs, projectInventoryDeductions as deductions, projectDeductionFlags as flags } from '@shared/schema/inventory';
import { projects, items as projectItems, inventoryDeductionOutbox } from '@shared/schema/projects';
import { projectDeductionSchema } from '@shared/inventory/project-deductions';
import { app } from '../helpers';
import { botUser, Exclusions, fingerprint, inventoryTables, receiver, resetInventory, tool, toolNames } from './support';

const run = `zz-auto-deduct-${randomUUID()}`;
const short = run.slice(-8);
const ex = new Exclusions();
let tableNames: string[] = [];
let baseline: Record<string, { count: number; digest: string }> = {};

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
  return r.json();
}
async function qty(id: string) {
  return (await db.select({ quantity: items.quantity }).from(items).where(eq(items.id, id)))[0]!.quantity;
}
async function addItem(folderId: string, name: string, quantity: number | null, extra: object = {}) {
  const [item] = await db.insert(items).values({ folderId, name, category: 'equipment', quantity, ...extra } as typeof items.$inferInsert).returning();
  ex.track('items', item!.id);
  return item!;
}
async function historical(body: Record<string, any>, item: typeof items.$inferSelect, result: 'applied' | 'needs_match' | 'needs_review' | 'ignored') {
  const [ledger] = await db.insert(deductions).values({
    projectItemId: body.projectItemId, projectId: body.projectId, projectName: body.projectName,
    itemName: body.itemName, inventoryItemId: item.id, requestedQty: body.quantity, sourceEventId: body.eventId,
    fromStatus: body.fromStatus, toStatus: body.toStatus, result, attempts: 1,
    qtyBefore: result === 'applied' ? item.quantity! + body.quantity : item.quantity, qtyAfter: item.quantity,
  }).returning();
  return ledger!;
}

let admin = '', technician = '', viewer = '';
let folder: typeof folders.$inferSelect;
let widget: typeof items.$inferSelect;
let first: Record<string, any>, pending: Record<string, any>, orphan: Record<string, any>;

beforeAll(async () => {
  await resetInventory();
  admin = (await botUser('admin', `ZZ TEST Auto Deduct admin ${short}`)).token;
  technician = (await botUser('technician', `ZZ TEST Auto Deduct technician ${short}`)).token;
  viewer = (await botUser('viewer', `ZZ TEST Auto Deduct viewer ${short}`)).token;
  tableNames = await inventoryTables();
  baseline = Object.fromEntries(await Promise.all(tableNames.map(async (t) => [t, await fingerprint(t)])));
});

describe('Projects deduction receiver (project-deductions)', () => {
  it('does not deduct on any legacy delivery, even with exact stock and concurrent retries', async () => {
    const [location] = await db.insert(locations).values({ name: 'ZZ TEST Auto Deduct', type: 'warehouse', slug: `${run}-warehouse` }).returning();
    ex.track('locations', location!.id);
    [folder] = (await db.insert(folders).values({ name: 'ZZ TEST Auto Deduct', locationId: location!.id, slug: `${run}-folder` }).returning()) as [typeof folder];
    ex.track('folders', folder.id);
    widget = await addItem(folder.id, `TEST Widget ${short}`, 10, { barcode: `${run}-sku` });
    for (const toStatus of ['Van', 'Onsite', 'On-Site', 'Installed', 'Locker', 'Staged']) {
      const body = event(toStatus, { itemName: widget.name, modelPartSku: widget.barcode, quantity: 2, toStatus });
      const results = await Promise.all(Array.from({ length: 5 }, () => deduct(body)));
      for (const r of results) expect(r).toMatchObject({ result: 'ignored', stockChanged: false, ledger: null });
    }
    expect(await qty(widget.id)).toBe(10);
    expect(await db.select().from(deductions)).toEqual([]);
    expect(await db.select().from(auditLogs).where(eq(auditLogs.entityId, widget.id))).toEqual([]);
  });

  it('reads historical results without applying pending matches when retried or linked', async () => {
    first = event('first', { itemName: widget.name, quantity: 2 });
    const prior = await historical(first, widget, 'applied');
    pending = event('pending', { itemName: widget.name, quantity: 2 });
    const unresolved = await historical(pending, widget, 'needs_match');
    const replay = await deduct({ ...first, quantity: 8 });
    expect(replay).toMatchObject({ result: 'already_processed', ledger: { id: prior.id, requestedQty: 2 } });
    const results = await Promise.all([
      deduct(pending),
      tool(admin, 'retry_project_deduction', { projectItemId: pending.projectItemId }),
      tool(technician, 'link_project_item', { data: { projectItemId: pending.projectItemId, inventoryItemId: widget.id } }),
    ]);
    expect(results.map(r => r.result)).toEqual(['ignored', 'ignored', 'linked']);
    for (const r of results) expect(r).toMatchObject({ stockChanged: false, ledger: { id: unresolved.id } });
    expect(await db.select().from(deductions).where(eq(deductions.projectItemId, pending.projectItemId))).toEqual([unresolved]);
    expect(await qty(widget.id)).toBe(10);
  });

  it('ignores legacy status deliveries for a project line, including old retries and deleted lines', async () => {
    const stock = await addItem(folder.id, `Staging test ${short}`, 10);
    const body = event('current-project', { itemName: stock.name, quantity: 2 });
    await db.insert(projects).values({ id: run, name: body.projectName });
    await db.insert(projectItems).values({
      id: body.projectItemId, projectId: run, itemName: stock.name,
      lastUpdatedStatus1: 'Inventory', inBinReady: 'No', qtyRequired: 2,
    });
    const legacy = async (overrides = {}) => {
      const response = await req('/api/integrations/projects/deduct', { ...body, ...overrides });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ result: 'ignored' });
    };
    await Promise.all(['Van', 'Onsite', 'On-Site', 'Installed', 'Staged'].map(toStatus => legacy({ toStatus })));
    const ledgerForLine = () => db.select().from(deductions).where(eq(deductions.projectItemId, body.projectItemId));
    expect(await ledgerForLine()).toEqual([]);
    const [pending] = await db.insert(deductions).values({
      projectItemId: body.projectItemId, projectId: run, itemName: stock.name,
      fromStatus: 'Inventory', toStatus: 'Van', requestedQty: 2, attempts: 1, result: 'needs_review',
    }).returning();
    await Promise.all([
      tool(technician, 'link_project_item', { data: { projectItemId: body.projectItemId, inventoryItemId: stock.id } }),
      tool(admin, 'retry_project_deduction', { projectItemId: body.projectItemId }),
      legacy(),
    ]);
    await db.insert(inventoryDeductionOutbox).values({
      projectItemId: body.projectItemId, projectId: run, fromStatus: 'Inventory', toStatus: 'Van', payload: body,
    });
    await db.delete(projects).where(eq(projects.id, run));
    await legacy();
    expect(await ledgerForLine()).toEqual([pending]);
    expect(await qty(stock.id)).toBe(10);
    expect(await db.select().from(auditLogs).where(eq(auditLogs.entityId, stock.id))).toEqual([]);
  });

  it('MCP tools: retries, filtered reads and role restrictions; HTTP key and body validation', async () => {
    const filtered = await tool(viewer, 'list_project_deductions', { query: { result: 'needs_match', projectId: run } });
    expect(filtered.deductions.map((row: any) => row.projectItemId)).toEqual([pending.projectItemId]);
    for (const [token, writeAllowed] of [[viewer, false], [technician, true], [admin, true]] as const) {
      const available = await toolNames(token);
      expect(available, 'all roles can list deductions').toContain('inventory_list_project_deductions');
      expect(available.includes('inventory_link_project_item') === writeAllowed &&
        available.includes('inventory_retry_project_deduction') === writeAllowed &&
        available.includes('inventory_resolve_project_deduction_flag') === writeAllowed &&
        available.includes('inventory_list_project_deduction_flags'), 'MCP mutation role restrictions').toBe(true);
    }
    const viaHttp = await request(app).post('/api/inventory/integrations/projects/links').set('Authorization', `Bearer ${viewer}`)
      .send({ projectItemId: pending.projectItemId, inventoryItemId: widget.id });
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
    expect(nullableResponse).toMatchObject({ result: 'ignored', ledger: null });
    expect(await qty(nullableWidget.id)).toBe(10);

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

  it('never treats a link, barcode, name or stock unit as proof of staging', async () => {
    for (const [label, extra] of [
      ['sundry', { category: 'consumable', sundryTrackingMode: 'status', consumableStatus: 'good' }],
      ['wire', { category: 'wire', wireLengthFt: '100' }],
      ['null', {}], ['quantity', {}],
    ] as const) {
      const item = await addItem(folder.id, `TEST Auto Deduct ${label} ${short}`, label === 'null' ? null : 10, extra);
      const delivery = event(label, { itemName: item.name });
      const linked = await tool(technician, 'link_project_item', { data: { projectItemId: delivery.projectItemId, inventoryItemId: item.id } });
      expect(linked).toMatchObject({ result: 'linked', stockChanged: false, ledger: null });
      expect(await deduct(delivery)).toMatchObject({ result: 'ignored', stockChanged: false, ledger: null });
      expect(await qty(item.id)).toBe(item.quantity);
    }
  });

  it('retains historical revert flags, permissions and orphan handling', async () => {
    const installed = await addItem(folder.id, `TEST Auto Deduct Installed ${short}`, 7);
    const installedEvent = event('installed', { itemName: installed.name, quantity: 3, toStatus: 'iNsTaLlEd' });
    await historical(installedEvent, installed, 'applied');
    const installedReplay = await deduct(installedEvent);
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
      minimalRevert.flag.ledgerId === minimalRevert.ledger.id && (await qty(widget.id)) === 10,
    'minimal On-Site revert recovers original project context without restoring stock').toBe(true);
    const invalidRevert = event('invalid-revert', { eventKind: 'revert', fromStatus: 'Ordered', toStatus: 'Inventory' });
    const invalidResponse = await (await req('/api/integrations/projects/deduct', invalidRevert)).json();
    expect(invalidResponse.result === 'ignored_no_deduction' && invalidResponse.flag === null &&
      (await db.select().from(flags).where(eq(flags.sourceEventId, invalidRevert.eventId))).length === 0,
    'a revert without an applied deduction cannot create a review flag').toBe(true);
  });

  it('one-open-flag lifecycle: stock stays 8 through every revert, resolve, duplicate and race', async () => {
    const cycleItem = await addItem(folder.id, `TEST Auto Deduct Flag Cycle ${short}`, 8);
    const cycleEvent = event('flag-cycle', { itemName: cycleItem.name, quantity: 2 });
    await historical(cycleEvent, cycleItem, 'applied');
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
    const ordered = event('ordered', { fromStatus: 'Ordered' });
    await historical(ordered, widget, 'ignored');
    for (const pendingId of [pending.projectItemId, ordered.projectItemId]) {
      const ignoredPending = await (await req('/api/integrations/projects/deduct', {
        ...orphan, projectItemId: pendingId, eventId: `${run}-pending-revert-${pendingId}`,
      })).json();
      expect(ignoredPending.result === 'ignored_no_deduction' && ignoredPending.flag === null, 'needs_match and ignored ledgers are not applied deductions').toBe(true);
    }
    const finalCycleLedger = (await db.select().from(deductions).where(eq(deductions.id, cycleDeduction.ledger.id)))[0];
    expect(JSON.parse(JSON.stringify(finalCycleLedger)), 'flag operations never rewrite the lifetime deduction ledger').toEqual(cycleDeduction.ledger);
    expect((await db.select().from(items).where(eq(items.id, cycleItem.id)))[0], 'flag operations never write inventory, including its timestamps').toEqual(cycleAfterDeduction);
  });

  it('no new deductions, one audit per flag and resolution, and pre-existing inventory unchanged', async () => {
    const runFlags = await db.select().from(flags).where(sql`${flags.details}->>'projectId' = ${run}`);
    const audits = await db.select().from(auditLogs).where(sql`${auditLogs.afterValues}->>'projectId' = ${run} or ${auditLogs.afterValues}->>'projectItemId' like ${run + '-%'}`);
    for (const audit of audits) ex.track('audit_logs', audit.id);
    expect(audits.filter(a => a.action === 'project_deduction')).toHaveLength(0);
    expect(audits.filter(a => a.action === 'project_item_link').length).toBeGreaterThan(0);
    expect(audits.filter((a) => a.action === 'project_deduction_revert_flag').length, 'one revert audit per flag').toBe(runFlags.length);
    expect(audits.filter((a) => a.action === 'project_deduction_flag_resolved').length, 'one resolution audit per resolved flag despite repeats')
      .toBe(runFlags.filter((f) => f.resolvedAt !== null).length);
    for (const table of tableNames) {
      expect(await fingerprint(table, ex.get(table)), `pre-existing inventory.${table} rows remain byte-for-byte unchanged`).toEqual(baseline[table]);
    }
  });
});
