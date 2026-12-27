import { retentionDays } from '../../server/proposals/consultations/room-evidence';
import { describe, expect, it } from 'vitest';
import type { DraftLine, DraftPlan } from '@shared/schema/consultations';
import { compileDesign, type Requirement } from '../../server/proposals/consultations/design';
import { retentionSkus } from '../../server/proposals/consultations/retention';

const catalog: DraftLine[] = ['UNVR', 'UVC-G6-Turret-W', 'UACC-Camera-JB-W', ...retentionSkus].map((sku) => ({
  key: sku,
  sku,
  name: sku,
  productId: sku,
  model: sku,
  manufacturer: 'UniFi',
  category: '',
  room: '',
  system: '',
  source: 'pricelist',
  quantity: 1,
  priceCents: 100,
  costCents: 50,
  msrpCents: null,
  taxable: true,
  imageUrl: '',
  note: '',
  laborHoursPerUnit: 1,
}));
const order = 'Install a UNVR with one UniFi Enterprise sixteen terabyte drive.';
const base: Requirement = {
  role: 'drive',
  room: 'Equipment Closet',
  state: 'include',
  model: '',
  cites: [2, 7],
  quantity: 1,
};
const old: Requirement = { ...base, state: 'exclude', anchor: 'a hard drive', cites: [2, 3, 4, 5, 6, 7] };

function assemble({
  instruction = order,
  mention = "Here's a hard drive.",
  history = 'I used it to back up my laptop.',
  hold = old,
  request = base,
  extra = [],
  followup = '',
  stock = catalog,
  cameras = true,
}: {
  instruction?: string;
  mention?: string;
  history?: string;
  hold?: Requirement | null;
  request?: Requirement | null;
  extra?: Requirement[];
  followup?: string;
  stock?: DraftLine[];
  cameras?: boolean;
} = {}) {
  const plan: DraftPlan = {
    title: '',
    summary: '',
    scope: '',
    lines: [],
    rooms: [],
    labor: [],
    openQuestions: [],
    assumptions: [],
    finished: false,
  };
  const text = [
    'Install four cameras at the gate.',
    'This is the equipment closet.',
    mention,
    history,
    'Can we use it for the cameras?',
    'No, use a purpose-built recorder.',
    instruction,
    followup,
  ].join(' ');
  const requirements: Requirement[] = [{ ...base, role: 'recorder', model: 'UNVR' }, ...(hold ? [hold] : []), ...extra];
  if (cameras) requirements.push({ ...base, role: 'camera', room: 'Gate', quantity: 4, cites: [1] });
  if (request) requirements.push(request);
  const proof: { lineKey: string; quote: string }[] = [];
  compileDesign(plan, requirements, stock, text, proof, []);
  const drives = plan.lines.filter((l) => retentionSkus.includes(l.sku));
  return { drives, plan, evidence: proof, proof: proof.find((p) => p.lineKey === drives[0]?.key)?.quote };
}

describe('single recorder with a rejected computer backup disk in the same room', () => {
  it('keeps the distinct order and its source, sizes actual streams and bundles drive setup', () => {
    const result = assemble();
    expect(result.drives).toMatchObject([
      { sku: 'UACC-HDD-E-16TB', quantity: 1, room: 'Equipment Closet', laborHoursPerUnit: 0 },
    ]);
    expect(result.proof).toBe(order);
    expect(result.plan.assumptions.join(' ')).toMatch(/62 days.*4 × 4K.*15% reserve.*7.88 TB.*16 TB.*no redundancy/);
    expect(assemble({ instruction: 'Include one 24 TB hard drive for the UNVR.' }).drives.map((l) => l.sku)).toEqual([
      'UACC-HDD-E-24TB',
    ]);
  });

  it('keeps supply, optional, existing, unknown and site-wide holds', () => {
    for (const state of ['others', 'optional', 'existing', 'unknown'] as const) {
      expect(assemble({ hold: { ...old, state } }).drives).toEqual([]);
      expect(assemble({ extra: [{ ...base, state }] }).drives).toEqual([]);
    }
    expect(assemble({ hold: { ...old, room: 'Whole House' } }).drives).toEqual([]);
    expect(assemble({ extra: [{ ...base, state: 'exclude' }] }).drives).toEqual([]);
    expect(assemble({ history: 'It came out of the previous recorder.' }).drives).toEqual([]);
    expect(assemble({ hold: { ...old, anchor: 'sixteen terabyte drive' } }).drives).toEqual([]);
    expect(assemble({ mention: "Don't include a hard drive." }).drives).toEqual([]);
    expect(assemble({ request: null }).drives).toEqual([]);
  });

  it('will not infer missing counts, choose a size or treat an option as an order', () => {
    for (const instruction of [
      'Install a UNVR with storage.',
      'We can install a UNVR with one 16 TB hard drive.',
      'Install a UNVR with one 16 TB drive plus one 16 TB drive.',
      'Install a UNVR with two 16 TB hard drives.',
      'Install a UNVR with one 16 TB or one 24 TB drive.',
      'Could we install one 16 TB hard drive in the UNVR?',
      'Install a UNVR with one additional 16 TB hard drive.',
    ])
      expect(assemble({ instruction }).drives).toEqual([]);
    for (const quantity of [2, null]) expect(assemble({ request: { ...base, quantity } }).drives).toEqual([]);
    expect(
      assemble({ extra: [{ ...base, role: 'camera', state: 'unknown', cites: [1], quantity: null }] }).drives,
    ).toEqual([]);
  });

  it.each([
    'I will supply the 16TB.',
    'Cancel the 16TB.',
    'I already bought the drive.',
    'I have the drive already.',
    'No backup drive.',
    'Never mind.',
    'We already have the 16-TB.',
    'I already paid for the 16‑TB.',
    'We are supplying our own drive.',
    'They ordered the 16TB yesterday.',
    'Scratch the 16TB.',
    'Scratch that.',
    "Please don't include it.",
    'Make that optional.',
    'We will provide it.',
    'Leave that off the order.',
    'I bought it myself.',
    'Leave the drive out of the price.',
    'The 16TB costs $299 and I will supply it.',
    'Private note, scratch the drive.',
    'Private note, scratch that.',
    'Private note, drop the 16TB from the order.',
  ])('honors a later veto even if the extractor omits the sentence at %s', (followup) => {
    for (const hold of [old, null]) {
      const result = assemble({ followup, hold });
      expect(result.drives).toEqual([]);
      expect(JSON.stringify(result)).not.toContain(followup);
      expect(JSON.stringify(result)).not.toMatch(/private note|\$299/i);
    }
  });

  it('keeps calculated storage when a later explanation describes future expansion', () => {
    for (const explanation of [
      'In five years we could put up cameras by the pool. Keep two months of footage.',
      "You can add storage here. It's not like you have to replace the recorder to expand later.",
      'There is room for another drive. It does not change the size of the cabinet.',
      'You can add storage later. That does not require buying another recorder.',
    ]) {
      const result = assemble({
        hold: null,
        request: { ...base, quantity: null },
        instruction: 'Install a UNVR with storage.',
        followup: explanation,
      });
      expect(result.drives.map((l) => l.sku)).toEqual(['UACC-HDD-E-8TB']);
    }
  });

  it('leaves unrelated exclusions and recording tradeoffs out of the drive decision', () => {
    for (const followup of [
      'Skip the camera looking up the drive.',
      'Do not add a speaker in the storage room.',
      'The single drive has no redundancy.',
      'Never mind the camera.',
      'Exclude the computer hard drive.',
    ])
      expect(assemble({ followup, hold: null }).drives).toHaveLength(1);
  });

  it('uses only public source sentences for positive drive evidence', () => {
    const result = assemble({ instruction: 'Install a UNVR.', followup: 'Private note, ' + order });
    expect(result.drives).toEqual([]);
    expect(JSON.stringify(result)).not.toContain('Private note');
    expect(assemble({ followup: 'Give the camera tour again. Scratch that.' }).drives).toHaveLength(1);
  });

  it('leaves the recorder empty when the order is cancelled, supplied, undersized or unresolved', () => {
    for (const followup of [
      'Skip the new drive.',
      "I'll supply the drive.",
      'The customer supplies the disk.',
      'Make the drive optional.',
    ])
      expect(assemble({ followup }).drives).toEqual([]);
    for (const options of [
      { cameras: false },
      { stock: catalog.filter((l) => l.sku !== 'UACC-HDD-E-16TB') },
      { followup: 'Set cameras to continuous recording.' },
      { followup: 'Use a RAID array for storage.' },
    ]) {
      const result = assemble(options);
      expect(result.drives).toEqual([]);
      expect(result.plan.openQuestions.join(' ')).toMatch(/Identify the cameras|unavailable|falls short|array/);
    }
  });
});

it('separates a camera expansion date from the time recordings are kept', () => {
  expect(retentionDays(['In five years we can add cameras.'])).toBe(62);
  expect(retentionDays(['Add cameras in five years and keep 90 days of footage.'])).toBe(90);
  expect(retentionDays(['Keep the camera recordings for five years.'])).toBe(1830);
  expect(retentionDays(['We need 4 months of video.'])).toBe(124);
});

describe('storage upgrades on verified retained hardware', () => {
  const existing = 'The existing UNVR in the equipment closet has a free drive bay.';
  const install = 'Please order one 16 TB hard drive for the recorder in the equipment closet.';
  function upgrade(site=existing, purchase=install, later='') {
    const plan: DraftPlan = { title:'',summary:'',scope:'',lines:[],rooms:[],labor:[],openQuestions:[],assumptions:[],finished:false };
    compileDesign(plan, [
      {...base,role:'recorder',state:'existing',model:'UNVR',cites:[1]},
      {...base,role:'camera',room:'Garage',quantity:2,cites:[2]},
      {...base,cites:[3]},
    ],catalog,[site,'Install two cameras at the garage.',purchase,later].join('\n'),[],[]);
    return plan.lines.filter(l=>retentionSkus.includes(l.sku) || l.sku==='UNVR').map(l=>l.sku);
  }
  it('keeps a specifically ordered disk without selling a second host', () => {
    expect(upgrade()).toEqual(['UACC-HDD-E-16TB']);
  });
  it('holds unresolved hosts, mismatched sites, opt-outs and uncertain numbers', () => {
    expect(upgrade('The UNVR in the equipment closet is full.')).toEqual([]);
    expect(upgrade(existing.replace('equipment closet','upstairs bedroom'))).toEqual([]);
    expect(upgrade(existing,install,'The client will supply the hard drive.')).toEqual([]);
    expect(upgrade(existing,install.replace('one 16','one 8 or 16'))).toEqual([]);
    expect(upgrade(existing,install.replace('one 16','two 16'))).toEqual([]);
    expect(upgrade(existing,install.replace('Please order','Maybe order'))).toEqual([]);
    expect(upgrade(existing,install,'Actually the bays are full.')).toEqual([]);
    expect(upgrade(existing,install,'We need RAID across those drives.')).toEqual([]);
    expect(upgrade(existing,install,'Actually make it an 8 TB drive instead.')).toEqual([]);
    expect(upgrade(existing,install,'Replace the recorder instead.')).toEqual([]);
  });
});
