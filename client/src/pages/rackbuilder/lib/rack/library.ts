import type { Device } from '@/pages/rackbuilder/api';
import { artworkOf } from '@/pages/rackbuilder/lib/artwork';
import type { Category, DeviceModel, FaceStyle, RackDoc } from './types';

/**
 * SAMPLE LIBRARY — UNVERIFIED.
 * Generic placeholder equipment with approximate dimensions for layout demos only.
 * Do not use for procurement, load or thermal calculations.
 */
const m = (x: Omit<DeviceModel, 'verified' | 'source'>): DeviceModel => ({ ...x, verified: false, source: 'sample' });

export const SAMPLE_LIBRARY: DeviceModel[] = [
  m({ id: 'net-gw', category: 'networking', name: 'Gateway / Firewall', manufacturer: 'Generic', ru: 1, depthIn: 10, watts: 25, face: 'device' }),
  m({ id: 'net-sw24', category: 'networking', name: '24-Port PoE+ Switch', manufacturer: 'Generic', ru: 1, depthIn: 13, watts: 400, face: 'device' }),
  m({ id: 'net-sw48', category: 'networking', name: '48-Port PoE+ Switch', manufacturer: 'Generic', ru: 1, depthIn: 16, watts: 720, face: 'device' }),
  m({ id: 'net-patch', category: 'networking', name: 'Cat6 Patch Panel, 24-Port', manufacturer: 'Generic', ru: 1, depthIn: 4, face: 'panel' }),
  m({ id: 'amp-2ch', category: 'amplification', name: '2-Channel Power Amplifier', manufacturer: 'Generic', ru: 2, depthIn: 14, watts: 480, face: 'device' }),
  m({ id: 'amp-8ch', category: 'amplification', name: '8-Channel Distributed Amp', manufacturer: 'Generic', ru: 2, depthIn: 15, watts: 620, face: 'device' }),
  m({ id: 'amp-16ch', category: 'amplification', name: '16-Channel Amplifier', manufacturer: 'Generic', ru: 2, depthIn: 17.5, watts: 950, face: 'device' }),
  m({ id: 'amp-sub', category: 'amplification', name: 'Subwoofer Amplifier', manufacturer: 'Generic', ru: 1, depthIn: 12, watts: 350, face: 'device' }),
  m({ id: 'ctl-proc', category: 'control', name: 'Control Processor', manufacturer: 'Generic', ru: 1, depthIn: 9, watts: 18, face: 'device' }),
  m({ id: 'ctl-matrix', category: 'control', name: '8x8 HDMI Matrix', manufacturer: 'Generic', ru: 2, depthIn: 12.5, watts: 60, face: 'device' }),
  m({ id: 'ctl-dsp', category: 'control', name: 'Audio DSP, 12x8', manufacturer: 'Generic', ru: 1, depthIn: 10, watts: 32, face: 'device' }),
  m({ id: 'ctl-stream', category: 'control', name: 'Multi-Zone Streamer', manufacturer: 'Generic', ru: 1, depthIn: 8.5, watts: 22, face: 'device' }),
  m({ id: 'pwr-cond', category: 'power', name: 'Power Conditioner, 9-Outlet', manufacturer: 'Generic', ru: 1, depthIn: 11, face: 'device' }),
  m({ id: 'pwr-pdu', category: 'power', name: 'Metered PDU, 8-Outlet', manufacturer: 'Generic', ru: 1, depthIn: 7, face: 'device' }),
  m({ id: 'pwr-ups', category: 'power', name: 'UPS 1500VA Line-Interactive', manufacturer: 'Generic', ru: 2, depthIn: 19, face: 'device' }),
  m({ id: 'acc-blank1', category: 'accessories', name: 'Blank Panel', manufacturer: 'Generic', ru: 1, depthIn: 0.5, face: 'blank' }),
  m({ id: 'acc-blank2', category: 'accessories', name: 'Blank Panel', manufacturer: 'Generic', ru: 2, depthIn: 0.5, face: 'blank' }),
  m({ id: 'acc-vent1', category: 'accessories', name: 'Vent Panel', manufacturer: 'Generic', ru: 1, depthIn: 0.5, face: 'vent' }),
  m({ id: 'acc-vent2', category: 'accessories', name: 'Vent Panel', manufacturer: 'Generic', ru: 2, depthIn: 0.5, face: 'vent' }),
  m({ id: 'acc-shelf1', category: 'accessories', name: 'Cantilever Shelf', manufacturer: 'Generic', ru: 1, depthIn: 14, face: 'shelf' }),
  m({ id: 'acc-shelf2', category: 'accessories', name: 'Vented Shelf', manufacturer: 'Generic', ru: 2, depthIn: 18, face: 'shelf' }),
  m({ id: 'acc-lace', category: 'accessories', name: 'Lacing Bar / Cable Manager', manufacturer: 'Generic', ru: 1, depthIn: 3, face: 'panel' }),
];

const SAMPLE_BY_ID = new Map(SAMPLE_LIBRARY.map((x) => [x.id, x]));
let DB_BY_ID = new Map<string, DeviceModel>();
const MISSING = new Map<string, DeviceModel>();
/** Version-preserved device snapshots from saved racks; used when a library record is archived, changed away or missing. */
const SNAP_BY_ID = new Map<string, DeviceModel>();

type Snap = Parameters<typeof registerSnapshots>[0][number];
const CAPTURED = new Map<string, { model: DeviceModel; archived: boolean }>();
const CAPTURED_MODELS = new Map<string, DeviceModel>();

/** Scope captured snapshots of the rack being edited so they take precedence over live library records. Pass null to clear. */
export function setCapturedScope(snaps: Snap[] | null) {
  CAPTURED.clear();
  CAPTURED_MODELS.clear();
  for (const s of snaps ?? []) {
    if (s.missing) continue;
    CAPTURED.set(s.id, { model: snapModel(s), archived: s.archived });
  }
}

export function snapModel(s: Snap): DeviceModel {
  return {
    id: s.id,
    category: categoryBucket(s.category ?? ''),
    name: s.model,
    manufacturer: s.manufacturer ?? 'Unknown',
    ru: s.ru != null && s.ru >= 1 ? s.ru : 1,
    depthIn: s.depthIn,
    watts: s.watts,
    face: 'device',
    verified: s.verified,
    source: 'missing',
    categoryLabel: s.archived ? 'Archived (saved snapshot)' : 'Saved snapshot',
    artworkUrl: artworkOf(s).url,
  };
}

export function registerSnapshots(snaps: { artworkUrl?: string | null; artworkProvenance?: string | null; id: string; manufacturer: string | null; model: string; category: string | null; ru: number | null; depthIn: number | null; watts: number | null; verified: boolean; archived: boolean; missing: boolean }[]) {
  for (const s of snaps) {
    if (s.missing) continue;
    SNAP_BY_ID.set(s.id, snapModel(s));
  }
}

export function categoryBucket(category: string): Category {
  const c = category.toLowerCase();
  if (/network|switch|router|gateway|firewall|wifi|wireless|patch/.test(c)) return 'networking';
  if (/amp|audio|speaker/.test(c)) return 'amplification';
  if (/power|ups|pdu|condition|battery/.test(c)) return 'power';
  if (/control|video|matrix|signal|processor|stream|dsp|av|media|security|surveil/.test(c)) return 'control';
  return 'accessories';
}

function faceFor(d: Device): FaceStyle {
  const t = `${d.category} ${d.model}`.toLowerCase();
  if (/blank/.test(t)) return 'blank';
  if (/vent/.test(t)) return 'vent';
  if (/shelf/.test(t)) return 'shelf';
  if (/patch panel|lacing|cable manag/.test(t)) return 'panel';
  return 'device';
}

/** Library records with unknown RU get ru 0 here; they are never placeable (addDevice rejects them). */
export function modelFromDevice(d: Device): DeviceModel {
  return {
    id: d.id,
    category: categoryBucket(d.category),
    categoryLabel: d.category,
    name: d.model,
    manufacturer: d.manufacturer,
    ru: d.ru ?? 0,
    depthIn: d.depthIn ?? null,
    watts: d.watts ?? null,
    face: faceFor(d),
    verified: !!d.verified,
    source: 'db',
    artworkUrl: artworkOf(d).url,
  };
}

/** Replace the in-memory ProTech library registry. Call before rendering the rack with new data. */
export function registerDbDevices(devices: Device[]) {
  DB_BY_ID = new Map(devices.map((d) => [d.id, modelFromDevice(d)]));
  return DB_BY_ID;
}

export const isPlaceable = (m: DeviceModel | undefined) => !!m && m.source === 'db' && m.ru >= 1;

/**
 * Resolve a placed item. Database records win; legacy Phase 1 sample IDs resolve to their original
 * sample definition (never relabeled as library items); anything else becomes an explicit 1U
 * "missing" stub so it stays visible instead of silently disappearing.
 */
export function getModel(id: string): DeviceModel | undefined {
  const db = DB_BY_ID.get(id);
  const cap = CAPTURED.get(id);
  if (cap) {
    // Stored placement: the version's captured snapshot wins over the live record. Live presence only decides
    // whether it is still a current library item (sent to validation) or archived/missing.
    const live = !!db && !cap.archived;
    const key = `${id}:${live}`;
    let m = CAPTURED_MODELS.get(key);
    if (!m) { m = { ...cap.model, source: live ? 'db' : 'missing' }; CAPTURED_MODELS.set(key, m); }
    return m;
  }
  if (db) return db;
  const snap = SNAP_BY_ID.get(id);
  if (snap) return snap;
  const sample = SAMPLE_BY_ID.get(id);
  if (sample) return sample;
  let miss = MISSING.get(id);
  if (!miss) {
    miss = { id, category: 'accessories', name: 'Not in ProTech library', manufacturer: 'Unknown', ru: 1, depthIn: null, watts: null, face: 'device', verified: false, source: 'missing' };
    MISSING.set(id, miss);
  }
  return miss;
}

/** Legacy Phase 1 sample rack. Kept only so older drafts remain interpretable. */
export function createSampleDoc(): RackDoc {
  const d = (id: string, modelId: string, name: string, uBottom: number) => ({ id, modelId, name, uBottom });
  return {
    version: 1,
    isSample: true,
    rack: { id: 'sample', name: 'SAMPLE — Hawthorne Residence, Media Closet', heightU: 24, type: 'floor', depthIn: 20 },
    devices: [
      d('s1', 'net-patch', 'Patch Panel A', 24),
      d('s2', 'acc-lace', 'Lacing Bar', 23),
      d('s3', 'net-sw24', 'Core Switch', 22),
      d('s4', 'net-gw', 'Gateway', 21),
      d('s5', 'acc-vent1', 'Vent', 20),
      d('s6', 'ctl-proc', 'Main Controller', 19),
      d('s7', 'ctl-matrix', 'Video Matrix', 17),
      d('s8', 'ctl-stream', 'Whole-Home Streamer', 16),
      d('s9', 'ctl-dsp', 'Theater DSP', 15),
      d('s10', 'acc-blank1', 'Blank', 14),
      d('s11', 'amp-8ch', 'Zone Amp 1-8', 12),
      d('s12', 'acc-vent1', 'Vent', 11),
      d('s13', 'amp-2ch', 'Patio Amp', 9),
      d('s14', 'acc-vent2', 'Vent', 7),
      d('s15', 'acc-shelf2', 'Utility Shelf', 5),
      d('s16', 'pwr-cond', 'Conditioner', 4),
      d('s17', 'pwr-ups', 'UPS', 1),
    ],
  };
}
