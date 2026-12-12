// Rack Builder inside ProTech OS (docs/features/rack-builder.md, RCK-001..113). Ported as it is (decision D-08).
// The first half ports the app's own tests (artifacts/api-server/src/lib/*.test.mjs) unchanged in substance;
// the second half drives the API under /api/rackbuilder with ProTech OS logins and module access levels.
// Nothing here reaches an outside host: D-Tools Cloud is a stubbed fetch, OpenAI is a fake client, and files
// go to an in-memory store.
import assert from 'node:assert/strict';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import sharp from 'sharp';
import ExcelJS from 'exceljs';
import { PDFParse } from 'pdf-parse';
import { eq } from 'drizzle-orm';
import { createUser, db, loggedIn, resetDb } from './helpers';
import { setStorage, type FileStorage } from '../../server/platform/files';
import { resetEnvCache } from '../../server/env';
import { listJobs } from '../../server/platform/jobs';
import { validateRack } from '../../server/rackbuilder/lib/validation';
import { saveInput, nextVersion, afterRackChangeStatus, duplicatedProjectStatus, emptySummary, mergeSummary } from '../../server/rackbuilder/lib/version-policy';
import { selectSnapshots, inspectCapturedDoc } from '../../server/rackbuilder/lib/snapshot-validation';
import { collectSearchedProjects, mapCloudProject } from '../../server/rackbuilder/lib/dtools-cloud';
import { assertComparisonRows, minimumPlaced, resolveComparison, snapshotComparisonRows } from '../../server/rackbuilder/lib/proposal-comparison';
import { planRack, suggestMatches, checkQuantities } from '../../server/rackbuilder/lib/proposal-planner';
import { tableRows, parseSpreadsheet, parseSpreadsheetWithHeaders, checkXlsxZip, pdfText } from '../../server/rackbuilder/lib/proposal-parsing';
import { officialUrl, publicAddress, imageCandidates } from '../../server/rackbuilder/lib/official-images';
import { verifyBytes, canReadAsset } from '../../server/rackbuilder/lib/private-assets';
import { withArtworkWorkerLock } from '../../server/rackbuilder/lib/artwork-lock';
import { trimArtwork, wakeArtworkWorker } from '../../server/rackbuilder/lib/artwork-worker';
import { templateInput, standardsInput, diffDocs, reviewLayout, eligibleReason, consumeLayoutTray, acceptedRackVersion } from '../../server/rackbuilder/lib/rack-layout';
import { rackNotice, renderExportPdf } from '../../server/rackbuilder/lib/export-pdf';
import { setOpenAIClient, type OpenAIClient } from '../../server/rackbuilder/lib/openai';
import { seedStarterDevices } from '../../server/rackbuilder/lib/seed';
import { roleFor } from '../../server/rackbuilder/lib/auth';
import { devices as devicesTable, projects as projectsTable, rackVersions, aiUsage } from '@shared/schema/rackbuilder';

const API = '/api/rackbuilder';

// ---------------------------------------------------------------------------------------------------------
// Ported unit tests: validation (phase2.test.mjs)
// ---------------------------------------------------------------------------------------------------------
const vdevice = (id: string, overrides: Record<string, unknown> = {}) => ({
  id, ru: 1, width: 'full', depthIn: 12, weightLb: 10, watts: 10, btuOverride: null,
  poeDrawW: null, poeBudgetW: null, networkPorts: null, powerCapacityW: null,
  outletCount: null, category: 'networking', model: 'Switch', ...overrides,
}) as any;
const vrack = (placements: any[]) => ({ heightU: 10, depthIn: 18, placements });
const place = (id: string, deviceId: string, uBottom: number, extra = {}) => ({ id, deviceId, uBottom, ...extra });

describe('RCK-034..043 validation rules (app tests phase2.test.mjs)', () => {
  it('RCK-004/Q7: roles map to module levels (team = edit, admin = manage, view = look only)', () => {
    expect(['none', 'view', 'edit', 'manage'].map((l) => roleFor(l as any))).toEqual([null, 'view', 'team', 'admin']);
  });
  it('overlap, bounds, depth and unknown specs', () => {
    const catalog = new Map([['a', vdevice('a', { depthIn: 20, watts: null, weightLb: null })]]);
    const result = validateRack(vrack([place('1', 'a', 10), place('2', 'a', 10), place('3', 'missing', 1)]), catalog);
    assert.deepEqual(new Set(result.findings.map((f) => f.code)), new Set(['overlap', 'depth', 'unknown_device', 'power_incomplete']));
    assert.equal(result.totals.knownWatts, 0);
    assert.equal(result.totals.unknownWatts, 3);
    assert.equal(result.totals.unknownWeight, 3);
    assert.equal(validateRack(vrack([place('1', 'a', 11)]), catalog).findings.some((f) => f.code === 'bounds'), true);
  });
  it('half-width lanes and amplifier ventilation warning', () => {
    const catalog = new Map([['a', vdevice('a', { width: 'half', category: 'amplification' })], ['b', vdevice('b', { width: 'half' })]]);
    const sideBySide = validateRack(vrack([place('a', 'a', 1, { side: 'left' }), place('b', 'b', 1, { side: 'right' })]), catalog);
    assert.equal(sideBySide.valid, true);
    const above = validateRack(vrack([place('a', 'a', 1, { side: 'left' }), place('b', 'b', 2, { side: 'left' })]), catalog);
    assert.equal(above.findings.some((f) => f.code === 'amplifier_no_vent_above'), true);
    const noVent = validateRack(vrack([place('a', 'a', 1, { side: 'left' })]), catalog);
    assert.equal(noVent.findings.some((f) => f.message.startsWith('No vent device')), true);
    const missingSide = validateRack(vrack([place('a', 'a', 1)]), catalog);
    assert.equal(missingSide.findings.some((f) => f.code === 'side_required'), true);
    const fullSide = validateRack(vrack([place('x', 'x', 1, { side: 'left' })]), new Map([['x', vdevice('x')]]));
    assert.equal(fullSide.findings.some((f) => f.code === 'invalid_side'), true);
  });
  it('power and PoE budgets, duplicate assignments, heavy-high', () => {
    const catalog = new Map([
      ['source', vdevice('source', { powerCapacityW: 20, poeBudgetW: 5, networkPorts: 2, outletCount: 2 })],
      ['load', vdevice('load', { watts: 15, poeDrawW: 4, weightLb: 50 })],
    ]);
    const result = validateRack({ ...vrack([
      place('s', 'source', 1),
      place('a', 'load', 8, { powerSourceId: 's', outlet: 1, networkSourceId: 's', networkPort: 1 }),
      place('b', 'load', 9, { powerSourceId: 's', outlet: 1, networkSourceId: 's', networkPort: 1 }),
    ]), powerCapacityW: 35 }, catalog);
    for (const code of ['power_capacity', 'poe_capacity', 'duplicate_outlet', 'duplicate_port', 'heavy_high', 'rack_power_capacity'])
      assert.equal(result.findings.some((f) => f.code === code), true, code);
  });
  it('rejects nonexistent, incapable and self-linked sources without counting invalid assignments', () => {
    const catalog = new Map([
      ['load', vdevice('load', { category: 'control', outletCount: 0, networkPorts: 0, powerCapacityW: null })],
      ['source', vdevice('source', { category: 'power', outletCount: 0, networkPorts: 0 })],
    ]);
    const result = validateRack(vrack([
      place('self', 'load', 1, { powerSourceId: 'self', outlet: 1, networkSourceId: 'self', networkPort: 1 }),
      place('s', 'source', 2),
      place('bad', 'load', 3, { powerSourceId: 's', outlet: 1, networkSourceId: 's', networkPort: 1 }),
      place('missing', 'load', 4, { networkSourceId: 'absent', networkPort: 1 }),
    ]), catalog);
    for (const code of ['power_self_link', 'network_self_link', 'power_source_capability', 'network_source_capability', 'network_source'])
      assert.equal(result.findings.some((f) => f.code === code), true, code);
    assert.equal(result.findings.some((f) => f.code === 'duplicate_outlet' || f.code === 'duplicate_port'), false);
  });
  it('unknown counts and watt draws warn without inventing capacities', () => {
    const catalog = new Map([
      ['p', vdevice('p', { category: 'power', outletCount: null, watts: 0 })],
      ['n', vdevice('n', { category: 'networking', networkPorts: null, watts: 0 })],
      ['load', vdevice('load', { category: 'control', watts: null, poeDrawW: null })],
    ]);
    const result = validateRack(vrack([
      place('p', 'p', 1), place('n', 'n', 2),
      place('load', 'load', 3, { powerSourceId: 'p', outlet: 50, networkSourceId: 'n', networkPort: 50 }),
    ]), catalog);
    assert.equal(result.valid, true);
    for (const code of ['outlet_count_unknown', 'port_count_unknown', 'power_incomplete', 'power_assignment_incomplete', 'poe_assignment_incomplete'])
      assert.equal(result.findings.some((f) => f.code === code), true, code);
    assert.equal(result.totals.unknownWatts, 1);
  });
  it('pure validator rejects invalid rack dimensions and noninteger coordinates', () => {
    const catalog = new Map([['a', vdevice('a')]]);
    for (const changes of [{ heightU: 1.5 }, { heightU: 0 }, { depthIn: NaN }, { depthIn: -1 }, { powerCapacityW: -1 }, { heavyThresholdLb: Infinity }]) {
      const result = validateRack({ ...vrack([]), ...changes }, catalog);
      assert.equal(result.valid, false);
      assert.equal(result.findings[0]!.code, 'invalid_rack');
    }
    for (const placement of [place('x', 'a', 1.5), place('x', 'a', NaN), place('x', 'a', 1, { outlet: 0 }), place('x', 'a', 1, { networkPort: 1.5 })]) {
      const result = validateRack(vrack([placement]), catalog);
      assert.equal(result.valid, false);
      assert.equal(result.findings.some((f) => f.code === 'invalid_coordinate'), true);
    }
    const dup = validateRack(vrack([place('x', 'a', 1), place('x', 'a', 5)]), catalog);
    assert.equal(dup.findings.some((f) => f.code === 'duplicate_placement_id'), true);
  });
  it('RCK-038: BTU uses the override, else watts × 3.412141633', () => {
    const catalog = new Map([['a', vdevice('a', { watts: 100 })], ['b', vdevice('b', { watts: 100, btuOverride: 50 })]]);
    const result = validateRack(vrack([place('1', 'a', 1), place('2', 'b', 2)]), catalog);
    expect(result.totals.knownBtu).toBeCloseTo(341.2141633 + 50, 6);
    expect(result.totals.knownWatts).toBe(200);
  });
  it('RCK-035: unknown RU or width is an unknown_size error', () => {
    const catalog = new Map([['a', vdevice('a', { width: null })], ['b', vdevice('b', { ru: null })]]);
    const result = validateRack(vrack([place('1', 'a', 1), place('2', 'b', 3)]), catalog);
    expect(result.findings.filter((f) => f.code === 'unknown_size')).toHaveLength(2);
  });
});

// ---------------------------------------------------------------------------------------------------------
// Ported unit tests: versions and snapshots (phase3.test.mjs)
// ---------------------------------------------------------------------------------------------------------
const doc3 = {
  version: 1, rack: { id: 'local-rack', name: 'Rack', heightU: 12, type: 'floor', depthIn: 24 },
  devices: [{ id: 'place-1', modelId: 'old-sample-id', name: 'Legacy device', uBottom: 1 }],
} as any;
describe('RCK-044/045/056/058 saved versions (app tests phase3.test.mjs)', () => {
  it('full frontend document and save contract reject arbitrary identity/history fields at every level', () => {
    const input = { expectedVersion: 0, doc: doc3, unverifiedDraft: true };
    assert.equal(saveInput.safeParse(input).success, true);
    for (const extra of [
      { ...input, actorId: 'forged' },
      { ...input, source: 'ai' },
      { ...input, version: 99 },
      { ...input, doc: { ...doc3, approved: true } },
      { ...input, doc: { ...doc3, rack: { ...doc3.rack, actorId: 'forged' } } },
      { ...input, doc: { ...doc3, devices: [{ ...doc3.devices[0], version: 88 }] } },
    ]) assert.equal(saveInput.safeParse(extra).success, false);
    assert.equal(saveInput.safeParse({ ...input, doc: { ...doc3, devices: Array(501).fill(doc3.devices[0]) } }).success, false);
  });
  it('optimistic version increments are sequential and stale saves cannot allocate a version', () => {
    assert.equal(nextVersion(1, 1), 2);
    assert.equal(nextVersion(2, 1), null);
    assert.equal(nextVersion(3, 3), 4);
    assert.equal(nextVersion(3, 999), null);
    assert.equal(afterRackChangeStatus('approved'), 'as-built');
    assert.equal(afterRackChangeStatus('design'), 'design');
    assert.deepEqual((['preliminary', 'design', 'approved', 'as-built'] as const).map(duplicatedProjectStatus),
      ['preliminary', 'design', 'preliminary', 'preliminary']);
  });
  it('missing models and overlapping placements have errors, not approval-ready snapshots', () => {
    const noCatalog = validateRack({ heightU: 12, depthIn: 24, placements: [{ id: 'place-1', deviceId: 'old-sample-id', uBottom: 1 }] }, new Map());
    assert.equal(noCatalog.valid, false);
    assert.equal(noCatalog.findings[0]!.code, 'unknown_device');
    const model = { id: 'a', ru: 2, width: 'full', depthIn: 12, watts: null, btuOverride: null,
      weightLb: null, poeDrawW: null, poeBudgetW: null, networkPorts: null, powerCapacityW: null,
      outletCount: null, category: 'control', model: 'A' } as any;
    const result = validateRack({ heightU: 12, depthIn: 24, placements: [
      { id: 'one', deviceId: 'a', uBottom: 2 }, { id: 'two', deviceId: 'a', uBottom: 3 },
    ] }, new Map([['a', model]]));
    assert.equal(result.valid, false);
    assert.equal(result.findings.some((f) => f.code === 'overlap'), true);
    assert.equal(result.totals.unknownWatts, 2);
  });
  it('RCK-046 project aggregation sums known values separately from unknown counts', () => {
    const total = mergeSummary(emptySummary(), { ...emptySummary(), knownWatts: 50, unknownWatts: 1, knownRu: 3 });
    mergeSummary(total, { ...emptySummary(), knownWatts: 25, unknownWatts: 2, unknownRu: 1 });
    assert.deepEqual([total.knownWatts, total.unknownWatts, total.knownRu, total.unknownRu], [75, 3, 3, 1]);
  });
  it('resave and approval use captured specs, not revised catalog dimensions', () => {
    const captured = { id: 'model', manufacturer: 'Maker', model: 'One', category: 'control',
      ru: 1, width: 'full', depthIn: 12, weightLb: 8, watts: 25, btuOverride: null,
      poeDrawW: null, poeBudgetW: null, networkPorts: null, powerCapacityW: null,
      outletCount: null, rackMountable: true, requiredRackKit: null, productUrl: null,
      notes: null, verified: true, archived: false, missing: false } as any;
    const revised = { ...captured, ru: 20, depthIn: 30, watts: 250 };
    const existing = { ...doc3, devices: [
      { id: 'first', modelId: 'model', name: 'One', uBottom: 1 },
      { id: 'second', modelId: 'model', name: 'One', uBottom: 3 },
    ] };
    const saved = selectSnapshots(existing, [captured], [revised]);
    assert.deepEqual(saved, [captured]);
    const checked = inspectCapturedDoc(existing, saved);
    assert.equal(checked.valid, true);
    assert.equal(checked.totals.knownRu, 2);
    assert.equal(checked.totals.knownWatts, 50);
    assert.equal(inspectCapturedDoc(existing, [revised]).valid, false);
    assert.equal(inspectCapturedDoc(existing, []).valid, false);
    assert.equal(inspectCapturedDoc(existing, [{ ...captured, missing: true }]).valid, false);
    const mixed = { ...existing, devices: [...existing.devices, { id: 'third', modelId: 'new', name: 'New', uBottom: 5 }] };
    assert.deepEqual(selectSnapshots(mixed, [captured], [revised, { ...captured, id: 'new' }]).map((s) => s.id), ['model', 'new']);
    // Unknown legacy ids keep their visible name with null specs.
    const legacy = selectSnapshots(doc3, [], []);
    expect(legacy[0]).toMatchObject({ id: 'old-sample-id', model: 'Legacy device', missing: true, ru: null, verified: false });
  });
});

// ---------------------------------------------------------------------------------------------------------
// Ported unit tests: D-Tools Cloud mapping (dtools-cloud.test.mjs)
// ---------------------------------------------------------------------------------------------------------
const cloudId = '11111111-1111-4111-8111-111111111111';
const cloudSource = (items: any[], locations: any[] = []) => ({ id: cloudId, name: 'Project', modifiedDate: null, items, locations });
const product = { id: 10, type: 'Product', model: 'AV-100', brand: 'Acme', quantity: 2, locationId: 1 };
describe('RCK-086..089 D-Tools Cloud mapping (app tests dtools-cloud.test.mjs)', () => {
  it('Cloud preview fingerprint binds actual item IDs, quantities and locations', () => {
    const base = mapCloudProject(cloudSource([product], [{ id: 1, name: 'Rack room' }]), cloudId);
    assert.equal(base.rows[0]!.id, `cloud-${cloudId}-10`);
    assert.equal(base.rows[0]!.location, 'Rack room');
    assert.equal(base.rows[0]!.deviceId, null);
    assert.match(base.fingerprint, /^[a-f0-9]{64}$/);
    assert.notEqual(base.fingerprint, mapCloudProject(cloudSource([{ ...product, quantity: 3 }], [{ id: 1, name: 'Rack room' }]), cloudId).fingerprint);
    assert.notEqual(base.fingerprint, mapCloudProject(cloudSource([{ ...product, id: 11 }], [{ id: 1, name: 'Rack room' }]), cloudId).fingerprint);
    assert.notEqual(base.fingerprint, mapCloudProject(cloudSource([product], [{ id: 1, name: 'Other room' }]), cloudId).fingerprint);
  });
  it('Cloud preview includes physical linked Product lines but excludes non-Product and length-based lines', () => {
    const preview = mapCloudProject(cloudSource([
      product,
      { ...product, id: 11, type: 'Labor' },
      { ...product, id: 12, parentId: 100 },
      { ...product, id: 15, packageId: 100 },
      { ...product, id: 13, isLengthBased: true },
      { ...product, id: 14, model: null, partNumber: null },
    ]), cloudId);
    assert.equal(preview.rows.length, 3);
    assert.ok(preview.warnings.some((w) => w.includes('linked child/add-on')));
    assert.ok(preview.rows.filter((row) => row.matchReason.includes('linked product')).length === 2);
    assert.ok(preview.warnings.some((w) => w.includes('length-based')));
    assert.ok(preview.warnings.some((w) => w.includes('missing locations')));
    assert.ok(preview.warnings.some((w) => w.includes('non-Product')));
  });
  it('Cloud linked add-ons remain distinct from their physical parent without multiplying quantity', () => {
    const preview = mapCloudProject(cloudSource([
      product,
      { ...product, id: 11, model: 'AV-200', quantity: 3, parentId: 10 },
      { ...product, id: 12, model: 'AV-300', quantity: 6, packageId: 10 },
    ], [{ id: 1, name: 'Rack' }]), cloudId);
    assert.deepEqual(preview.rows.map((r) => r.quantity), [2, 3, 6]);
    assert.equal(new Set(preview.rows.map((r) => r.id)).size, 3);
    assert.ok(preview.warnings.some((w) => w.includes('2 linked child/add-on')));
  });
  it('Cloud project search filters only name/number across bounded remote pages before paginating and counting', async () => {
    const make = (i: number, name: string, number: string | null = null) => ({ id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, name, number });
    const entries = Array.from({ length: 55 }, (_, i) => make(i, i === 1 || i === 51 ? 'P-80 rack' : 'Other project', i === 53 ? 'P-80' : null));
    const fetchPage = async (p: number) => ({ projects: entries.slice((p - 1) * 50, p * 50), totalProjects: entries.length });
    const first = await collectSearchedProjects(1, 2, 'P-80', fetchPage);
    assert.equal(first.totalProjects, 3);
    assert.equal(first.projects!.length, 2);
    const second = await collectSearchedProjects(2, 2, 'P-80', fetchPage);
    assert.equal(second.totalProjects, 3);
    assert.equal(second.projects!.length, 1);
    await assert.rejects(collectSearchedProjects(1, 20, 'P-80', async () => ({ projects: entries.slice(0, 50), totalProjects: 1001 })), /more specific search/);
    await assert.rejects(collectSearchedProjects(1, 20, 'P-80', async () => ({ projects: entries.slice(0, 20), totalProjects: 55 })), /incomplete search results/);
  });
  it('empty Cloud preview can be compared against all removed prior lines', () => {
    const empty = mapCloudProject(cloudSource([]), cloudId);
    assert.deepEqual(empty.rows, []);
    assert.match(empty.fingerprint, /^[a-f0-9]{64}$/);
    const previous = mapCloudProject(cloudSource([product]), cloudId);
    assert.deepEqual(resolveComparison(previous.rows, empty.rows, {}, [], [previous.rows[0]!.id]), []);
    assert.throws(() => resolveComparison(previous.rows, [], {}, [], []), /acknowledge/);
  });
});

// ---------------------------------------------------------------------------------------------------------
// Ported unit tests: proposals, files, artwork (proposal.test.mjs)
// ---------------------------------------------------------------------------------------------------------
const prow = (id: string, qty = 1, deviceId: string | null = id) => ({ id, manufacturer: 'Acme', model: id, quantity: qty, location: 'Rack room', deviceId, matchReason: 'reviewed' });
const pdevice = (id: string, fields: Record<string, unknown> = {}) => ({ id, manufacturer: 'Acme', model: id, category: 'Source', ru: 1, depthIn: 12,
  rackMountable: true, width: 'full', weightLb: 1, aliases: [], archived: false, ...fields }) as any;
function simplePdf(pages: number) {
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${Array.from({ length: pages }, (_, i) => `${3 + i * 2} 0 R`).join(' ')}] /Count ${pages} >>`];
  for (let i = 0; i < pages; i++) {
    const text = 'BT /F1 12 Tf 50 700 Td (Acme AMP-100 Quantity 2 Location Equipment Room) Tj ET';
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >> >> /Contents ${4 + i * 2} 0 R >>`,
      `<< /Length ${text.length} >>\nstream\n${text}\nendstream`);
  }
  let output = '%PDF-1.4\n';
  const offsets = [0];
  objects.forEach((object, i) => { offsets.push(Buffer.byteLength(output)); output += `${i + 1} 0 obj\n${object}\nendobj\n`; });
  const xref = Buffer.byteLength(output);
  output += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.slice(1).map((n) => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(output);
}
describe('RCK-080..095 proposal import, files and artwork (app tests proposal.test.mjs)', () => {
  it('reimport requires explicit one-to-one choices even for duplicate models', () => {
    const prior = [prow('old-1', 3), prow('old-2', 2)];
    const incoming = [{ ...prow('new-1', 2), model: 'old-1' }, prow('new-2', 1)];
    assert.throws(() => resolveComparison(prior, incoming, {}, [{ rowId: 'new-1', sourceRowId: 'old-1' }], []), /every new row/);
    assert.throws(() => resolveComparison(prior, incoming, {}, [{ rowId: 'new-1', sourceRowId: 'old-1' }, { rowId: 'new-2', sourceRowId: 'old-1' }], []), /only once/);
    assert.throws(() => resolveComparison(prior, incoming, {}, [{ rowId: 'new-1', sourceRowId: 'old-1' }, { rowId: 'new-2', sourceRowId: null }], []), /acknowledge/);
    const resolved = resolveComparison(prior, incoming, {}, [{ rowId: 'new-1', sourceRowId: 'old-1' }, { rowId: 'new-2', sourceRowId: null }], ['old-2']);
    assert.equal(resolved[0]!.deviceId, prior[0]!.deviceId);
    assert.equal(resolved[1]!.id, 'new-2');
  });
  it('only re-import may compare a header-only file for an explicit complete removal', () => {
    assert.throws(() => tableRows([['Model', 'Quantity']]), /no equipment rows/);
    assert.deepEqual(tableRows([['Model', 'Quantity']], {}, true), []);
    assert.deepEqual(resolveComparison([prow('previous')], [], {}, [], ['previous']), []);
  });
  it('placed quantities cannot be reduced or removed; changed models never inherit matches', () => {
    const prior = [prow('old-1', 3)];
    const min = minimumPlaced(prior, [{ id: 'old-1', quantity: 1 }], true);
    assert.equal(min['old-1'], 2);
    assert.throws(() => resolveComparison(prior, [prow('new-1', 1)], min, [{ rowId: 'new-1', sourceRowId: 'old-1' }], []), /below 2/);
    assert.throws(() => resolveComparison(prior, [prow('new-1')], min, [{ rowId: 'new-1', sourceRowId: null }], ['old-1']), /Cannot remove/);
    const [changed] = resolveComparison(prior, [{ ...prow('new-1', 2, null), model: 'Other' }], min, [{ rowId: 'new-1', sourceRowId: 'old-1' }], []);
    assert.equal(changed!.deviceId, null);
  });
  it('comparison confirmation binds exact reviewed content through plan and commit', () => {
    const confirmed = [prow('paired', 3)];
    const snap = snapshotComparisonRows(confirmed);
    assert.doesNotThrow(() => assertComparisonRows([{ ...confirmed[0]!, deviceId: 'different-library-device' }], snap));
    const databaseRoundTrip = snap.map((r) => Object.fromEntries(Object.entries(r).sort(([a], [b]) => a.localeCompare(b)))) as any;
    assert.doesNotThrow(() => assertComparisonRows(confirmed, databaseRoundTrip));
    for (const edited of [
      [{ ...confirmed[0]!, model: 'other' }], [{ ...confirmed[0]!, manufacturer: 'other' }], [{ ...confirmed[0]!, quantity: 2 }],
      [{ ...confirmed[0]!, location: 'elsewhere' }], [...confirmed, prow('extra')], [],
    ]) assert.throws(() => assertComparisonRows(edited, snap), /Re-review/);
    assert.throws(() => assertComparisonRows(confirmed, null), /Re-review/);
  });
  it('RCK-091 planner quantities conserved, positions in bounds, no overlap, power/heavy bottom network top', () => {
    const catalog = [pdevice('net', { category: 'Networking' }), pdevice('amp', { category: 'Amplifier', ru: 2, weightLb: 50 }),
      pdevice('ups', { category: 'UPS', ru: 2 }), pdevice('unknown', { depthIn: null }), pdevice('deep', { depthIn: 40 }),
      pdevice('nonrack', { rackMountable: false }), pdevice('half', { width: 'half' })];
    const rows = catalog.map((d) => prow(d.id, 2));
    const result = planRack({ name: 'Review', heightU: 9, depthIn: 24, rows }, catalog, 'rack');
    assert.equal(result.doc.devices[0]!.modelId, 'ups');
    assert.equal(result.doc.devices.at(-1)!.modelId, 'net');
    assert.equal(result.unplaced.find((r) => r.id === 'net')!.quantity, 1);
    assert.equal(result.doc.devices.length + result.unplaced.reduce((n, r) => n + r.quantity, 0), 14);
    const occupied = new Set<number>();
    for (const placement of result.doc.devices) {
      const d = catalog.find((x) => x.id === placement.modelId);
      assert.ok(d.depthIn <= 24);
      for (let u = placement.uBottom; u < placement.uBottom + d.ru; u++) {
        assert.ok(u >= 1 && u <= 9); assert.ok(!occupied.has(u)); occupied.add(u);
      }
    }
    assert.deepEqual(planRack({ name: 'Review', heightU: 9, depthIn: 24, rows }, catalog, 'rack'), result);
    expect(result.doc.rack.type).toBe('floor');
  });
  it('RCK-082/091 planner rejects invalid dimensions, duplicate row identities and excessive quantities', () => {
    assert.throws(() => checkQuantities([prow('a', 501)]));
    assert.throws(() => checkQuantities([prow('a', 1), prow('a', 1)]));
    assert.throws(() => checkQuantities([prow('a', 1.5)]));
    for (const heightU of [0, -1, 1.5, 61, NaN]) assert.throws(() => planRack({ name: 'R', heightU, depthIn: 24, rows: [] }, [], 'r'));
    const result = planRack({ name: 'R', heightU: 2, depthIn: 24, rows: [prow('a', 2), prow('b', 1, null)] }, [pdevice('a', { ru: null })], 'r');
    assert.equal(result.doc.devices.length, 0);
    assert.equal(result.unplaced.length, 2);
  });
  it('planner conserves quantities and occupancy over 100 deterministic equipment lists', () => {
    for (let n = 1; n <= 100; n++) {
      const catalog = Array.from({ length: 10 }, (_, i) => pdevice(`d${i}`, {
        ru: 1 + ((n * (i + 1)) % 5), depthIn: i % 3 === 0 ? 40 : 12, category: i % 2 ? 'Networking' : 'Amplifier',
      }));
      const rows = catalog.map((d, i) => prow(d.id, 1 + ((n + i) % 4)));
      const heightU = 1 + (n % 60);
      const result = planRack({ name: 'R', heightU, depthIn: 24, rows }, catalog, 'r');
      for (const r of rows) {
        const placed = result.doc.devices.filter((d) => d.modelId === r.deviceId).length;
        const unplaced = result.unplaced.filter((d) => d.id === r.id).reduce((sum, d) => sum + d.quantity, 0);
        assert.equal(placed + unplaced, r.quantity);
      }
      const occupied = new Set<number>();
      for (const p of result.doc.devices) for (let u = p.uBottom; u < p.uBottom + catalog.find((d) => d.id === p.modelId).ru; u++) {
        assert.ok(u >= 1 && u <= heightU); assert.ok(!occupied.has(u)); occupied.add(u);
      }
    }
  });
  it('RCK-085 exact normalized manufacturer/model/aliases only; ambiguous and fuzzy candidates never auto-match', () => {
    const catalog = [pdevice('a', { model: 'UDM-Pro', aliases: ['Dream Machine Pro'] })];
    assert.equal(suggestMatches([{ ...prow('1'), model: 'udm pro' }], catalog)[0]!.deviceId, 'a');
    assert.equal(suggestMatches([{ ...prow('1'), model: 'Dream Machine Pro' }], catalog)[0]!.deviceId, 'a');
    assert.equal(suggestMatches([{ ...prow('1'), model: 'UDM-PR0' }], catalog)[0]!.deviceId, null);
    assert.equal(suggestMatches([{ ...prow('1'), model: 'udm-pro', manufacturer: 'Other' }], catalog)[0]!.deviceId, null);
    assert.equal(suggestMatches([{ ...prow('1'), model: 'udm-pro' }], [...catalog, pdevice('b', { model: 'UDM Pro' })])[0]!.deviceId, null);
  });
  it('RCK-081 CSV mapping normalizes quantities and excludes all prices', async () => {
    const input = Buffer.from('Maker,SKU,Qty,Room,Price\nAcme,AMP-1,2,Living,999.99\n');
    const rows = await parseSpreadsheet(input, 'text/csv', { manufacturer: 'Maker', model: 'SKU', location: 'Room' });
    assert.equal(rows[0]!.quantity, 2);
    assert.equal(rows[0]!.manufacturer, 'Acme');
    assert.equal(rows[0]!.location, 'Living');
    assert.equal('price' in rows[0]!, false);
    const detected = await parseSpreadsheetWithHeaders(input, 'text/csv', { manufacturer: 'Maker', model: 'SKU', location: 'Room' });
    assert.deepEqual(detected.headers, ['Maker', 'SKU', 'Qty', 'Room', 'Price']);
    assert.deepEqual(detected.rows, rows);
    assert.throws(() => tableRows([['Model', 'Qty'], ['a', '-2']]));
    assert.throws(() => tableRows([['Model', 'Qty'], ['a', '1.5']]));
    assert.throws(() => tableRows([['Model', 'Qty'], ['a', '501']]));
    assert.throws(() => tableRows([['Model', 'SKU'], ['a', 'b']]), /Ambiguous model column/);
    assert.throws(() => tableRows([['Unknown'], ['a']]), /No model column/);
  });
  it('RCK-081 XLSX is genuine bounded workbook and formulas rejected', async () => {
    const wb = new ExcelJS.Workbook();
    const sheet = wb.addWorksheet('Equipment');
    sheet.addRow(['Manufacturer', 'Model', 'Quantity']); sheet.addRow(['Acme', 'AMP', 2]);
    const bytes = Buffer.from(await wb.xlsx.writeBuffer());
    await checkXlsxZip(bytes);
    const rows = await parseSpreadsheet(bytes, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    assert.equal(rows[0]!.quantity, 2);
    assert.deepEqual((await parseSpreadsheetWithHeaders(bytes, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')).headers, ['Manufacturer', 'Model', 'Quantity']);
    sheet.getCell('C2').value = { formula: '1+1', result: 2 } as any;
    await assert.rejects(() => parseSpreadsheet(Buffer.from(bytes.subarray(0, 10)), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'));
    await assert.rejects(async () => parseSpreadsheet(Buffer.from(await wb.xlsx.writeBuffer()), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'), /formulas/);
    wb.addWorksheet('Second');
    sheet.getCell('C2').value = 2;
    await assert.rejects(async () => parseSpreadsheet(Buffer.from(await wb.xlsx.writeBuffer()), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'), /exactly one worksheet/);
  });
  it('RCK-072/073 SSRF policy rejects credentials, ports, private ranges, deceptive suffixes and arbitrary URLs', () => {
    for (const url of ['http://store.ui.com/a', 'https://ui.com.evil.test/a', 'https://127.0.0.1/a',
      'https://u:p@ui.com/a', 'https://store.ui.com:8443/a', 'file:///etc/passwd', 'https://example.com'])
      assert.throws(() => officialUrl(url));
    assert.equal(officialUrl('https://store.ui.com/us/en/products/udm-pro').hostname, 'store.ui.com');
    for (const ip of ['127.0.0.1', '10.0.0.1', '172.16.0.1', '192.168.1.1', '169.254.169.254', '::1', '::ffff:127.0.0.1', 'fc00::1', '0.0.0.0'])
      assert.equal(publicAddress(ip), false, ip);
    assert.equal(publicAddress('8.8.8.8'), true);
    assert.deepEqual(imageCandidates('<meta property="og:image" content="https://evil.test/x.png"><meta property="og:image" content="https://cdn.ecomm.ui.com/a.png">', 'https://store.ui.com/product'),
      ['https://cdn.ecomm.ui.com/a.png']);
    assert.deepEqual(imageCandidates('<script type="application/ld+json">{"@type":"Product","image":["https://www.snapav.com/p.jpg",{"url":"https://snapone.com/q.png"}]}</script>', 'https://www.snapav.com/x'),
      ['https://www.snapav.com/p.jpg', 'https://snapone.com/q.png']);
  });
  it('RCK-095 verified assets reject SVG, MIME lies, non-UTF8 and binary CSV', async () => {
    await assert.rejects(() => verifyBytes(Buffer.from('<svg/>'), 'image/svg+xml'));
    await assert.rejects(() => verifyBytes(Buffer.from('not an image'), 'image/png'));
    await assert.rejects(() => verifyBytes(Buffer.from([0, 1, 2]), 'text/csv'));
    await assert.rejects(() => verifyBytes(Buffer.from([255]), 'text/csv'));
    await assert.rejects(() => verifyBytes(Buffer.from('<html>'), 'text/csv'), /not HTML/);
    await assert.rejects(() => verifyBytes(Buffer.from('nope'), 'application/pdf'), /PDF signature/);
    const png = await sharp({ create: { width: 20, height: 20, channels: 4, background: 'red' } }).png().toBuffer();
    await verifyBytes(png, 'image/png');
    await assert.rejects(() => verifyBytes(png, 'image/jpeg'));
  });
  it('RCK-076/078 artwork transparent bounds trimmed without distortion; captured old URLs retained', async () => {
    const panel = await sharp({ create: { width: 40, height: 10, channels: 4, background: 'red' } }).png().toBuffer();
    const padded = await sharp(panel).extend({ left: 10, right: 10, top: 20, bottom: 20, background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer();
    const meta = await sharp(await trimArtwork(padded)).metadata();
    assert.equal(meta.width, 40); assert.equal(meta.height, 10);
    const doc = { devices: [{ modelId: 'a' }, { modelId: 'b' }] } as any;
    const captured = selectSnapshots(doc, [{ id: 'a', artworkUrl: '/old' }] as any, [{ id: 'a', artworkUrl: '/new' }, { id: 'b', artworkUrl: '/accepted' }] as any);
    assert.equal(captured[0]!.artworkUrl, '/old');
    assert.equal(captured[1]!.artworkUrl, '/accepted');
  });
  it('RCK-084 PDF uses real text parser without AI/network and refuses more than 30 pages', async () => {
    assert.match(await pdfText(simplePdf(1)), /AMP-100/);
    await assert.rejects(() => pdfText(simplePdf(31)), /30 pages/);
  });
  it('RCK-079 shared-team metadata never grants private draft image access', () => {
    const privatePhoto = { ownerId: 'alice', shared: false };
    assert.equal(canReadAsset(privatePhoto, 'alice', false), true);
    assert.equal(canReadAsset(privatePhoto, 'bob', true), false);
    const legacySharedPreview = { ownerId: 'alice', shared: true };
    assert.equal(canReadAsset(legacySharedPreview, 'bob', true, false), false);
    assert.equal(canReadAsset(legacySharedPreview, 'alice', true, false), true);
    assert.equal(canReadAsset(legacySharedPreview, 'bob', true, true), true);
    assert.equal(canReadAsset(legacySharedPreview, 'bob', false, true), false);
  });
  it('RCK-077 session lock excludes a second worker for entire async job, unlocks on errors and aborts disconnected owner', async () => {
    let held = false, released = 0;
    const listeners = new Set<(e: Error) => void>();
    const connect = async () => {
      let owns = false;
      return {
        query: async (sql: string) => {
          if (sql.includes('pg_try_advisory_lock')) {
            if (held) return { rows: [{ locked: false }] };
            held = true; owns = true; return { rows: [{ locked: true }] };
          }
          assert.ok(owns); held = false; owns = false; return { rows: [] };
        },
        on: (_event: 'error', fn: (e: Error) => void) => listeners.add(fn),
        removeListener: (_event: 'error', fn: (e: Error) => void) => listeners.delete(fn),
        release: (destroy?: boolean) => { released++; if (destroy && owns) held = false; },
      };
    };
    await withArtworkWorkerLock(connect, async (_client, signal) => {
      assert.equal(signal.aborted, false);
      let secondRan = false;
      await withArtworkWorkerLock(connect, async () => { secondRan = true; });
      assert.equal(secondRan, false);
      assert.equal(held, true);
    });
    assert.equal(held, false);
    assert.equal(released, 2);
    await assert.rejects(() => withArtworkWorkerLock(connect, async () => { throw new Error('job failure'); }), /job failure/);
    assert.equal(held, false);
    await withArtworkWorkerLock(connect, async (_client, signal) => {
      for (const listener of listeners) listener(new Error('session disconnected'));
      assert.equal(signal.aborted, true);
    });
    assert.equal(held, false);
  });
});

// ---------------------------------------------------------------------------------------------------------
// Ported unit tests: standards and layout (rack-layout.test.mjs)
// ---------------------------------------------------------------------------------------------------------
const ampId = '00000000-0000-4000-8000-000000000010';
const amp = { id: ampId, manufacturer: 'Acme', model: 'Amplifier', category: 'amplification',
  ru: 2, depthIn: 12, width: 'full', weightLb: 35, watts: 80, btuOverride: null,
  poeDrawW: null, poeBudgetW: null, networkPorts: null, powerCapacityW: null, outletCount: null,
  rackMountable: true, requiredRackKit: null, productUrl: null, notes: null, verified: true,
  archived: false, msrp: null, dealerCost: null, artworkUrl: null, artworkProvenance: null,
  aliases: [], createdAt: new Date(), updatedAt: new Date() } as any;
const lrack = { id: 'rack', name: 'Rack', type: 'floor', depthIn: 24, heightU: 12 } as const;
const lplaced = { id: 'amp-1', modelId: ampId, name: 'Amplifier', uBottom: 1 };
const lstandards = { ventilationGapU: 1, reservedU: [12], groupOrder: ['amplification'], heavyLow: true };
const ldoc = { version: 1 as const, rack: lrack, devices: [lplaced] };
describe('RCK-097..104 standards and layouts (app tests rack-layout.test.mjs)', () => {
  it('strict template and standards contracts reject hidden metadata and duplicate U', () => {
    assert.equal(templateInput.safeParse({ name: 'Test', description: '', doc: ldoc }).success, true);
    assert.equal(templateInput.safeParse({ name: 'Test', doc: { ...ldoc, actorId: 'forged' } }).success, false);
    assert.equal(standardsInput.safeParse({ ...lstandards, expectedRevision: 1 }).success, true);
    assert.equal(standardsInput.safeParse({ ...lstandards, reservedU: [2, 2], expectedRevision: 1 }).success, false);
  });
  it('preview reports added/removed/moved and standards errors without mutating source', () => {
    const changed = { ...ldoc, devices: [{ ...lplaced, uBottom: 11 }] };
    const result = reviewLayout(changed, [amp], lstandards, ldoc);
    assert.equal(result.valid, false);
    assert.ok(result.findings.some((f) => f.code === 'reserved_u'));
    assert.deepEqual(result.diff.moved, [{ id: lplaced.id, from: 1, to: 11 }]);
    assert.equal(ldoc.devices[0]!.uBottom, 1);
    assert.equal(diffDocs(ldoc, { ...ldoc, devices: [] }).removed.length, 1);
  });
  it('ventilation needs a clear gap, unknown dimensions cannot be placed', () => {
    const other = { ...amp, id: '00000000-0000-4000-8000-000000000011', model: 'Other', category: 'control', weightLb: 3 };
    const collision = { ...ldoc, devices: [lplaced, { id: 'other-1', modelId: other.id, name: 'Other', uBottom: 3 }] };
    assert.ok(reviewLayout(collision, [amp, other], lstandards).findings.some((f) => f.code === 'ventilation_gap'));
    assert.match(eligibleReason({ ...amp, ru: null }, 24)!, /RU/);
    assert.match(eligibleReason({ ...amp, depthIn: null }, 24)!, /depth/);
    assert.match(eligibleReason({ ...amp, width: 'half' }, 24)!, /half-width/);
    assert.equal(eligibleReason(amp, 24), null);
  });
  it('RCK-098 heavy-low and group order warnings', () => {
    const net = { ...amp, id: '00000000-0000-4000-8000-000000000012', model: 'Switch', category: 'networking', weightLb: 2 };
    const high = { ...ldoc, devices: [{ ...lplaced, uBottom: 8 }, { id: 'n', modelId: net.id, name: 'Switch', uBottom: 1 }] };
    const review = reviewLayout(high, [amp, net], { ...lstandards, reservedU: [], groupOrder: ['amplification', 'networking'] });
    expect(review.findings.map((f) => f.code)).toEqual(expect.arrayContaining(['heavy_high', 'group_order']));
  });
  it('accepted layout tray conserves quantities; failed placement cannot consume stock', () => {
    const tray = [{ deviceId: ampId, quantity: 2, reason: 'Capacity' },
      { deviceId: 'another', quantity: 4, reason: 'Unknown dimensions' },
      { deviceId: ampId, quantity: 3, reason: 'Reserved U' }];
    assert.throws(() => consumeLayoutTray(tray, ampId, 6), /exceeds remaining tray/);
    assert.deepEqual(consumeLayoutTray(tray, ampId, 4), [tray[1], { deviceId: ampId, quantity: 1, reason: 'Reserved U' }]);
    assert.equal(tray.reduce((n, x) => n + x.quantity, 0), 9);
  });
  it('historical rack/template snapshots determine geometry and totals even if live catalog changes', () => {
    const captured = { id: ampId, manufacturer: amp.manufacturer, model: amp.model, category: amp.category,
      ru: 2, depthIn: 12, width: 'full', weightLb: 35, watts: 80, btuOverride: null,
      poeDrawW: null, poeBudgetW: null, networkPorts: null, powerCapacityW: null, outletCount: null,
      rackMountable: true, requiredRackKit: null, productUrl: null, notes: null,
      verified: true, archived: false, missing: false } as any;
    const liveChanged = { ...amp, ru: 5, watts: 900, category: 'control' };
    const next = { ...ldoc, devices: [{ ...lplaced, uBottom: 10 }] };
    const current = reviewLayout(next, [liveChanged], { ...lstandards, reservedU: [] }, ldoc);
    assert.equal(current.valid, false);
    const historical = reviewLayout(next, [liveChanged], { ...lstandards, reservedU: [] }, ldoc, [captured]);
    assert.equal(historical.valid, true);
    assert.equal(historical.snapshots[0]!.ru, 2);
    assert.equal(historical.totals.knownWatts, 80);
  });
  it('new persisted rack begins at head 1; a later accepted version is head 2', () => {
    assert.equal(acceptedRackVersion(1, true), 1);
    assert.equal(acceptedRackVersion(1, false), 2);
    assert.throws(() => acceptedRackVersion(0, false), /Invalid rack head/);
  });
});

// ---------------------------------------------------------------------------------------------------------
// Ported unit tests: PDF export (export-pdf.test.mjs)
// ---------------------------------------------------------------------------------------------------------
const old = {
  doc: { version: 1, rack: { id: 'r', name: 'Historical rack', heightU: 12, depthIn: 24, type: 'floor' },
    devices: [{ id: 'p', name: 'Original placement', modelId: 'd', uBottom: 3 }] },
  snapshots: [{ id: 'd', manufacturer: 'Original maker', model: 'Original model', ru: 2, depthIn: null, watts: null,
    weightLb: null, poeDrawW: null, notes: 'Install on dedicated circuit', missing: false, archived: false, verified: false }],
  findings: [{ severity: 'warning', message: 'Check vent clearance' }],
  version: 2, createdAt: new Date('2024-04-02T00:00:00Z'), approvedAt: null, unverifiedDraft: true, approvedVersion: 1,
} as any;
const exportProject = { name: 'Export test', clientName: 'Test client', status: 'as-built', revision: 8, notes: 'Internal installer instructions', racks: [old] };
async function pdfBody(pdf: Uint8Array) {
  const parser = new PDFParse({ data: pdf, isEvalSupported: false } as any);
  try { return { info: await parser.getInfo(), body: (await parser.getText()).text }; } finally { await parser.destroy(); }
}
describe('RCK-106..109 PDF export (app tests export-pdf.test.mjs)', () => {
  it('client PDF is a readable historical snapshot and does not disclose internal notes or prices', async () => {
    const { body, info } = await pdfBody(await renderExportPdf(exportProject, 'client'));
    assert.ok(info.total >= 2);
    for (const value of ['Historical rack', 'Original model', 'Original placement', 'Unknown', 'UNVERIFIED DRAFT', 'Check vent clearance', '2024-04-02'])
      assert.ok(body.includes(value), `Missing ${value}`);
    for (const value of ['Internal installer instructions', 'Install on dedicated circuit', 'price', 'msrp', 'dealerCost'])
      assert.ok(!body.toLowerCase().includes(value.toLowerCase()), `Leaked ${value}`);
  });
  it('technician PDF includes intended notes, redacts secrets and paginates multiple racks', async () => {
    const { body, info } = await pdfBody(await renderExportPdf({ ...exportProject, racks: [old, {
      ...old, doc: { ...old.doc, rack: { ...old.doc.rack, name: 'Second rack' } },
      snapshots: [{ ...old.snapshots[0], notes: 'password: private\nhidden on following line' }],
    }] }, 'technician'));
    assert.ok(info.total >= 3);
    assert.ok(body.includes('Internal installer instructions'));
    assert.ok(body.includes('Install on dedicated circuit'));
    assert.ok(body.includes('Second rack'));
    assert.ok(body.includes('Sensitive note redacted'));
    assert.ok(!body.includes('private'));
    assert.ok(!body.includes('hidden'));
  });
  it('D-41: the caution line names the real reason, and the starter seed note never prints', async () => {
    const verified = { ...old.snapshots[0], verified: true };
    // A draft of starter devices with no findings used to read "UNVERIFIED DRAFT. 0 errors; 0 warnings".
    expect(rackNotice({ ...old, findings: [] })).toBe('UNVERIFIED DRAFT: contains 1 unverified device. Verify before installation.');
    expect(rackNotice(old)).toBe('UNVERIFIED DRAFT: contains 1 unverified device; 1 warning. Verify before installation.');
    expect(rackNotice({ ...old, findings: [], snapshots: [verified] })).toBe('UNVERIFIED DRAFT: saved as a draft, not checked for approval. Verify before installation.');
    expect(rackNotice({ ...old, snapshots: [{ ...verified, missing: true }], findings: [{ severity: 'error', message: 'x' }, { severity: 'error', message: 'y' }] }))
      .toBe('UNVERIFIED DRAFT: contains 1 unresolved device; 2 errors. Verify before installation.');
    expect(rackNotice({ ...old, unverifiedDraft: false, snapshots: [verified] })).toBe('1 warning. Verify before installation.');
    expect(rackNotice({ ...old, unverifiedDraft: false, findings: [], snapshots: [verified] })).toBeNull();

    const seedNote = 'Unverified starter reference; RU unknown; rack width/mount compatibility must be checked. Source: https://example.com/wattbox';
    const seeded = { ...old, findings: [], snapshots: [{ ...old.snapshots[0], notes: `${seedNote}\nUse the rear rails` }] };
    const { body } = await pdfBody(await renderExportPdf({ ...exportProject, racks: [seeded] }, 'technician'));
    assert.ok(body.includes('UNVERIFIED DRAFT: contains 1 unverified device'));
    assert.ok(!body.includes('0 errors'));
    assert.ok(!body.includes('Unverified starter reference'));
    assert.ok(!body.includes('example.com'));
    assert.ok(body.includes('Device note: Use the rear rails'));
    assert.ok(body.includes('CHECK SPEC'));
  });
  it('a 100U elevation spans legible, numbered pages', async () => {
    const { body, info } = await pdfBody(await renderExportPdf({ ...exportProject, racks: [{ ...old, doc: {
      ...old.doc, rack: { ...old.doc.rack, heightU: 100 },
      devices: [...old.doc.devices, { ...old.doc.devices[0], id: 'top', uBottom: 99 }],
    } }] }, 'client'));
    assert.ok(info.total >= 3);
    assert.ok(body.includes('U51-100'));
    assert.ok(body.includes('U1-50'));
    assert.ok(body.includes('99'));
    assert.match(body, /Page 1 of \d+/);
  });
  it('historical unapproved version in currently approved project cannot inherit project approval', async () => {
    const { body } = await pdfBody(await renderExportPdf({ ...exportProject, status: 'approved', racks: [{
      ...old, version: 1, approvedVersion: 3, approvedAt: null, unverifiedDraft: false,
    }] }, 'client'));
    assert.ok(body.includes('Current project status (not selected-version approval): approved'));
    assert.ok(body.includes('Package approval: Selected versions not approved'));
    assert.ok(body.includes('Selected rack v1'));
    assert.ok(body.includes('Selected version status: Not approved'));
    assert.ok(!body.includes('Selected version status: Approved version'));
  });
});

// ---------------------------------------------------------------------------------------------------------
// API under /api/rackbuilder with ProTech OS logins
// ---------------------------------------------------------------------------------------------------------
const memory = new Map<string, { data: Buffer; type: string }>();
const memoryStorage: FileStorage = {
  kind: 'local',
  async put(key, data, type) { if (memory.has(key)) throw new Error('exists'); memory.set(key, { data, type }); },
  async get(key) { return memory.get(key)?.data ?? null; },
  async delete(key) { memory.delete(key); },
};
type Agent = Awaited<ReturnType<typeof loggedIn>>;
let admin: Agent, pm: Agent, tech: Agent, va: Agent;
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

const deviceBody = (fields: Record<string, unknown> = {}) => ({
  manufacturer: 'Acme', model: 'AMP-1', category: 'amplification', ru: 2, width: 'full', depthIn: 14, weightLb: 20,
  watts: 100, rackMountable: true, verified: true, msrp: 999, dealerCost: 500, ...fields,
});
async function newDevice(fields: Record<string, unknown> = {}) {
  const res = await admin.post(`${API}/devices`).send(deviceBody(fields));
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body as { id: string; manufacturer: string; model: string };
}
async function newProject(agent: Agent = pm, name = 'Smith residence') {
  const res = await agent.post(`${API}/projects`).send({ name, clientName: 'Smith', jobAddress: '1 Main St', dtoolsProjectNumber: 'P-100' });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body as { id: string; revision: number };
}
const rackDoc = (devices: { id: string; modelId: string; name: string; uBottom: number }[], heightU = 12) =>
  ({ version: 1, rack: { id: 'local-rack', name: 'Main rack', heightU, type: 'floor', depthIn: 24 }, devices });
async function upload(agent: Agent, name: string, contentType: string, bytes: Buffer) {
  const start = await agent.post(`${API}/assets/uploads`).send({ name, size: bytes.length, contentType });
  expect(start.status, JSON.stringify(start.body)).toBe(200);
  const put = await agent.put(start.body.uploadURL).set('Content-Type', contentType).send(bytes);
  expect(put.status, JSON.stringify(put.body)).toBe(200);
  const done = await agent.post(`${API}/assets/${start.body.asset.id}/complete`).send({});
  expect(done.status, JSON.stringify(done.body)).toBe(200);
  return done.body as { id: string; status: string; url: string };
}
const fakeAi = (content: unknown, finish = 'stop') => {
  const calls: unknown[] = [];
  const client = {
    chat: { completions: { create: async (req: unknown) => { calls.push(req); return { choices: [{ finish_reason: finish, message: { content: typeof content === 'string' ? content : JSON.stringify(content) } }] }; } } },
    images: { edit: async (req: unknown) => { calls.push(req); return { data: [{ b64_json: (await sharp({ create: { width: 30, height: 10, channels: 4, background: 'blue' } }).png().toBuffer()).toString('base64') }] }; } },
  } as unknown as OpenAIClient;
  return { client, calls };
};

describe('Rack Builder API', () => {
  beforeAll(() => setStorage(memoryStorage));
  afterAll(() => setStorage(undefined));
  beforeEach(async () => {
    await resetDb();
    memory.clear();
    setOpenAIClient(undefined);
    await createUser({ email: 'admin@protechaudiovideo.com', role: 'admin' });
    await createUser({ email: 'pm@protechaudiovideo.com', role: 'project_manager' }); // rackbuilder: edit
    await createUser({ email: 'tech@protechaudiovideo.com', role: 'technician' }); // rackbuilder: view
    await createUser({ email: 'va@protechaudiovideo.com', role: 'virtual_assistant' }); // rackbuilder: none
    [admin, pm, tech, va] = await Promise.all(['admin', 'pm', 'tech', 'va'].map((n) => loggedIn(`${n}@protechaudiovideo.com`)));
  });
  afterEach(() => { vi.unstubAllGlobals(); delete process.env.DTOOLS_API_KEY; delete process.env.DTOOLS_BASIC_AUTH; resetEnvCache(); });

  describe('access (RCK-001..008 replaced by ProTech OS login and roles)', () => {
    it('signed-out requests get 401; no Rack Builder access gets 403', async () => {
      const { agent } = await import('./helpers');
      expect((await agent().get(`${API}/me`)).status).toBe(401);
      expect((await va.get(`${API}/me`)).status).toBe(403);
      expect((await va.get(`${API}/devices`)).status).toBe(403);
    });
    it('/me reports the Rack Builder role from the module level', async () => {
      expect((await admin.get(`${API}/me`)).body).toMatchObject({ email: 'admin@protechaudiovideo.com', role: 'admin' });
      expect((await pm.get(`${API}/me`)).body).toMatchObject({ role: 'team' });
      expect((await tech.get(`${API}/me`)).body).toMatchObject({ role: 'view' });
    });
    it('RCK-004: view looks only, edit (team) cannot reach admin routes, manage can', async () => {
      const device = await newDevice();
      const project = await newProject();
      // view: reads work, writes are refused
      expect((await tech.get(`${API}/devices`)).status).toBe(200);
      expect((await tech.get(`${API}/projects`)).status).toBe(200);
      expect((await tech.get(`${API}/projects/${project.id}`)).status).toBe(200);
      expect((await tech.post(`${API}/racks/validate`).send({ heightU: 4, depthIn: 20, placements: [] })).status).toBe(200);
      for (const [method, url, body] of [
        ['post', `${API}/projects`, { name: 'x', clientName: 'x', jobAddress: 'x' }],
        ['post', `${API}/device-requests`, { name: 'x', ru: 1 }],
        ['put', `${API}/devices/${device.id}/favorite`, {}],
        ['post', `${API}/projects/${project.id}/racks`, { expectedVersion: 0, doc: rackDoc([]), unverifiedDraft: false }],
        ['post', `${API}/assets/uploads`, { name: 'a.csv', size: 3, contentType: 'text/csv' }],
      ] as const) expect((await (tech as any)[method](url).send(body)).status, url).toBe(403);
      // edit (team): admin-only routes are refused with the app's message
      for (const [method, url, body] of [
        ['post', `${API}/devices`, deviceBody({ model: 'X' })],
        ['patch', `${API}/devices/${device.id}`, { notes: 'x' }],
        ['delete', `${API}/devices/${device.id}`, {}],
        ['delete', `${API}/projects/${project.id}?expectedRevision=1`, {}],
        ['put', `${API}/projects/${project.id}/status`, { expectedRevision: 1, status: 'design' }],
        ['get', `${API}/notifications`, undefined],
        ['put', `${API}/rack-standards`, { expectedRevision: 1, ventilationGapU: 1, reservedU: [], groupOrder: [], heavyLow: true }],
        ['post', `${API}/rack-templates`, {}],
        ['post', `${API}/devices/${device.id}/evidence`, {}],
        ['post', `${API}/artwork/candidates`, { url: 'https://store.ui.com/x' }],
        ['post', `${API}/dtools-cloud/connection-test`, {}],
      ] as const) {
        const res = await (pm as any)[method](url).send(body);
        expect(res.status, url).toBe(403);
        expect(res.body.error).toBe('Admin access required');
      }
      expect((await admin.get(`${API}/notifications`)).status).toBe(200);
    });
    it('RCK-110 health check', async () => {
      expect((await tech.get(`${API}/healthz`)).body).toEqual({ status: 'ok' });
    });
  });

  describe('equipment library (RCK-064..071)', () => {
    it('RCK-065 prices only for admins; RCK-038 btu per device', async () => {
      await newDevice({ watts: 100 });
      const team = (await pm.get(`${API}/devices`)).body;
      expect(team[0]).not.toHaveProperty('msrp');
      expect(team[0]).not.toHaveProperty('dealerCost');
      expect(team[0].btu).toBeCloseTo(341.2141633);
      const adm = (await admin.get(`${API}/devices`)).body;
      expect(adm[0]).toMatchObject({ msrp: 999, dealerCost: 500 });
    });
    it('RCK-064 filters: text, alias, category, manufacturer, favorites, archived (admin only)', async () => {
      const a = await newDevice({ manufacturer: 'Ubiquiti', model: 'UDM-Pro', category: 'networking', aliases: ['Dream Machine Pro'] });
      await newDevice({ manufacturer: 'Sonos', model: 'Amp', category: 'amplification' });
      const names = async (q: string, agent: Agent = pm) => (await agent.get(`${API}/devices${q}`)).body.map((d: any) => d.model);
      expect(await names('?q=udm')).toEqual(['UDM-Pro']);
      expect(await names('?q=dream%20machine%20pro')).toEqual(['UDM-Pro']);
      expect(await names('?category=amplification')).toEqual(['Amp']);
      expect(await names('?manufacturer=sonos')).toEqual(['Amp']);
      expect((await pm.put(`${API}/devices/${a.id}/favorite`)).status).toBe(204);
      expect(await names('?favorite=true')).toEqual(['UDM-Pro']);
      expect((await pm.get(`${API}/devices`)).body.find((d: any) => d.id === a.id).favorite).toBe(true);
      expect((await pm.delete(`${API}/devices/${a.id}/favorite`)).status).toBe(204);
      expect(await names('?favorite=true')).toEqual([]);
      // Sorted by maker then model in byte order on every Postgres (collate "C").
      await newDevice({ manufacturer: 'apex', model: 'Z1', category: 'power' });
      expect((await pm.get(`${API}/devices`)).body.map((d: any) => d.manufacturer)).toEqual(['Sonos', 'Ubiquiti', 'apex']);
      expect((await pm.get(`${API}/devices?archived=true`)).status).toBe(403);
      expect((await pm.get(`${API}/devices?favorite=maybe`)).status).toBe(400);
    });
    it('RCK-066/067 add, edit, archive; duplicate maker+model blocked; archived hidden from team', async () => {
      const d = await newDevice();
      // D-41: a repeat manufacturer + model is a 409 with a clear message (it was a 500 with the generic reply).
      const dup = await admin.post(`${API}/devices`).send(deviceBody());
      expect(dup.status).toBe(409);
      expect(dup.body.error).toBe('A device with this manufacturer and model is already in the library.');
      // Renaming another device onto an existing manufacturer + model is refused the same way.
      const other = await newDevice({ model: 'AMP-2' });
      const clash = await admin.patch(`${API}/devices/${other.id}`).send({ model: 'AMP-1' });
      expect(clash.status).toBe(409);
      expect(clash.body.error).toBe('A device with this manufacturer and model is already in the library.');
      expect((await admin.delete(`${API}/devices/${other.id}`)).status).toBe(204);
      const patched = await admin.patch(`${API}/devices/${d.id}`).send({ notes: 'Rear rails', ru: null });
      expect(patched.body).toMatchObject({ notes: 'Rear rails', ru: null });
      expect((await admin.patch(`${API}/devices/${d.id}`).send({})).status).toBe(400);
      expect((await admin.post(`${API}/devices`).send({ ...deviceBody({ model: 'Z' }), bogus: 1 })).status).toBe(400);
      expect((await admin.delete(`${API}/devices/${d.id}`)).status).toBe(204);
      expect((await pm.get(`${API}/devices`)).body).toEqual([]);
      expect((await pm.get(`${API}/devices/${d.id}`)).status).toBe(404);
      expect((await admin.get(`${API}/devices?archived=true`)).body.map((x: any) => x.id).sort()).toEqual([d.id, other.id].sort());
    });
    it('RCK-069 starter seed adds the 10 unverified devices once', async () => {
      await seedStarterDevices();
      await seedStarterDevices();
      const rows = await db.select().from(devicesTable);
      expect(rows).toHaveLength(10);
      expect(rows.every((r) => !r.verified && r.width === null && r.rackMountable === null)).toBe(true);
      expect(rows.find((r) => r.model === 'Dream Machine Pro')!.ru).toBe(1);
      expect(rows.find((r) => r.model === 'CORE 3')!.ru).toBeNull();
      expect(rows.find((r) => r.model === 'U1')!.notes).toMatch(/^Unverified starter reference/);
    });
    it('RCK-070 device requests: team sees own, admin sees all and resolves open ones', async () => {
      const mine = await pm.post(`${API}/device-requests`).send({ name: 'Furman PL-8C', ru: 1, notes: 'for Smith' });
      expect(mine.status).toBe(201);
      await admin.post(`${API}/device-requests`).send({ name: 'Other', ru: 0 });
      expect((await pm.get(`${API}/device-requests`)).body.map((r: any) => r.name)).toEqual(['Furman PL-8C']);
      expect((await admin.get(`${API}/device-requests`)).body).toHaveLength(2);
      const d = await newDevice({ manufacturer: 'Furman', model: 'PL-8C', category: 'power', ru: 1 });
      const resolved = await admin.post(`${API}/device-requests/${mine.body.id}/resolve`).send({ status: 'approved', deviceId: d.id, resolutionNotes: 'Added' });
      expect(resolved.body).toMatchObject({ status: 'approved', deviceId: d.id });
      expect((await admin.post(`${API}/device-requests/${mine.body.id}/resolve`).send({ status: 'rejected' })).status).toBe(404);
      expect((await pm.post(`${API}/device-requests`).send({ name: 'x', ru: -1 })).status).toBe(400);
    });
    it('RCK-071 evidence sets verified from the result; everyone can read it with the actor email', async () => {
      const d = await newDevice({ verified: false });
      const bad = await admin.post(`${API}/devices/${d.id}/evidence`).send({ sourceUrl: 'ftp://x', checkedAt: '2026-01-01', verified: true });
      expect(bad.status).toBe(400);
      const future = await admin.post(`${API}/devices/${d.id}/evidence`).send({ sourceUrl: 'https://snapav.com/x', checkedAt: '2999-01-01', verified: true });
      expect(future.status).toBe(400);
      const ok = await admin.post(`${API}/devices/${d.id}/evidence`).send({ sourceUrl: 'https://snapav.com/x', checkedAt: '2026-01-01', notes: 'Spec sheet', verified: true });
      expect(ok.status).toBe(201);
      expect(ok.body.device.verified).toBe(true);
      const list = await tech.get(`${API}/devices/${d.id}/evidence`);
      expect(list.body[0]).toMatchObject({ sourceUrl: 'https://snapav.com/x', actorEmail: 'admin@protechaudiovideo.com', verified: true });
    });
    it('RCK-031 validate endpoint uses the active library', async () => {
      const d = await newDevice();
      const res = await pm.post(`${API}/racks/validate`).send({ heightU: 12, depthIn: 24, placements: [
        { id: 'a', deviceId: d.id, uBottom: 1 }, { id: 'b', deviceId: d.id, uBottom: 2 },
      ] });
      expect(res.body.valid).toBe(false);
      expect(res.body.findings.map((f: any) => f.code)).toContain('overlap');
    });
  });

  describe('projects and saved racks (RCK-046..063)', () => {
    it('RCK-048/049 list, search, edit with optimistic revision', async () => {
      const p = await newProject();
      await newProject(pm, 'Other job');
      expect((await pm.get(`${API}/projects?q=P-100`)).body).toHaveLength(2);
      expect((await pm.get(`${API}/projects?q=Smith%20res`)).body.map((x: any) => x.name)).toEqual(['Smith residence']);
      expect((await pm.get(`${API}/projects?q=${'x'.repeat(101)}`)).status).toBe(400);
      const edited = await pm.patch(`${API}/projects/${p.id}`).send({ expectedRevision: 1, notes: 'Gate code in office' });
      expect(edited.body.revision).toBe(2);
      expect((await pm.patch(`${API}/projects/${p.id}`).send({ expectedRevision: 1, notes: 'stale' })).status).toBe(409);
      expect((await pm.post(`${API}/projects`).send({ name: 'x', clientName: 'x' })).status).toBe(400);
    });
    it('RCK-050 admin archive needs the revision; archived projects leave the list and 404', async () => {
      const p = await newProject();
      expect((await admin.delete(`${API}/projects/${p.id}?expectedRevision=9`)).status).toBe(409);
      expect((await admin.delete(`${API}/projects/${p.id}?expectedRevision=1`)).status).toBe(204);
      expect((await pm.get(`${API}/projects`)).body).toEqual([]);
      expect((await pm.get(`${API}/projects?archived=true`)).body).toHaveLength(1);
      expect((await pm.get(`${API}/projects/${p.id}`)).status).toBe(404);
    });
    it('RCK-055..063 save, stale save, unverified draft, approve, as-built alert, restore, duplicate', async () => {
      const d = await newDevice({ category: 'control', model: 'CTRL' });
      const p = await newProject();
      const doc = rackDoc([{ id: 'one', modelId: d.id, name: 'Controller', uBottom: 1 }]);
      // RCK-057: invalid needs unverifiedDraft
      const overlapping = rackDoc([{ id: 'one', modelId: d.id, name: 'A', uBottom: 1 }, { id: 'two', modelId: d.id, name: 'B', uBottom: 2 }]);
      const refused = await pm.post(`${API}/projects/${p.id}/racks`).send({ expectedVersion: 0, doc: overlapping, unverifiedDraft: false });
      expect(refused.status).toBe(422);
      expect(refused.body.error).toBe('Invalid placements require unverifiedDraft: true');
      // RCK-058: strict document
      expect((await pm.post(`${API}/projects/${p.id}/racks`).send({ expectedVersion: 0, doc: { ...doc, approved: true }, unverifiedDraft: false })).status).toBe(400);
      const created = await pm.post(`${API}/projects/${p.id}/racks`).send({ expectedVersion: 0, doc, unverifiedDraft: false });
      expect(created.status).toBe(201);
      const rackId = created.body.id;
      expect(created.body.current).toMatchObject({ version: 1, unverifiedDraft: false, approved: false, actorEmail: 'pm@protechaudiovideo.com' });
      expect(created.body.current.totals).toMatchObject({ knownRu: 2, knownWatts: 100 });
      // RCK-056: optimistic version
      const v2 = await pm.put(`${API}/racks/${rackId}`).send({ expectedVersion: 1, doc: rackDoc([{ id: 'one', modelId: d.id, name: 'Controller', uBottom: 3 }]), unverifiedDraft: false });
      expect(v2.body.currentVersion).toBe(2);
      expect((await pm.put(`${API}/racks/${rackId}`).send({ expectedVersion: 1, doc, unverifiedDraft: false })).status).toBe(409);
      // RCK-045: captured snapshot survives library edits
      await admin.patch(`${API}/devices/${d.id}`).send({ ru: 6, watts: 900 });
      const v3 = await pm.put(`${API}/racks/${rackId}`).send({ expectedVersion: 2, doc: rackDoc([{ id: 'one', modelId: d.id, name: 'Controller', uBottom: 1 }]), unverifiedDraft: false });
      expect(v3.body.current.deviceSnapshots[0]).toMatchObject({ ru: 2, watts: 100 });
      expect(v3.body.current.deviceSnapshots[0]).not.toHaveProperty('msrp');
      // RCK-062: approve (admin), then a new version notifies admins (RCK-063) and makes the project as-built (RCK-053)
      expect((await admin.post(`${API}/racks/${rackId}/approve`).send({ expectedVersion: 2 })).status).toBe(409);
      const approved = await admin.post(`${API}/racks/${rackId}/approve`).send({ expectedVersion: 3 });
      expect(approved.body).toMatchObject({ approvedVersion: 3 });
      const proj = (await pm.get(`${API}/projects/${p.id}`)).body;
      const status = await admin.put(`${API}/projects/${p.id}/status`).send({ expectedRevision: proj.revision, status: 'approved' });
      expect(status.body.status).toBe('approved');
      const v4 = await pm.put(`${API}/racks/${rackId}`).send({ expectedVersion: 3, doc, unverifiedDraft: false });
      expect(v4.body.approvedVersion).toBe(3);
      expect((await pm.get(`${API}/projects/${p.id}`)).body.status).toBe('as-built');
      const alerts = (await admin.get(`${API}/notifications`)).body;
      expect(alerts).toHaveLength(1);
      expect(alerts[0]).toMatchObject({ rackId, version: 4, approvedVersion: 3, readAt: null });
      expect((await admin.put(`${API}/notifications/${alerts[0].id}/read`)).body.readAt).not.toBeNull();
      // RCK-061: history, view one version, restore as a new unverified version
      const versions = (await tech.get(`${API}/racks/${rackId}/versions`)).body;
      expect(versions.map((v: any) => v.version)).toEqual([4, 3, 2, 1]);
      expect((await tech.get(`${API}/racks/${rackId}/versions/2`)).body.doc.devices[0].uBottom).toBe(3);
      const restored = await pm.post(`${API}/racks/${rackId}/restore`).send({ expectedVersion: 4, version: 2 });
      expect(restored.body.current).toMatchObject({ version: 5, unverifiedDraft: true });
      expect(restored.body.current.doc.devices[0].uBottom).toBe(3);
      // RCK-051: duplicate resets approval and status
      const dup = await pm.post(`${API}/projects/${p.id}/duplicate`).send({ name: 'Copy' });
      expect(dup.status).toBe(201);
      expect(dup.body).toMatchObject({ name: 'Copy', status: 'preliminary', clientName: 'Smith' });
      expect(dup.body.racks[0]).toMatchObject({ currentVersion: 1, approvedVersion: null });
      // RCK-052: approval rule
      const dupStatus = await admin.put(`${API}/projects/${dup.body.id}/status`).send({ expectedRevision: dup.body.revision, status: 'approved' });
      expect(dupStatus.status).toBe(409);
      expect(dupStatus.body.error).toBe('Every rack must have its current error-free verified version approved');
      // RCK-046: totals on the project
      expect((await pm.get(`${API}/projects/${p.id}`)).body.totals).toMatchObject({ knownRu: 2 });
    });
    it('RCK-062: unverified drafts cannot be approved', async () => {
      const p = await newProject();
      const created = await pm.post(`${API}/projects/${p.id}/racks`).send({ expectedVersion: 0, doc: rackDoc([{ id: 'x', modelId: 'legacy-sample', name: 'Legacy', uBottom: 1 }]), unverifiedDraft: true });
      expect(created.status).toBe(201);
      const res = await admin.post(`${API}/racks/${created.body.id}/approve`).send({ expectedVersion: 1 });
      expect(res.status).toBe(409);
      expect(res.body.error).toBe('Unverified or invalid drafts cannot be approved');
    });
  });

  describe('files and proposal imports (RCK-080..095)', () => {
    it('RCK-095/096 three-step upload, private to its owner, download headers', async () => {
      const a = await upload(pm, 'list.csv', 'text/csv', Buffer.from('Model,Qty\nX,1\n'));
      expect(a.status).toBe('ready');
      const got = await pm.get(a.url);
      expect(got.status).toBe(200);
      expect(got.headers['x-content-type-options']).toBe('nosniff');
      expect(got.headers['cache-control']).toBe('private, no-store');
      expect(got.headers['content-disposition']).toBe('attachment');
      expect((await admin.get(a.url)).status).toBe(404);
      const bad = await pm.post(`${API}/assets/uploads`).send({ name: 'x.svg', size: 3, contentType: 'image/svg+xml' });
      expect(bad.status).toBe(400);
      // size must match what was declared
      const start = await pm.post(`${API}/assets/uploads`).send({ name: 'a.csv', size: 50, contentType: 'text/csv' });
      await pm.put(start.body.uploadURL).set('Content-Type', 'text/csv').send(Buffer.from('Model\nX\n'));
      expect((await pm.post(`${API}/assets/${start.body.asset.id}/complete`).send({})).status).toBe(400);
    });
    it('RCK-080..083/085/090..094 CSV import, presets, plan, commit, tray place', async () => {
      const amp1 = await newDevice({ manufacturer: 'Acme', model: 'AMP-1', category: 'amplification', ru: 2 });
      await newDevice({ manufacturer: 'Acme', model: 'SW-8', category: 'networking', ru: 1, weightLb: 3 });
      const p = await newProject();
      // presets (private per user, unique names)
      const preset = await pm.post(`${API}/proposal-mapping-presets`).send({ name: 'D-Tools', mapping: { manufacturer: 'Brand', model: 'Part', quantity: 'Qty' } });
      expect(preset.status).toBe(200);
      expect((await pm.post(`${API}/proposal-mapping-presets`).send({ name: 'D-Tools', mapping: { model: 'Part' } })).status).toBe(409);
      expect((await pm.post(`${API}/proposal-mapping-presets`).send({ name: 'Bad', mapping: { manufacturer: 'Brand' } })).status).toBe(400);
      expect((await admin.get(`${API}/proposal-mapping-presets`)).body).toEqual([]);
      expect((await pm.put(`${API}/proposal-mapping-presets/${preset.body.id}`).send({ name: 'Renamed', mapping: { model: 'Part' } })).body.name).toBe('Renamed');
      expect((await pm.delete(`${API}/proposal-mapping-presets/${preset.body.id}`)).status).toBe(204);
      const csv = Buffer.from('Brand,Part,Qty,Room,Price\nAcme,AMP-1,2,Rack,10\nAcme,SW-8,1,Rack,5\nOther,Unknown,1,Den,1\n');
      const asset = await upload(pm, 'proposal.csv', 'text/csv', csv);
      const imp = await pm.post(`${API}/proposal-imports`).send({ projectId: p.id, assetId: asset.id, mapping: { manufacturer: 'Brand', model: 'Part', quantity: 'Qty', location: 'Room' } });
      expect(imp.status, JSON.stringify(imp.body)).toBe(200);
      expect(imp.body.headers).toEqual(['Brand', 'Part', 'Qty', 'Room', 'Price']);
      expect(imp.body.warnings).toEqual(['Prices ignored. Review exact matches, quantities and locations before planning.']);
      expect(imp.body.rows.map((r: any) => r.deviceId)).toEqual([amp1.id, expect.any(String), null]);
      expect(imp.body.rows[0].matchReason).toMatch(/review required/);
      // same file into the same project: the earlier import
      const again = await pm.post(`${API}/proposal-imports`).send({ projectId: p.id, assetId: asset.id });
      expect(again.body.id).toBe(imp.body.id);
      // plan
      const small = await pm.post(`${API}/proposal-imports/${imp.body.id}/plan`).send({ name: 'Imported rack', heightU: 3, depthIn: 24, rows: imp.body.rows });
      expect(small.body.doc.devices.map((d: any) => [d.modelId, d.uBottom])).toEqual([[amp1.id, 1], [imp.body.rows[1].deviceId, 3]]);
      expect(small.body.unplaced.map((u: any) => [u.id, u.quantity, u.reason])).toEqual([
        ['row-3', 1, 'No library device selected'], ['row-1', 1, 'Rack capacity exceeded'],
      ]);
      const switchId = imp.body.rows[1].deviceId;
      const rows = imp.body.rows.map((r: any) => (r.id === 'row-2' ? { ...r, deviceId: null } : r));
      const plan = await pm.post(`${API}/proposal-imports/${imp.body.id}/plan`).send({ name: 'Imported rack', heightU: 6, depthIn: 24, rows });
      expect(plan.status, JSON.stringify(plan.body)).toBe(200);
      expect(plan.body.planRevision).toBe(2);
      expect(plan.body.doc.devices.map((d: any) => d.uBottom)).toEqual([1, 3]);
      expect(plan.body.unplaced.map((u: any) => [u.id, u.quantity, u.reason])).toEqual([
        ['row-2', 1, 'No library device selected'], ['row-3', 1, 'No library device selected'],
      ]);
      // commit (idempotent) needs the plan revision
      expect((await pm.post(`${API}/proposal-imports/${imp.body.id}/commit`).send({ planRevision: 1 })).status).toBe(409);
      const commit = await pm.post(`${API}/proposal-imports/${imp.body.id}/commit`).send({ planRevision: 2 });
      expect(commit.body.rackId).toBeTruthy();
      expect((await pm.post(`${API}/proposal-imports/${imp.body.id}/commit`).send({ planRevision: 2 })).body.rackId).toBe(commit.body.rackId);
      expect((await pm.post(`${API}/proposal-imports/${imp.body.id}/plan`).send({ name: 'R', heightU: 6, depthIn: 24, rows })).status).toBe(409);
      // tray place
      const placed = await pm.post(`${API}/proposal-imports/${imp.body.id}/place`).send({ rowId: 'row-2', deviceId: switchId, quantity: 1, uBottom: 5, expectedVersion: 1 });
      expect(placed.status, JSON.stringify(placed.body)).toBe(200);
      expect(placed.body.unplaced.map((u: any) => u.id)).toEqual(['row-3']);
      const rack = (await pm.get(`${API}/racks/${commit.body.rackId}`)).body;
      expect(rack.currentVersion).toBe(2);
      const overlap = await pm.post(`${API}/proposal-imports/${imp.body.id}/place`).send({ rowId: 'row-3', deviceId: amp1.id, quantity: 1, uBottom: 1, expectedVersion: 2 });
      expect(overlap.status).toBe(400);
      expect(overlap.body.error).toBe('Placement overlaps, exceeds rack dimensions, or fails rack validation');
      expect((await pm.post(`${API}/proposal-imports/${imp.body.id}/place`).send({ rowId: 'row-3', deviceId: amp1.id, quantity: 1, uBottom: 1, expectedVersion: 1 })).status).toBe(409);
      // import history on the project
      const history = (await tech.get(`${API}/projects/${p.id}/proposal-imports`)).body;
      expect(history.map((h: any) => h.id)).toEqual([imp.body.id]);
    });
    it('RCK-089 re-import comparison: explicit pairing, removals and placed minimums', async () => {
      const d = await newDevice({ manufacturer: 'Acme', model: 'AMP-1', ru: 1 });
      const p = await newProject();
      const first = await upload(pm, 'v1.csv', 'text/csv', Buffer.from('Manufacturer,Model,Quantity\nAcme,AMP-1,2\nAcme,OLD,1\n'));
      const imp = (await pm.post(`${API}/proposal-imports`).send({ projectId: p.id, assetId: first.id })).body;
      const plan = (await pm.post(`${API}/proposal-imports/${imp.id}/plan`).send({ name: 'R', heightU: 10, depthIn: 24, rows: imp.rows })).body;
      await pm.post(`${API}/proposal-imports/${imp.id}/commit`).send({ planRevision: plan.planRevision });
      const second = await upload(pm, 'v2.csv', 'text/csv', Buffer.from('Manufacturer,Model,Quantity\nAcme,AMP-1,1\nAcme,NEW,1\n'));
      const cmp = await pm.post(`${API}/proposal-imports/${imp.id}/reimport`).send({ assetId: second.id });
      expect(cmp.status, JSON.stringify(cmp.body)).toBe(200);
      expect(cmp.body.status).toBe('pending');
      expect(cmp.body.minimums).toEqual({ 'row-1': 2, 'row-2': 0 });
      const candidate = cmp.body.candidate.id;
      expect((await pm.post(`${API}/proposal-imports/${candidate}/plan`).send({ name: 'R', heightU: 10, depthIn: 24, rows: cmp.body.candidate.rows })).status).toBe(409);
      const tooFew = await pm.post(`${API}/proposal-imports/${candidate}/comparison/resolve`).send({ decisions: [{ rowId: 'row-1', sourceRowId: 'row-1' }, { rowId: 'row-2', sourceRowId: null }], removedIds: ['row-2'] });
      expect(tooFew.status).toBe(400);
      expect(tooFew.body.error).toMatch(/cannot fall below 2/);
      const edited = await pm.post(`${API}/proposal-imports/${candidate}/comparison/resolve`).send({
        decisions: [{ rowId: 'row-1', sourceRowId: 'row-1' }, { rowId: 'row-2', sourceRowId: null }], removedIds: ['row-2'],
        rows: [{ id: 'row-1', manufacturer: 'Acme', model: 'AMP-1', quantity: 2, location: '' }, { id: 'row-2', manufacturer: 'Acme', model: 'NEW', quantity: 1, location: '' }],
      });
      expect(edited.status, JSON.stringify(edited.body)).toBe(200);
      expect(edited.body.status).toBe('resolved');
      expect(edited.body.candidate.rows[0]).toMatchObject({ deviceId: d.id, quantity: 2 });
      const reopened = await pm.post(`${API}/proposal-imports/${candidate}/comparison/reopen`).send({});
      expect(reopened.body.status).toBe('pending');
      expect((await pm.get(`${API}/proposal-imports/${candidate}/comparison`)).body.status).toBe('pending');
      expect((await pm.get(`${API}/proposal-imports/${imp.id}/comparison`)).body).toBeNull();
    });
    it('Excel import works end to end (RCK-081 XLSX)', async () => {
      await newDevice({ manufacturer: 'Acme', model: 'AMP', ru: 1 });
      const p = await newProject();
      const wb = new ExcelJS.Workbook();
      const sheet = wb.addWorksheet('Equipment');
      sheet.addRow(['Brand', 'Model', 'Qty', 'Room']); sheet.addRow(['Acme', 'AMP', 3, 'Rack']);
      const asset = await upload(pm, 'list.xlsx', XLSX, Buffer.from(await wb.xlsx.writeBuffer()));
      const imp = await pm.post(`${API}/proposal-imports`).send({ projectId: p.id, assetId: asset.id });
      expect(imp.status, JSON.stringify(imp.body)).toBe(200);
      expect(imp.body.rows[0]).toMatchObject({ manufacturer: 'Acme', model: 'AMP', quantity: 3, location: 'Rack' });
    });
    it('RCK-084/112 PDF extraction: off without a key; with a (fake) client, rows plus per-user limits', async () => {
      const p = await newProject();
      const pdf = await upload(pm, 'proposal.pdf', 'application/pdf', simplePdf(1));
      const off = await pm.post(`${API}/proposal-imports`).send({ projectId: p.id, assetId: pdf.id });
      expect(off.status).toBe(503);
      expect(off.body.error).toMatch(/OPENAI_API_KEY/);
      await db.delete(aiUsage);
      const ai = fakeAi({ rows: [{ manufacturer: 'Acme', model: 'AMP-100', quantity: 2, location: 'Equipment Room' }] });
      setOpenAIClient(ai.client);
      const ok = await pm.post(`${API}/proposal-imports`).send({ projectId: p.id, assetId: pdf.id });
      expect(ok.status, JSON.stringify(ok.body)).toBe(200);
      expect(ok.body.rows[0]).toMatchObject({ id: 'row-1', model: 'AMP-100', quantity: 2 });
      expect(ok.body.warnings[0]).toMatch(/^AI-extracted PDF/);
      expect((ai.calls[0] as any).model).toBe('gpt-5.4-mini');
      const pdf2 = await upload(pm, 'proposal2.pdf', 'application/pdf', simplePdf(2));
      const wait = await pm.post(`${API}/proposal-imports`).send({ projectId: p.id, assetId: pdf2.id });
      expect(wait.status).toBe(429);
      expect(wait.body.error).toBe('Wait 30 seconds between AI requests');
    });
    it('RCK-106 PDF export: chosen versions, audience, file name, project unchanged', async () => {
      const d = await newDevice();
      const p = await newProject();
      const rack = (await pm.post(`${API}/projects/${p.id}/racks`).send({ expectedVersion: 0, doc: rackDoc([{ id: 'a', modelId: d.id, name: 'Amp', uBottom: 1 }]), unverifiedDraft: false })).body;
      const before = (await pm.get(`${API}/projects/${p.id}`)).body.revision;
      const res = await tech.post(`${API}/projects/${p.id}/export.pdf`).send({ audience: 'technician', racks: [{ rackId: rack.id, version: 1 }] })
        .buffer(true).parse((r, cb) => { const chunks: Buffer[] = []; r.on('data', (c: Buffer) => chunks.push(c)); r.on('end', () => cb(null, Buffer.concat(chunks))); });
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toBe('application/pdf');
      expect(res.headers['content-disposition']).toBe('attachment; filename="Smith-residence-technician-racks.pdf"');
      expect((res.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
      expect((await pm.get(`${API}/projects/${p.id}`)).body.revision).toBe(before);
      expect((await tech.post(`${API}/projects/${p.id}/export.pdf`).send({ audience: 'client', racks: [{ rackId: rack.id, version: 7 }] })).status).toBe(404);
    });
  });

  describe('D-Tools Cloud (RCK-086..088), read-only with a stubbed fetch', () => {
    const remote = '22222222-2222-4222-8222-222222222222';
    const stub = (detail: Record<string, unknown>) => {
      const calls: { url: string; init: RequestInit }[] = [];
      vi.stubGlobal('fetch', async (url: URL, init: RequestInit) => {
        calls.push({ url: String(url), init });
        const u = new URL(String(url));
        const body = u.pathname.endsWith('GetProjects')
          ? { projects: [{ id: remote, name: 'Smith residence', number: 'P-100', stage: 'Contract', modifiedDate: '2026-12-01' }], totalProjects: 1 }
          : detail;
        return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
      });
      return calls;
    };
    const detail = { id: remote, name: 'Smith residence', modifiedDate: '2026-12-01', locations: [{ id: 1, fullName: 'Basement > Rack' }],
      items: [{ id: 5, type: 'Product', brand: 'Acme', model: 'AMP-1', quantity: 1, locationId: 1 }, { id: 6, type: 'Labor', quantity: 3 }] };
    it('without the settings it says the key is not configured and calls nothing', async () => {
      const calls = stub(detail);
      const res = await pm.get(`${API}/dtools-cloud/projects`);
      expect(res.status).toBe(503);
      expect(res.body.error).toBe('D-Tools Cloud API key is not configured on the server');
      expect(calls).toHaveLength(0);
    });
    it('lists, previews and imports with ProTech OS D-Tools settings; GET only', async () => {
      process.env.DTOOLS_API_KEY = 'test-key-not-real';
      process.env.DTOOLS_BASIC_AUTH = 'Basic test-only';
      resetEnvCache();
      const calls = stub(detail);
      await newDevice({ manufacturer: 'Acme', model: 'AMP-1' });
      const list = await tech.get(`${API}/dtools-cloud/projects?search=smith`);
      expect(list.status, JSON.stringify(list.body)).toBe(200);
      expect(list.body).toMatchObject({ totalProjects: 1, projects: [{ id: remote, name: 'Smith residence', number: 'P-100' }] });
      const preview = await tech.get(`${API}/dtools-cloud/projects/${remote}/preview`);
      expect(preview.body.rows).toEqual([expect.objectContaining({ id: `cloud-${remote}-5`, location: 'Basement > Rack', quantity: 1 })]);
      expect(preview.body.warnings[0]).toMatch(/1 non-Product items/);
      const p = await newProject();
      expect((await pm.post(`${API}/dtools-cloud/projects/${remote}/import`).send({ projectId: p.id, expectedFingerprint: 'a'.repeat(64) })).status).toBe(409);
      const imp = await pm.post(`${API}/dtools-cloud/projects/${remote}/import`).send({ projectId: p.id, expectedFingerprint: preview.body.fingerprint, expectedModifiedDate: '2026-12-01' });
      expect(imp.status, JSON.stringify(imp.body)).toBe(200);
      expect(imp.body.source).toEqual({ provider: 'dtools-cloud', projectId: remote, modifiedDate: '2026-12-01' });
      expect(imp.body.rows[0].deviceId).toBeTruthy();
      const same = await pm.post(`${API}/dtools-cloud/projects/${remote}/import`).send({ projectId: p.id, expectedFingerprint: preview.body.fingerprint });
      expect(same.body.id).toBe(imp.body.id);
      expect((await tech.post(`${API}/dtools-cloud/projects/${remote}/import`).send({ projectId: p.id, expectedFingerprint: preview.body.fingerprint })).status).toBe(403);
      const test = await admin.post(`${API}/dtools-cloud/connection-test`).send({});
      expect(test.body).toEqual({ connected: true });
      for (const c of calls) {
        expect(c.url.startsWith('https://dtcloudapi.d-tools.cloud/api/v1/Projects/')).toBe(true);
        expect(c.init.method).toBe('GET');
        expect((c.init.headers as Record<string, string>)['X-API-Key']).toBe('test-key-not-real');
        expect((c.init.headers as Record<string, string>).Authorization).toBe('Basic test-only');
      }
    });
    it('maps D-Tools errors to clear messages', async () => {
      process.env.DTOOLS_API_KEY = 'test-key-not-real';
      process.env.DTOOLS_BASIC_AUTH = 'Basic test-only';
      resetEnvCache();
      vi.stubGlobal('fetch', async () => new Response('no', { status: 401 }));
      const res = await admin.post(`${API}/dtools-cloud/connection-test`).send({});
      expect(res.body).toEqual({ connected: false, error: 'D-Tools Cloud rejected the configured API key' });
    });
  });

  describe('standards, templates, AI arrange and layout tray (RCK-097..105)', () => {
    async function savedRack() {
      const a = await newDevice({ manufacturer: 'Acme', model: 'AMP-1', category: 'amplification', ru: 2 });
      const s = await newDevice({ manufacturer: 'Acme', model: 'SW', category: 'networking', ru: 1, weightLb: 2 });
      const p = await newProject();
      const doc = rackDoc([{ id: 'amp', modelId: a.id, name: 'Amp', uBottom: 1 }]);
      const rack = (await pm.post(`${API}/projects/${p.id}/racks`).send({ expectedVersion: 0, doc, unverifiedDraft: false })).body;
      return { a, s, p, doc, rack };
    }
    it('RCK-097 standards: defaults, admin edit with revision', async () => {
      const std = (await tech.get(`${API}/rack-standards`)).body;
      expect(std).toMatchObject({ id: '00000000-0000-4000-8000-000000000002', revision: 1, ventilationGapU: 1, reservedU: [], groupOrder: [], heavyLow: true });
      const put = await admin.put(`${API}/rack-standards`).send({ expectedRevision: 1, ventilationGapU: 2, reservedU: [12], groupOrder: ['power', 'amplification'], heavyLow: true });
      expect(put.body.revision).toBe(2);
      expect((await admin.put(`${API}/rack-standards`).send({ expectedRevision: 1, ventilationGapU: 2, reservedU: [], groupOrder: [], heavyLow: true })).status).toBe(409);
      expect((await admin.put(`${API}/rack-standards`).send({ expectedRevision: 2, ventilationGapU: 11, reservedU: [], groupOrder: [], heavyLow: true })).status).toBe(400);
    });
    it('RCK-100/101/103 templates: create from a rack, preview, accept as a new rack', async () => {
      const { doc, p } = await savedRack();
      const tpl = await admin.post(`${API}/rack-templates`).send({ name: 'Amp rack', description: 'One amp', doc });
      expect(tpl.status, JSON.stringify(tpl.body)).toBe(201);
      expect(tpl.body.deviceSnapshots).toHaveLength(1);
      expect((await tech.get(`${API}/rack-templates`)).body.map((t: any) => t.name)).toEqual(['Amp rack']);
      expect((await admin.patch(`${API}/rack-templates/${tpl.body.id}`).send({ name: 'Amp rack 2', description: '', doc })).body.name).toBe('Amp rack 2');
      const preview = await pm.post(`${API}/rack-layout/template-preview`).send({ templateId: tpl.body.id, name: 'Den rack' });
      expect(preview.status, JSON.stringify(preview.body)).toBe(200);
      expect(preview.body.doc.rack.name).toBe('Den rack');
      expect(preview.body.valid).toBe(true);
      expect((await admin.get(`${API}/rack-layout/plans/${preview.body.planId}`)).status).toBe(404);
      const accepted = await pm.post(`${API}/rack-layout/plans/${preview.body.planId}/accept`).send({ projectId: p.id, expectedVersion: 0, unverifiedDraft: false });
      expect(accepted.status, JSON.stringify(accepted.body)).toBe(201);
      expect(accepted.body.version).toBe(1);
      expect((await pm.post(`${API}/rack-layout/plans/${preview.body.planId}/accept`).send({ projectId: p.id, expectedVersion: 0, unverifiedDraft: false })).status).toBe(409);
      expect((await admin.get(`${API}/rack-layout/plans/${preview.body.planId}`)).status).toBe(200);
      expect((await admin.delete(`${API}/rack-templates/${tpl.body.id}`)).body).toEqual({ deleted: true });
      expect((await tech.get(`${API}/rack-templates`)).body).toEqual([]);
    });
    it('RCK-102/104/112 AI arrange with a fake AI: validated preview, accept as next version, tray place; limits', async () => {
      const { s, p, doc, rack } = await savedRack();
      const off = await pm.post(`${API}/rack-layout/ai-preview`).send({ doc, quantities: [{ deviceId: s.id, quantity: 1 }], rackId: rack.id, expectedVersion: 1 });
      expect(off.status).toBe(503);
      await db.delete(aiUsage);
      const ai = fakeAi('placeholder');
      (ai.client as any).chat.completions.create = async (req: any) => {
        ai.calls.push(req);
        const payload = JSON.parse(req.messages[1].content);
        const ids = payload.candidates.map((c: any) => c.id);
        const extra = payload.candidates.filter((c: any) => c.originalU === null).map((c: any) => c.id);
        return { choices: [{ message: { content: JSON.stringify({ placements: [{ id: 'amp', uBottom: 1 }, { id: extra[0], uBottom: 5 }], unplacedIds: ids.filter((i: string) => i !== 'amp' && i !== extra[0]) }) } }] };
      };
      setOpenAIClient(ai.client);
      const stale = await pm.post(`${API}/rack-layout/ai-preview`).send({ doc: { ...doc, devices: [] }, quantities: [], rackId: rack.id, expectedVersion: 1 });
      expect(stale.status).toBe(409);
      const preview = await pm.post(`${API}/rack-layout/ai-preview`).send({ doc, quantities: [{ deviceId: s.id, quantity: 2 }], instructions: 'switch up top', rackId: rack.id, expectedVersion: 1 });
      expect(preview.status, JSON.stringify(preview.body)).toBe(200);
      expect(preview.body.diff.added).toHaveLength(1);
      expect(preview.body.unplaced).toEqual([{ deviceId: s.id, quantity: 1, reason: 'AI could not find a valid position' }]);
      expect((ai.calls[0] as any).model).toBe('gpt-5.4-mini');
      const accepted = await pm.post(`${API}/rack-layout/plans/${preview.body.planId}/accept`).send({ projectId: p.id, rackId: rack.id, expectedVersion: 1, unverifiedDraft: false });
      expect(accepted.status, JSON.stringify(accepted.body)).toBe(200);
      expect(accepted.body.version).toBe(2);
      const head = (await pm.get(`${API}/racks/${rack.id}`)).body;
      expect(head.current.source).toBe('ai');
      const tray = (await pm.get(`${API}/racks/${rack.id}/layout-tray`)).body;
      expect(tray).toHaveLength(1);
      const placed = await pm.post(`${API}/rack-layout/plans/${tray[0].id}/place`).send({ deviceId: s.id, quantity: 1, uBottom: 8, expectedVersion: 2 });
      expect(placed.status, JSON.stringify(placed.body)).toBe(200);
      expect(placed.body).toMatchObject({ version: 3, plan: { unplaced: [] } });
      expect((await pm.get(`${API}/racks/${rack.id}/layout-tray`)).body).toEqual([]);
      // 30 s between AI calls
      const again = await pm.post(`${API}/rack-layout/ai-preview`).send({ doc: head.current.doc, quantities: [{ deviceId: s.id, quantity: 1 }], rackId: rack.id, expectedVersion: 2 });
      expect(again.status).toBe(409); // rack moved on to v3 first
      const v3 = (await pm.get(`${API}/racks/${rack.id}`)).body;
      const limited = await pm.post(`${API}/rack-layout/ai-preview`).send({ doc: v3.current.doc, quantities: [{ deviceId: s.id, quantity: 1 }], rackId: rack.id, expectedVersion: 3 });
      expect(limited.status).toBe(429);
    });
    it('RCK-102: an AI answer that omits equipment is rejected', async () => {
      const { s, doc, rack } = await savedRack();
      setOpenAIClient(fakeAi({ placements: [], unplacedIds: [] }).client);
      const res = await pm.post(`${API}/rack-layout/ai-preview`).send({ doc, quantities: [{ deviceId: s.id, quantity: 1 }], rackId: rack.id, expectedVersion: 1 });
      expect(res.status).toBe(502);
      expect(res.body.error).toBe('AI omitted or invented equipment; try again');
    });
  });

  describe('artwork (RCK-074..079)', () => {
    it('job from an uploaded photo, worker with a fake AI, private until accepted, accept sets the device artwork', async () => {
      const d = await newDevice();
      const photo = await sharp({ create: { width: 60, height: 20, channels: 3, background: 'gray' } }).png().toBuffer();
      const asset = await upload(admin, 'front.png', 'image/png', photo);
      const off = await admin.post(`${API}/devices/${d.id}/artwork/jobs`).send({ assetId: asset.id, requestKey: crypto.randomUUID() });
      expect(off.status).toBe(503);
      await db.delete(aiUsage);
      const ai = fakeAi('');
      setOpenAIClient(ai.client);
      const key = crypto.randomUUID();
      const job = await admin.post(`${API}/devices/${d.id}/artwork/jobs`).send({ assetId: asset.id, requestKey: key });
      expect(job.status, JSON.stringify(job.body)).toBe(200);
      expect(job.body.status).toBe('pending');
      expect((await admin.post(`${API}/devices/${d.id}/artwork/jobs`).send({ assetId: asset.id, requestKey: key })).body.id).toBe(job.body.id);
      await wakeArtworkWorker();
      const done = (await admin.get(`${API}/artwork/jobs/${job.body.id}`)).body;
      expect(done.status).toBe('succeeded');
      expect((ai.calls[0] as any).model).toBe('gpt-image-1');
      expect((await pm.get(done.artworkUrl)).status).toBe(404); // not accepted yet: private
      const accepted = await admin.post(`${API}/artwork/jobs/${job.body.id}/accept`).send({});
      expect(accepted.body.accepted).toBe(true);
      const dev = (await pm.get(`${API}/devices/${d.id}`)).body;
      expect(dev.artworkUrl).toBe(done.artworkUrl);
      expect(dev.artworkProvenance).toMatch(/^AI front-panel illustration \(approximate\); source: /);
      const img = await pm.get(done.artworkUrl);
      expect(img.status).toBe(200);
      expect(img.headers['content-disposition']).toBe('inline');
    });
    it('a job left running by a lost worker is failed with no automatic retry', async () => {
      const d = await newDevice();
      const asset = await upload(admin, 'front.png', 'image/png', await sharp({ create: { width: 8, height: 8, channels: 3, background: 'gray' } }).png().toBuffer());
      const { artworkJobs } = await import('@shared/schema/rackbuilder');
      const [adminUser] = await db.select().from((await import('@shared/schema')).users).where(eq((await import('@shared/schema')).users.email, 'admin@protechaudiovideo.com'));
      const [row] = await db.insert(artworkJobs).values({ ownerId: adminUser!.id, deviceId: d.id, assetId: asset.id, requestKey: crypto.randomUUID(), status: 'running' }).returning();
      await wakeArtworkWorker();
      const job = (await admin.get(`${API}/artwork/jobs/${row!.id}`)).body;
      expect(job.status).toBe('failed');
      expect(job.error).toMatch(/No automatic retry/);
    });
  });

  it('the artwork worker is a scheduled job (rackbuilder-artwork, every minute)', () => {
    expect(listJobs().find((j) => j.name === 'rackbuilder-artwork')).toMatchObject({ schedule: '* * * * *' });
  });

  it('RCK-111 unexpected errors get the app’s reply', async () => {
    const p = await newProject();
    await db.update(projectsTable).set({ status: 'design' }).where(eq(projectsTable.id, p.id));
    // A rack with a missing head version is an internal error in the app (Rack head missing).
    const { projectRacks } = await import('@shared/schema/rackbuilder');
    await db.insert(projectRacks).values({ projectId: p.id });
    const res = await pm.get(`${API}/projects/${p.id}`);
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: 'Request failed. Please retry or use a local product image upload.' });
    expect(await db.select().from(rackVersions)).toEqual([]);
  });
});
