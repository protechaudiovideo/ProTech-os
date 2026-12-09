// Rack Builder's browser-side rules (docs/features/rack-builder.md RCK-010..032, 047, 060), tested on the app's
// own pure functions, which ProTech OS runs unchanged (client/src/pages/rackbuilder/lib).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { addDevice, createRack, duplicateDevices, moveDevice, removeDevices, renameDevice, renameRack, validateRackInput } from '@/pages/rackbuilder/lib/rack/actions';
import { depthWarning, findNearestFit, rackUsage, snapTopOffsetToU, validatePlacement } from '@/pages/rackbuilder/lib/rack/placement';
import { categoryBucket, createSampleDoc, getModel, isPlaceable, modelFromDevice, registerDbDevices, setCapturedScope } from '@/pages/rackbuilder/lib/rack/library';
import { DRAFT_KEY, loadDraft, saveDraft } from '@/pages/rackbuilder/lib/rack/storage';
import { clearRecovery, listRecoveries, readRecovery, recoveryKey, writeRecovery } from '@/pages/rackbuilder/lib/projects/recovery';
import { poeBudget, sumBudgets } from '@/pages/rackbuilder/lib/projects/adapters';
import { artworkOf } from '@/pages/rackbuilder/lib/artwork';
import { rackApiPath } from '@/pages/rackbuilder/api/custom-fetch';
import { navItems } from '@/pages/rackbuilder/components/app-shell';
import { ErrorBoundary } from '@/pages/rackbuilder/components/error-boundary';
import type { RackDoc } from '@/pages/rackbuilder/lib/rack/types';

const dev = (id: string, f: Record<string, unknown> = {}) => ({
  id, manufacturer: 'Acme', model: id, category: 'control', ru: 1, width: 'full', depthIn: 12, weightLb: 5, watts: 10,
  verified: true, archived: false, aliases: [], favorite: false, artworkUrl: null, artworkProvenance: null, ...f,
}) as any;
const rack = (devices: RackDoc['devices'] = [], heightU = 10, depthIn = 20): RackDoc =>
  ({ version: 1, rack: { id: 'r', name: 'R', heightU, type: 'floor', depthIn }, devices });

beforeEach(() => {
  setCapturedScope(null);
  registerDbDevices([dev('one'), dev('two', { ru: 2, watts: null, category: 'Amplifier' }), dev('deep', { depthIn: 30 }),
    dev('nodepth', { depthIn: null }), dev('tight', { depthIn: 19 }), dev('noru', { ru: null }), dev('blank', { category: 'Blank panel' })]);
});

describe('placement rules (RCK-014/016/017/029/030)', () => {
  it('RCK-014 snaps the drop to the nearest whole U from the top', () => {
    expect(snapTopOffsetToU(0, 24, 24, 1)).toBe(24);
    expect(snapTopOffsetToU(35, 24, 24, 1)).toBe(23);
    expect(snapTopOffsetToU(48, 24, 24, 2)).toBe(21);
  });
  it('RCK-016 rejects below U1, above the top, overlaps and too deep; warns unknown depth and tight clearance', () => {
    const doc = rack([{ id: 'a', modelId: 'two', name: 'Amp', uBottom: 3 }]);
    expect(validatePlacement(doc, getModel('one')!, 0)).toEqual({ ok: false, reason: 'Extends 1U below U1' });
    expect(validatePlacement(doc, getModel('two')!, 10)).toEqual({ ok: false, reason: 'Extends 1U above U10' });
    expect(validatePlacement(doc, getModel('one')!, 4)).toEqual({ ok: false, reason: 'Overlaps Amp (U3–U4)' });
    expect(validatePlacement(doc, getModel('one')!, 1.5).reason).toBe('Position must be a whole U');
    expect(validatePlacement(doc, getModel('deep')!, 6).reason).toBe('Too deep: 30" exceeds 20" usable depth');
    expect(validatePlacement(doc, getModel('nodepth')!, 6)).toEqual({ ok: true, warning: 'Depth unknown: confirm fit on site' });
    expect(validatePlacement(doc, getModel('tight')!, 6)).toEqual({ ok: true, warning: 'Tight: 1.0" rear clearance for cabling' });
    expect(validatePlacement(doc, getModel('one')!, 6)).toEqual({ ok: true });
    expect(depthWarning(doc, { id: 'x', modelId: 'nodepth', name: 'x', uBottom: 1 })).toBe('Depth unknown');
  });
  it('RCK-017 only library devices with known RU can be placed', () => {
    expect(isPlaceable(getModel('noru'))).toBe(false);
    expect(addDevice(rack(), 'noru', 1)).toEqual({ ok: false, reason: 'Acme noru has unknown RU. An admin must set it before placement.' });
    expect(addDevice(rack(), 'net-sw24', 1).ok).toBe(false); // a legacy sample id
    expect(addDevice(rack(), 'not-a-device', 1)).toEqual({ ok: false, reason: 'This item is not in the ProTech library.' });
    const added = addDevice(rack(), 'one', 1);
    expect(added.ok && added.doc.devices[0]).toMatchObject({ modelId: 'one', name: 'one', uBottom: 1 });
  });
  it('RCK-029 category buckets and RCK-028 face styles', () => {
    expect(['Network Switch', 'Wireless', 'Patch', 'Amplifier', 'speaker', 'UPS', 'Power conditioner', 'Video matrix', 'DSP', 'Security', 'Shelf'].map(categoryBucket))
      .toEqual(['networking', 'networking', 'networking', 'amplification', 'amplification', 'power', 'power', 'control', 'control', 'control', 'accessories']);
    expect(modelFromDevice(dev('b', { category: 'Blank panel' })).face).toBe('blank');
    expect(modelFromDevice(dev('v', { category: 'accessories', model: '1U Vent' })).face).toBe('vent');
    expect(modelFromDevice(dev('p', { category: 'accessories', model: 'Lacing bar' })).face).toBe('panel');
  });
  it('RCK-030 rack usage counts used/free U, known watts and unknown-watt items', () => {
    const u = rackUsage(rack([{ id: 'a', modelId: 'two', name: 'Amp', uBottom: 3 }, { id: 'b', modelId: 'one', name: 'C', uBottom: 1 }]));
    expect(u).toMatchObject({ used: 3, free: 7, total: 10, watts: 10, unknownWatts: 1, byCat: { amplification: 2, control: 1 } });
  });
});

describe('document actions (RCK-012/019..022)', () => {
  it('RCK-012 new rack limits: 4–48U whole, 4–48 in deep; default draft is "Untitled rack", 24U floor, 20"', () => {
    expect(validateRackInput({ name: 'R', heightU: 3, type: 'wall', depthIn: 20 }).heightU).toBeDefined();
    expect(validateRackInput({ name: 'R', heightU: 49, type: 'wall', depthIn: 20 }).heightU).toBeDefined();
    expect(validateRackInput({ name: 'R', heightU: 24.5, type: 'wall', depthIn: 20 }).heightU).toBeDefined();
    expect(validateRackInput({ name: '', heightU: 24, type: 'swing', depthIn: 49 })).toEqual({ name: 'Required', depthIn: '4–48 inches' });
    expect(validateRackInput({ name: 'R', heightU: 24, type: 'floor', depthIn: 19.5 })).toEqual({});
    expect(createRack({ name: ' Den ', heightU: 12, type: 'wall', depthIn: 16 }).rack).toMatchObject({ name: 'Den', heightU: 12, type: 'wall' });
  });
  it('RCK-019/020 move and remove', () => {
    const doc = rack([{ id: 'a', modelId: 'one', name: 'C', uBottom: 1 }, { id: 'b', modelId: 'one', name: 'D', uBottom: 2 }]);
    expect(moveDevice(doc, 'a', 2)).toEqual({ ok: false, reason: 'Overlaps D (U2)' });
    const moved = moveDevice(doc, 'a', 5);
    expect(moved.ok && moved.doc.devices[0]!.uBottom).toBe(5);
    const removed = removeDevices(doc, ['a']);
    expect(removed.ok && removed.doc.devices.map((d) => d.id)).toEqual(['b']);
    expect(removeDevices(doc, [])).toEqual({ ok: false, reason: 'Nothing selected' });
  });
  it('RCK-021 duplicate goes to the nearest free space (ties prefer lower U) and is named "(copy)"', () => {
    const doc = rack([{ id: 'a', modelId: 'one', name: 'C', uBottom: 5 }]);
    expect(findNearestFit(doc, getModel('one')!, 5)).toBe(4);
    const dup = duplicateDevices(doc, ['a']);
    expect(dup.ok && dup.doc.devices[1]).toMatchObject({ name: 'C (copy)', uBottom: 4 });
    const full = rack([{ id: 'a', modelId: 'two', name: 'Amp', uBottom: 1 }], 2);
    expect(duplicateDevices(full, ['a'])).toEqual({ ok: false, reason: 'No free 2U space for a copy of Amp' });
  });
  it('RCK-022 names are trimmed, never empty, and cut to 80 characters', () => {
    const doc = rack([{ id: 'a', modelId: 'one', name: 'C', uBottom: 1 }]);
    expect(renameDevice(doc, 'a', '   ')).toEqual({ ok: false, reason: 'Name cannot be empty' });
    const r = renameDevice(doc, 'a', `  ${'x'.repeat(90)} `);
    expect(r.ok && r.doc.devices[0]!.name).toHaveLength(80);
    const rr = renameRack(doc, ' Zone Amp 1-8 ');
    expect(rr.ok && rr.doc.rack.name).toBe('Zone Amp 1-8');
  });
});

describe('browser storage (RCK-010/011/060), legacy items (RCK-032), PoE (RCK-047), saved snapshots (RCK-055)', () => {
  const store = new Map<string, string>();
  beforeEach(() => {
    store.clear();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k), key: (i: number) => [...store.keys()][i] ?? null, get length() { return store.size; },
    });
  });
  afterEach(() => vi.unstubAllGlobals());
  it('RCK-010 draft round trip; RCK-011 unreadable draft is kept; storage errors are reported', () => {
    expect(loadDraft().doc.rack).toMatchObject({ name: 'Untitled rack', heightU: 24, type: 'floor', depthIn: 20 });
    const doc = rack([{ id: 'a', modelId: 'one', name: 'C', uBottom: 1 }]);
    expect(saveDraft(doc)).toEqual({ ok: true });
    expect(loadDraft().doc).toEqual(doc);
    store.set(DRAFT_KEY, '{"version":2}');
    const bad = loadDraft();
    expect(bad.error).toMatch(/unreadable, so a blank rack was opened/);
    expect(store.get(`${DRAFT_KEY}.unreadable`)).toBe('{"version":2}');
    store.set(DRAFT_KEY, '{not json');
    expect(loadDraft().error).toMatch(/^Could not read browser storage/);
    vi.stubGlobal('localStorage', { setItem: () => { throw Object.assign(new Error('full'), { name: 'QuotaExceededError' }); } });
    expect(saveDraft(doc)).toEqual({ ok: false, error: 'Browser storage is full' });
  });
  it('RCK-060 recovery copies per rack and version', () => {
    const doc = rack();
    expect(recoveryKey('rack1', 3)).toBe('protech.rackbuilder.recovery.v1.rack1.v3');
    expect(writeRecovery('rack1', 3, doc)).toBe(true);
    expect(readRecovery('rack1', 3)?.doc).toEqual(doc);
    expect(listRecoveries('rack1').map((r) => r.version)).toEqual([3]);
    clearRecovery('rack1', 3);
    expect(readRecovery('rack1', 3)).toBeNull();
  });
  it('RCK-032 the legacy sample rack keeps its items as sample models, never library matches', () => {
    const sample = createSampleDoc();
    expect(sample.isSample).toBe(true);
    expect(sample.devices.every((d) => getModel(d.modelId)?.source === 'sample')).toBe(true);
  });
  it('RCK-047 PoE budget: known budgets summed; PoE-capable devices without a budget counted unknown', () => {
    const snap = (id: string, f: Record<string, unknown>) => ({ id, model: id, category: 'control', missing: false, poeBudgetW: null, networkPorts: null, ...f });
    const b = poeBudget({
      doc: { version: 1, rack: { id: 'r', name: 'R', heightU: 10, type: 'floor', depthIn: 20 }, devices: [
        { id: '1', modelId: 'sw', name: 'Switch', uBottom: 1 }, { id: '2', modelId: 'inj', name: 'Injector', uBottom: 2 },
        { id: '3', modelId: 'amp', name: 'Amp', uBottom: 3 }, { id: '4', modelId: 'gone', name: 'Gone', uBottom: 4 },
      ] },
      deviceSnapshots: [snap('sw', { category: 'networking', poeBudgetW: 120 }), snap('inj', { model: 'PoE injector' }), snap('amp', { category: 'amplification' })],
    } as any);
    expect(b).toEqual({ known: 120, unknownSources: 2 });
    expect(sumBudgets([b, b])).toEqual({ known: 240, unknownSources: 4 });
  });
  it('RCK-055 a saved rack draws from its captured snapshots, not today’s library', () => {
    setCapturedScope([{ id: 'one', manufacturer: 'Acme', model: 'Old one', category: 'control', ru: 3, depthIn: 12, watts: 1, verified: true, archived: false, missing: false }]);
    expect(getModel('one')).toMatchObject({ name: 'Old one', ru: 3, source: 'db' });
  });
});

describe('RCK-113 error boundary per route', () => {
  it('catches a crash, shows the fallback, and clears when the route (resetKey) changes', () => {
    const b = new ErrorBoundary({ children: 'page', resetKey: '/projects' });
    expect(b.render()).toBe('page');
    b.state = ErrorBoundary.getDerivedStateFromError('boom');
    expect(b.state.error?.message).toBe('boom');
    expect((b.render() as { props: { error: Error } }).props.error.message).toBe('boom');
    const reset = vi.spyOn(b, 'setState').mockImplementation(() => {});
    (b as unknown as { props: unknown }).props = { children: 'page', resetKey: '/library' };
    b.componentDidUpdate({ children: 'page', resetKey: '/projects' });
    expect(reset).toHaveBeenCalledWith({ error: null });
  });
});

describe('ProTech OS adjustments', () => {
  it('API calls and artwork links go to /api/rackbuilder', () => {
    expect(rackApiPath('/api/devices')).toBe('/api/rackbuilder/devices');
    expect(rackApiPath('/api/rackbuilder/devices')).toBe('/api/rackbuilder/devices');
    expect(artworkOf({ artworkUrl: '/api/assets/abc/content', artworkProvenance: null }).url).toBe('/api/rackbuilder/assets/abc/content');
  });
  it('RCK-004/005 section tabs: Alerts for admins only; Team is replaced by ProTech OS user admin', () => {
    expect(navItems(false).map((n) => n.label)).toEqual(['Editor', 'Projects', 'Library', 'Standards', 'Arrange', 'Requests']);
    expect(navItems(true).map((n) => n.label)).toEqual(['Editor', 'Projects', 'Library', 'Standards', 'Arrange', 'Requests', 'Alerts']);
  });
});
