import { expect, it } from 'vitest';
import type { DraftLine, DraftPlan } from '@shared/schema/consultations';
import { standardsGaps } from '../../server/proposals/consultations/standards-checks';

function item(sku: string, overrides: Partial<DraftLine> = {}): DraftLine {
  return {
    sku,
    productId: sku,
    key: sku,
    quantity: 1,
    source: 'catalog',
    room: 'Office',
    name: 'Item',
    manufacturer: '',
    model: '',
    category: '',
    system: '',
    note: '',
    priceCents: 500,
    costCents: 200,
    msrpCents: null,
    laborHoursPerUnit: 1,
    taxable: true,
    imageUrl: '',
    ...overrides,
  };
}
function draft(...lines: DraftLine[]): DraftPlan {
  return {
    title: '',
    summary: '',
    scope: '',
    assumptions: [],
    rooms: [],
    lines,
    labor: [],
    openQuestions: [],
    finished: false,
  };
}
const keys = (p: DraftPlan, s = '') => standardsGaps(p, s).map((g) => g.key);
const drive = item('UACC-HDD-E-16TB', { laborHoursPerUnit: 0 });
const box = item('UACC-Camera-JB-W', { laborHoursPerUnit: 0.01 });
const camera = item('UVC-G6-Turret-W');

it('combines missing accessory labor into one review without assigning hours or repricing', () => {
  const p = draft(box, drive, { ...drive, room: 'Rack' });
  const before = structuredClone(p);
  const gaps = standardsGaps(p, '');
  expect(gaps).toMatchObject([{ key: 'standards.labor', critical: true, searches: [] }]);
  expect(gaps[0].question).toContain('16 TB drive');
  expect(gaps[0].question).toContain('white UniFi camera junction box');
  expect(p).toEqual(before);
});

it('honors nonzero catalog time, explicit separate labor, unrelated and similar SKUs', () => {
  const p = draft({ ...box, laborHoursPerUnit: 0.25 }, drive, item('UACC-Camera-JB-B', { laborHoursPerUnit: 0 }));
  p.labor.push({ key: '1', description: 'Install hard drive', room: 'Office', hours: 0.2, note: '' });
  expect(keys(p)).toEqual([]);
  p.labor[0].room = 'Bedroom';
  expect(keys(p)).toEqual(['standards.labor']);
  expect(keys(draft({ ...drive, note: 'Labor included in installation' }))).toEqual([]);
});

it('checks the camera finish and quantity, defers catalog searches until scope calls for hardware', () => {
  const p = draft(camera, item('UACC-Camera-JB-B'));
  expect(standardsGaps(p, 'Keep the existing NVR.')).toMatchObject([{ key: 'standards.mount', searches: [] }]);
  p.lines = [{ ...camera, quantity: 2 }, item('UACC-Camera-JB-W')];
  expect(standardsGaps(p, 'We need junction boxes. Reuse the NVR.')).toMatchObject([
    { key: 'standards.mount', searches: ['UACC-Camera-JB'] },
  ]);
  p.lines = [{ ...camera, quantity: 2 }, item('UACC-Camera-DM-W')];
  expect(keys(p, 'Reuse the NVR.')).toEqual([]);
});

it('rejects the compact candidate for a Pro turret and recognizes existing storage and mounts', () => {
  expect(keys(draft(item('UVC-G6-Pro-Turret'), item('UACC-Camera-CJB-W')))).toEqual([
    'standards.mount',
    'standards.recording',
  ]);
  expect(keys(draft(camera, item('UNVR')), 'Reuse our camera mounts. The client supplied the drives.')).toEqual([]);
  expect(keys(draft(camera, item('UNVR'), item('UACC-HDD-E-24TB'), item('UACC-Camera-JB-W')))).toEqual([]);
});

it('does not count optional storage or turn a retention check into an automatic drive search', () => {
  const p = draft(item('UNVR-Pro'), { ...drive, note: 'Optional upgrade' });
  expect(standardsGaps(p, 'Maybe include hard drives.')).toMatchObject([{ key: 'standards.storage', searches: [] }]);
  expect(standardsGaps(p, 'Include hard drives.')[0].searches).toEqual(['surveillance hard drive']);
  p.lines[1].note = 'Owner-supplied';
  expect(keys(p)).toEqual([]);
});

it('detects the repeated small-area exception and an explicitly conflicting Wi-Fi generation', () => {
  const p = draft(item('AN-320-AP-I', { quantity: 2 }));
  expect(keys(p, 'We want Wi-Fi 7.')).toEqual(['standards.wifi', 'standards.coverage']);
  expect(keys(p, 'We want AN-320-AP-I. Maybe Wi-Fi 7 later.')).toEqual([]);
  expect(keys(draft(item('AN-520-AP-I')), 'Do not install WiFi 7.')).toEqual([]);
});

it('checks actual combinations, package multipliers and provider handoff without duplicating generic dependencies', () => {
  const p = draft(
    ...[
      'AN-220-RT',
      'OVRC-300-PRO',
      'S33',
      'QC-PROA7PLUS-FA',
      'QC-PROWIFI',
      'C4-CORE-LITE-TS-V-BL',
      'C4-HALO-TS-BL',
    ].map((k) => item(k)),
    item('SR-LACEBAR-H-OFF2', { quantity: 3 }),
    item('OS80', { quantity: 2 }),
  );
  const gaps = standardsGaps(p, 'We have fiber internet.');
  expect(gaps.map((g) => g.key)).toEqual([
    'standards.hub',
    'standards.modem',
    'standards.radio',
    'standards.remote',
    'standards.pairs',
    'standards.packs',
  ]);
  expect(gaps.every((g) => !g.critical && !g.searches.length)).toBe(true);
  expect(gaps.at(-2)?.question).toContain('4 individual speakers');
  expect(gaps.at(-1)?.question).toContain('15 individual lacing bars');
});

it('ignores excluded and zero quantities and never sends untrusted room or speech to catalog searches', () => {
  const secret = 'Private discussion';
  const p = draft(
    { ...camera, note: 'Existing camera' },
    item('AN-320-AP-I', { quantity: 0 }),
    { ...box, note: 'Future work' },
    item('UNVR', { room: secret }),
  );
  expect(keys(p)).toEqual(['standards.storage']);
  expect(JSON.stringify(standardsGaps(p, 'Include hard drives. ' + secret))).not.toContain(secret);
});

it('does not use a spare mount in another room or assume a negated recorder is available', () => {
  const p = draft(camera, { ...camera, room: 'Porch' }, item('UACC-Camera-JB-W', { quantity: 2 }));
  expect(keys(p, 'There is no existing NVR.')).toEqual(['standards.mount', 'standards.recording']);
  p.lines[2].quantity = 1;
  p.lines.push(item('UACC-Camera-JB-W', { room: 'Porch' }));
  expect(keys(p, 'Keep the existing NVR.')).toEqual([]);
  expect(keys(p, 'Keep the existing NVR. However we cannot reuse the NVR.')).toEqual(['standards.recording']);
});

it('does not look up an accessory after a later deferral or exclusion', () => {
  const p = draft(camera, item('UNVR'));
  const speech = 'Install camera mounts. Include hard drives. Skip the hard drives. Camera mounts are optional.';
  const gaps = standardsGaps(p, speech);
  expect(gaps.map((g) => g.key)).toEqual(['standards.mount', 'standards.storage']);
  expect(gaps.flatMap((g) => g.searches)).toEqual([]);
});

it('checks blank patch panels and optional Araknis patching against the selected equipment', () => {
  const router = item('AN-220-RT');
  const panel = item('TEST', {name:'Blank patch panel'});
  expect(keys(draft(router,panel))).toEqual(expect.arrayContaining(['standards.patch','standards.termination']));
  expect(keys(draft(router,panel,item('JACK',{name:'Cat6 keystone jacks'})), 'Install a patch panel.')).not.toContain('standards.termination');
});
