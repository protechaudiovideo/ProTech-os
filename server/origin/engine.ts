// Origin Calculator engine, ported line for line from protech-origin-calculator
// `api/lib/amplifiers.ts` (power lookups) and `api/lib/calculator.ts` (project calculation).
// Rules: CALCULATOR_RULES.md (docs/origin/CALCULATOR_RULES.md). Results must stay identical to the
// Replit app's; tests/server/origin-engine.test.ts compares them with outputs of the original code.
//
// Changes from the original (Ben's picks, decision D-20 / D-13):
// - The catalog is loaded once per request and passed in (A-ORG-15); the engine is a pure function.
// - Groups with quantity <= 0 are skipped in both modes (A-ORG-09; the original skipped only Lo-Z).
// - Demands are keyed by zone index + group index, not by zone name + speaker name (A-ORG-10), so
//   two zones with the same name, or the same speaker twice in one zone, are no longer merged.
// - One status scale (D-13, `loadStatus`); the scale itself is unchanged here.
// - The unused `debugMode` argument, `countAvailableSlots`, `getBtlWattsHiZ` and the precomputed
//   speaker pairings are not ported (A-ORG-17).
import { loadStatus } from '@shared/origin/status';

const SINGLE_AMP_PRICE_TOLERANCE = 200;

export interface TransformerTap {
  wattage: number;
  voltage: string;
}

export interface AmplifierData {
  id: string;
  name: string;
  lowZChannels: number;
  hiZChannels: number;
  dante: boolean;
  danteBaseModel: string | null;
  price: number | null;
  formFactor: string | null;
  series: string;
  manufacturer: string;
  totalSystemPower: number;
  powerPerChannel: { '70V': number; '100V': number; '8ohm': number; '4ohm': number; '2ohm': number };
  btlPower: { '4ohm': number; '8ohm': number; '70V': number; '100V': number };
  hasBtl: boolean;
  btlPairsAvailable: number;
  minImpedancePerChannel: number;
}

export interface SpeakerData {
  id: string;
  name: string;
  category: string;
  powerWatts: number | null;
  frequencyResponse: string | null;
  hasLowZ: boolean;
  hasHiZ: boolean;
  hiZTaps: TransformerTap[];
  isSubwoofer: boolean;
  impedanceOhms: number | null;
  manufacturer: string;
  series: string;
  speakerType: string | null;
  sensitivity: string | null;
}

export interface Catalog {
  /** Ordered by model, as the original read them (`orderBy(amplifierSpecsTable.model)`). */
  amps: AmplifierData[];
  speakers: Map<string, SpeakerData>;
}

/** Amplifier row as stored (shared/schema/origin.ts), the fields the engine reads. */
export interface AmplifierRow {
  id: number;
  model: string;
  manufacturer: string;
  series: string;
  formFactor: string | null;
  lowZChannels: number;
  hiZChannels: number;
  dante: boolean;
  price: number | null;
  danteBaseModel: string | null;
  wattsPerChannel2Ohm: number | null;
  wattsPerChannel4Ohm: number | null;
  wattsPerChannel8Ohm: number | null;
  wattsPerChannelHiZ: number | null;
  btlWatts4Ohm: number | null;
  btlWatts8Ohm: number | null;
  btlWattsHiZ70V: number | null;
  btlWattsHiZ100V: number | null;
  totalSystemPower: number | null;
}

export interface SpeakerRow {
  id: number;
  name: string;
  category: string;
  series: string;
  manufacturer: string;
  powerWatts: number | null;
  frequencyResponse: string | null;
  hasLowZ: boolean;
  hasHiZ: boolean;
  hiZTaps: TransformerTap[] | null;
  isSubwoofer: boolean;
  impedanceOhms: number | null;
  speakerType: string | null;
  sensitivity: string | null;
}

// ---- amplifiers.ts ---------------------------------------------------------------------------

export function getImpedanceRatingUsed(loadImpedance: number): string {
  if (loadImpedance >= 8) return '8ohm';
  if (loadImpedance >= 2) return '4ohm';
  return 'rejected';
}

export function getAmpWattsForImpedance(amp: AmplifierData, loadImpedance: number): number {
  const rating = getImpedanceRatingUsed(loadImpedance);
  if (rating === 'rejected') return 0;
  return amp.powerPerChannel[rating as keyof typeof amp.powerPerChannel];
}

export function getAmpWattsHiZ(amp: AmplifierData): number {
  if (amp.powerPerChannel['70V'] > 0) return amp.powerPerChannel['70V'];
  return amp.btlPower['70V'] || 0;
}

export function getBtlWattsForImpedance(amp: AmplifierData, loadImpedance: number): number {
  if (!amp.hasBtl) return 0;
  if (loadImpedance >= 8) return amp.btlPower['8ohm'];
  if (loadImpedance >= 4) return amp.btlPower['4ohm'];
  return 0;
}

export type ImpedanceStability = 'valid' | 'warning' | 'rejected';

export function checkImpedanceStability(amp: AmplifierData, loadImpedance: number): ImpedanceStability {
  if (loadImpedance >= amp.minImpedancePerChannel) return 'valid';
  if (loadImpedance >= amp.minImpedancePerChannel * 0.75) return 'warning';
  return 'rejected';
}

export function isAmpStableAtImpedance(amp: AmplifierData, loadImpedance: number): boolean {
  return checkImpedanceStability(amp, loadImpedance) !== 'rejected';
}

export function toAmplifierData(spec: AmplifierRow): AmplifierData {
  const w2 = spec.wattsPerChannel2Ohm || 0;
  const w4 = spec.wattsPerChannel4Ohm || 0;
  const w8 = spec.wattsPerChannel8Ohm || 0;
  const wHiZ = spec.wattsPerChannelHiZ || 0;

  const btl4 = spec.btlWatts4Ohm || 0;
  const btl8 = spec.btlWatts8Ohm || 0;
  const btlHiZ70V = spec.btlWattsHiZ70V || 0;
  const btlHiZ100V = spec.btlWattsHiZ100V || 0;
  const hasBtl = btl4 > 0 || btl8 > 0;
  const btlPairsAvailable = hasBtl ? Math.floor(spec.lowZChannels / 2) : 0;

  let minImpedance = 8;
  if (w2 > 0) minImpedance = 2;
  else if (w4 > 0) minImpedance = 4;

  return {
    id: String(spec.id),
    name: spec.model,
    lowZChannels: spec.lowZChannels,
    hiZChannels: spec.hiZChannels,
    dante: spec.dante,
    danteBaseModel: spec.danteBaseModel || null,
    price: spec.price || null,
    formFactor: spec.formFactor,
    series: spec.series,
    manufacturer: spec.manufacturer,
    totalSystemPower: spec.totalSystemPower || 0,
    powerPerChannel: { '70V': wHiZ, '100V': wHiZ, '8ohm': w8, '4ohm': w4, '2ohm': w2 },
    btlPower: { '4ohm': btl4, '8ohm': btl8, '70V': btlHiZ70V, '100V': btlHiZ100V },
    hasBtl,
    btlPairsAvailable,
    minImpedancePerChannel: minImpedance,
  };
}

export function toSpeakerData(spec: SpeakerRow): SpeakerData {
  return {
    id: String(spec.id),
    name: spec.name,
    category: spec.series || spec.category || '',
    powerWatts: spec.powerWatts,
    frequencyResponse: spec.frequencyResponse,
    hasLowZ: spec.hasLowZ,
    hasHiZ: spec.hasHiZ,
    hiZTaps: spec.hiZTaps || [],
    isSubwoofer: spec.isSubwoofer,
    impedanceOhms: spec.impedanceOhms,
    manufacturer: spec.manufacturer,
    series: spec.series,
    speakerType: spec.speakerType,
    sensitivity: spec.sensitivity,
  };
}

// ---- calculator.ts ---------------------------------------------------------------------------

export interface ProjectGroup {
  speakerId: string;
  quantity: number;
  impedanceMode: 'lowZ' | 'hiZ';
  tapWattage: number | null;
  loZWattage?: number | null;
  longWireRun?: boolean;
}

export interface ProjectZone {
  name: string;
  speakerGroups: ProjectGroup[];
}

export type RackStatus = 'optimal' | 'safe' | 'aboveTarget' | 'high' | 'risk' | 'oversized' | 'error';

export interface ChannelAssignment {
  channelNumber: number;
  zoneName: string;
  speakerName: string;
  speakerCount: number;
  impedanceMode: 'lowZ' | 'hiZ';
  btlMode: boolean;
  channelLoadWatts: number;
  ampChannelWatts: number;
  utilizationPercent: number;
  speakerImpedanceOhms: number;
  loadImpedanceOhms: number | null;
}

/** Internal: an assignment remembers which demand (zone index : group index) it serves (A-ORG-10). */
interface KeyedAssignment extends ChannelAssignment {
  demandKey: string;
  zoneKey: number;
}

export interface CalculationBreakdown {
  systemType: string;
  zones: string[];
  speakerSummary: { name: string; qty: number; mode: string; loadPerCh: number }[];
  ampCapacity: { mode: string; wattsPerCh: number }[];
  totalChannelsUsed: number;
  totalChannelsAvailable: number;
}

export interface RackAmplifier {
  amplifierName: string;
  amplifierDante: boolean;
  quantity: number;
  totalChannels: number;
  channelAssignments: ChannelAssignment[];
  powerUtilizationPercent: number;
  status: RackStatus;
  calculationBreakdown: CalculationBreakdown;
  totalCost: number | null;
  danteWarning: string | null;
  danteVariant?: { name: string; price: number | null } | null;
  danteAlternative?: { replacements: { name: string; quantity: number; price: number | null }[]; totalCost: number } | null;
  optimalAlternative?: { name: string; price: number | null; utilization: number; channelWatts: number[] } | null;
}

export interface ZoneSpeakerResult {
  speakerName: string;
  quantity: number;
  impedanceMode: string;
  assignedAmplifier: string;
  status: RackStatus;
}

export interface ZoneResult {
  zoneName: string;
  speakerGroups: ZoneSpeakerResult[];
  status: 'optimal' | 'warning' | 'error';
}

export interface ProjectResult {
  amplifierRack: RackAmplifier[];
  totalAmplifiers: number;
  totalCost: number | null;
  requireDante: boolean;
  zoneDetails: ZoneResult[];
}

export function calcParallelImpedance(speakerImpedance: number, speakerCount: number): number {
  if (speakerCount <= 0) return speakerImpedance;
  if (speakerCount === 1) return speakerImpedance;
  return speakerImpedance / speakerCount;
}

export function lowZSpeakersPerChannel(impedanceOhms: number, longWireRun = false): number {
  const minZ = longWireRun ? 8 : 4;
  const maxSpc = Math.floor(impedanceOhms / minZ);
  return Math.max(1, Math.min(maxSpc, 8));
}

interface ChannelDemand {
  /** zone index : group index (A-ORG-10) */
  key: string;
  zoneKey: number;
  zoneName: string;
  speakerName: string;
  speakerId: string;
  impedanceMode: 'lowZ' | 'hiZ';

  speakersPerChannel: number;
  totalSpeakers: number;
  channelsNeeded: number;

  channelLoadWatts: number;
  requiredWattsPerChannel: number;

  speakerRmsWatts: number;
  speakerImpedance: number;
  effectiveTapWattage: number | null;
  loadImpedancePerChannel: number | null;

  useBtl: boolean;

  failed: boolean;
  failureReason: string | null;
}

export type DemandInput = Pick<ChannelDemand,
  'impedanceMode' | 'channelsNeeded' | 'requiredWattsPerChannel' | 'channelLoadWatts' | 'loadImpedancePerChannel'>;

/** Single-demand amp choice (ORG-021..024). Exported for tests. */
export function selectCostOptimalAmp(
  allAmps: AmplifierData[],
  demand: DemandInput,
  requireDante: boolean,
  optimizeFor: 'price' | 'consolidation' = 'price',
): {
  selected: AmplifierData | null;
  candidates: string[];
  rejected: { amp: string; reason: string }[];
  danteWarning: string | null;
  useBtl: boolean;
} {
  const candidates: string[] = [];
  const rejected: { amp: string; reason: string }[] = [];
  const viable: { amp: AmplifierData; wpc: number; ch: number; unitsNeeded: number; totalCost: number | null; util: number; btl: boolean }[] = [];

  const filteredAmps = requireDante ? allAmps.filter((a) => a.dante) : allAmps.filter((a) => !a.dante);

  for (const amp of filteredAmps) {
    const ch = amp.lowZChannels;
    if (ch <= 0) { rejected.push({ amp: amp.name, reason: 'no channels' }); continue; }

    if (demand.impedanceMode === 'hiZ') {
      if (ch < 2) { rejected.push({ amp: amp.name, reason: 'needs at least 2 channels for Hi-Z bridged output' }); continue; }
      const wpc = getAmpWattsHiZ(amp);

      if (wpc <= 0) { rejected.push({ amp: amp.name, reason: 'no 70V power rating' }); continue; }
      if (wpc < demand.requiredWattsPerChannel) {
        rejected.push({ amp: amp.name, reason: `${wpc}W/ch < ${Math.round(demand.requiredWattsPerChannel)}W required` });
        continue;
      }

      const hiZOutputsPerAmp = Math.floor(ch / 2);
      const hiZOutputsNeeded = Math.ceil(demand.channelsNeeded / 2);
      const unitsNeeded = Math.ceil(hiZOutputsNeeded / hiZOutputsPerAmp);
      const util = demand.channelLoadWatts / wpc * 100;
      const totalCost = amp.price ? amp.price * unitsNeeded : null;
      candidates.push(`${amp.name}: ${wpc}W/ch × ${ch}ch (bridged 70V) × ${unitsNeeded} = $${totalCost ?? '?'}`);
      viable.push({ amp, wpc, ch, unitsNeeded, totalCost, util, btl: false });
    } else {
      const loadZ = demand.loadImpedancePerChannel!;
      const stability = checkImpedanceStability(amp, loadZ);
      const wpc = getAmpWattsForImpedance(amp, loadZ);

      let normalViable = false;
      if (stability !== 'rejected' && wpc > 0 && wpc >= demand.requiredWattsPerChannel) {
        normalViable = true;
        const unitsNeeded = Math.ceil(demand.channelsNeeded / ch);
        const util = demand.channelLoadWatts / wpc * 100;
        const totalCost = amp.price ? amp.price * unitsNeeded : null;
        candidates.push(`${amp.name}: ${wpc}W/ch × ${ch}ch × ${unitsNeeded} = $${totalCost ?? '?'}`);
        viable.push({ amp, wpc, ch, unitsNeeded, totalCost, util, btl: false });
      }

      if (amp.hasBtl && ch >= 2) {
        const btlWpc = getBtlWattsForImpedance(amp, loadZ);
        if (btlWpc > 0 && btlWpc >= demand.requiredWattsPerChannel) {
          const btlPairsPerAmp = Math.floor(ch / 2);
          const btlOutputsNeeded = Math.ceil(demand.channelsNeeded / 2);
          const unitsNeeded = Math.ceil(btlOutputsNeeded / btlPairsPerAmp);
          const util = demand.channelLoadWatts / btlWpc * 100;
          const totalCost = amp.price ? amp.price * unitsNeeded : null;
          candidates.push(`${amp.name} (BTL): ${btlWpc}W/pair × ${btlPairsPerAmp} pairs × ${unitsNeeded} = $${totalCost ?? '?'}`);
          viable.push({ amp, wpc: btlWpc, ch, unitsNeeded, totalCost, util, btl: true });
        }
      }

      if (!normalViable && !viable.some((v) => v.amp.name === amp.name)) {
        if (stability === 'rejected') {
          rejected.push({ amp: amp.name, reason: `not stable at ${loadZ}Ω (min ${amp.minImpedancePerChannel}Ω)` });
        } else if (wpc <= 0) {
          rejected.push({ amp: amp.name, reason: `no power rating at ${loadZ}Ω` });
        } else {
          rejected.push({ amp: amp.name, reason: `${wpc}W/ch @ ${getImpedanceRatingUsed(loadZ)} < ${Math.round(demand.requiredWattsPerChannel)}W required` });
        }
      }
    }
  }

  if (viable.length === 0) {
    let danteWarning: string | null = null;
    if (requireDante) {
      const nonDanteViable = allAmps.filter((a) => !a.dante).some((a) => {
        if (demand.impedanceMode === 'hiZ') {
          return a.hiZChannels > 0 && getAmpWattsHiZ(a) >= demand.requiredWattsPerChannel;
        } else {
          const loadZ = demand.loadImpedancePerChannel!;
          if (a.lowZChannels > 0 && isAmpStableAtImpedance(a, loadZ) && getAmpWattsForImpedance(a, loadZ) >= demand.requiredWattsPerChannel) return true;
          if (a.hasBtl && getBtlWattsForImpedance(a, loadZ) >= demand.requiredWattsPerChannel) return true;
          return false;
        }
      });
      if (nonDanteViable) {
        danteWarning = 'A suitable amplifier exists but is not available in a Dante variant';
      }
    }
    return { selected: null, candidates, rejected, danteWarning, useBtl: false };
  }

  let best: (typeof viable)[0];

  const MAX_UTIL = 85;

  if (optimizeFor === 'consolidation') {
    viable.sort((a, b) => {
      if (a.util > MAX_UTIL && b.util <= MAX_UTIL) return 1;
      if (b.util > MAX_UTIL && a.util <= MAX_UTIL) return -1;
      if (a.btl !== b.btl) return a.btl ? 1 : -1;
      if (a.unitsNeeded !== b.unitsNeeded) return a.unitsNeeded - b.unitsNeeded;
      if (a.ch !== b.ch) return b.ch - a.ch;
      if (a.totalCost != null && b.totalCost != null && a.totalCost !== b.totalCost) return a.totalCost - b.totalCost;
      return a.wpc - b.wpc;
    });
    best = viable[0]!;
  } else {
    viable.sort((a, b) => {
      if (a.util > MAX_UTIL && b.util <= MAX_UTIL) return 1;
      if (b.util > MAX_UTIL && a.util <= MAX_UTIL) return -1;
      if (a.btl !== b.btl) return a.btl ? 1 : -1;
      if (a.totalCost != null && b.totalCost != null && a.totalCost !== b.totalCost) return a.totalCost - b.totalCost;
      if (a.unitsNeeded !== b.unitsNeeded) return a.unitsNeeded - b.unitsNeeded;
      return a.wpc - b.wpc;
    });
    best = viable[0]!;
  }

  const selected = best.amp;
  const modeLabel = optimizeFor === 'consolidation' ? 'fewer amps' : 'lower cost';

  for (const v of viable) {
    if (v.amp.name !== selected.name || v.btl !== best.btl) {
      const costStr = v.totalCost != null ? ` ($${v.totalCost})` : '';
      const btlLabel = v.btl ? ' (BTL)' : '';
      rejected.push({ amp: `${v.amp.name}${btlLabel}`, reason: `${selected.name}${best.btl ? ' (BTL)' : ''} offers ${modeLabel}${costStr}` });
    }
  }

  let danteWarning: string | null = null;
  if (requireDante && selected && !selected.dante) {
    danteWarning = `${selected.name} is not available in a Dante variant`;
  }

  return { selected, candidates, rejected, danteWarning, useBtl: best.btl };
}

function computeChannelDistribution(
  allAmps: AmplifierData[],
  speaker: SpeakerData,
  group: { quantity: number; impedanceMode: 'lowZ' | 'hiZ'; tapWattage: number | null; loZWattage?: number | null; longWireRun?: boolean },
): { speakersPerChannel: number; channelsNeeded: number; channelLoadWatts: number; requiredWpc: number; loadImpedance: number | null; effectiveTap: number | null; useBtl: boolean } {
  const speakerWatts = (group.impedanceMode === 'lowZ' && group.loZWattage && group.loZWattage > 0)
    ? group.loZWattage
    : (speaker.powerWatts || 60);
  const speakerImpedance = speaker.impedanceOhms || 8;

  if (group.impedanceMode === 'hiZ') {
    const effectiveTap = group.tapWattage || 25;

    const maxChannelCapacity = Math.max(...allAmps.map((a) => getAmpWattsHiZ(a)).filter((w) => w > 0), 0);
    const maxSpkPerChannel = maxChannelCapacity > 0 ? Math.floor(maxChannelCapacity / effectiveTap) : 1;
    const spkPerChannel = Math.max(1, Math.min(maxSpkPerChannel, group.quantity));

    let bestSpc = 1;
    let bestCost = Infinity;
    for (let spc = 1; spc <= spkPerChannel; spc++) {
      const loadPerCh = spc * effectiveTap;
      const hiZOutputs = Math.ceil(group.quantity / spc);

      const viableAmps = allAmps.filter((a) => {
        const wpc = getAmpWattsHiZ(a);
        return a.lowZChannels >= 2 && wpc >= loadPerCh && (loadPerCh / wpc * 100) <= 85;
      });
      if (viableAmps.length === 0) continue;

      let cheapest = Infinity;
      for (const a of viableAmps) {
        const hiZOutputsPerAmp = Math.floor(a.lowZChannels / 2);
        const unitsNeeded = Math.ceil(hiZOutputs / hiZOutputsPerAmp);
        const cost = (a.price ?? Infinity) * unitsNeeded;
        if (cost < cheapest) cheapest = cost;
      }

      if (cheapest <= bestCost) {
        bestSpc = spc;
        bestCost = cheapest;
      }
    }

    const hiZOutputs = Math.ceil(group.quantity / bestSpc);
    const physicalChNeeded = hiZOutputs * 2;

    return {
      speakersPerChannel: bestSpc,
      channelsNeeded: physicalChNeeded,
      channelLoadWatts: bestSpc * effectiveTap,
      requiredWpc: bestSpc * effectiveTap,
      loadImpedance: null,
      effectiveTap,
      useBtl: false,
    };
  } else {
    if (group.quantity <= 0) {
      return { speakersPerChannel: 1, channelsNeeded: 0, channelLoadWatts: 0, requiredWpc: 0, loadImpedance: speakerImpedance, effectiveTap: null, useBtl: false };
    }

    const maxSpc = lowZSpeakersPerChannel(speakerImpedance, !!group.longWireRun);

    let bestSpc = 1;
    let normalFound = false;
    let bestCost: number | null = null;

    for (let spc = 1; spc <= Math.min(maxSpc, group.quantity); spc++) {
      const loadZ = calcParallelImpedance(speakerImpedance, spc);
      const channelLoad = spc * speakerWatts;
      const chNeeded = Math.ceil(group.quantity / spc);

      const viableAmps = allAmps.filter((a) => {
        if (a.lowZChannels <= 0) return false;
        if (!isAmpStableAtImpedance(a, loadZ)) return false;
        const wpc = getAmpWattsForImpedance(a, loadZ);
        return wpc >= channelLoad && (channelLoad / wpc * 100) <= 85;
      });

      if (viableAmps.length === 0) continue;

      normalFound = true;
      let cheapestForSpc: number | null = null;
      for (const a of viableAmps) {
        const unitsNeeded = Math.ceil(chNeeded / a.lowZChannels);
        const cost = a.price ? a.price * unitsNeeded : null;
        if (cost != null && (cheapestForSpc == null || cost < cheapestForSpc)) {
          cheapestForSpc = cost;
        }
      }

      if (bestCost == null || (cheapestForSpc != null && cheapestForSpc <= bestCost)) {
        bestSpc = spc;
        bestCost = cheapestForSpc;
      }
    }

    if (!normalFound) {
      const loadZ = calcParallelImpedance(speakerImpedance, 1);
      const channelLoad = speakerWatts;
      const btlViable = allAmps.some((a) => a.hasBtl && getBtlWattsForImpedance(a, loadZ) >= channelLoad);
      if (btlViable) {
        return {
          speakersPerChannel: 1,
          channelsNeeded: group.quantity * 2,
          channelLoadWatts: speakerWatts,
          requiredWpc: speakerWatts,
          loadImpedance: loadZ,
          effectiveTap: null,
          useBtl: true,
        };
      }
    }

    const loadZ = calcParallelImpedance(speakerImpedance, bestSpc);
    return {
      speakersPerChannel: bestSpc,
      channelsNeeded: Math.ceil(group.quantity / bestSpc),
      channelLoadWatts: bestSpc * speakerWatts,
      requiredWpc: bestSpc * speakerWatts,
      loadImpedance: loadZ,
      effectiveTap: null,
      useBtl: false,
    };
  }
}

/** The original looked speakers up with `parseInt(id)` (ORG-003: unknown ids are skipped). */
export function lookupSpeaker(catalog: Catalog, id: unknown): SpeakerData | undefined {
  const numId = parseInt(String(id));
  if (isNaN(numId)) return undefined;
  return catalog.speakers.get(String(numId));
}

/** ORG-033: in price mode with 2+ zones both strategies run and the cheaper total wins (price on ties). */
export function calculateProject(
  catalog: Catalog,
  zones: ProjectZone[],
  requireDante = false,
  optimizeFor: 'price' | 'consolidation' = 'price',
): ProjectResult {
  if (optimizeFor === 'price' && zones.length > 1) {
    const priceResult = calculateProjectInternal(catalog, zones, requireDante, 'price');
    const consolResult = calculateProjectInternal(catalog, zones, requireDante, 'consolidation');
    const priceCost = priceResult.totalCost ?? Infinity;
    const consolCost = consolResult.totalCost ?? Infinity;
    return consolCost < priceCost ? consolResult : priceResult;
  }
  return calculateProjectInternal(catalog, zones, requireDante, optimizeFor);
}

function calculateProjectInternal(
  catalog: Catalog,
  zones: ProjectZone[],
  requireDante: boolean,
  optimizeFor: 'price' | 'consolidation',
): ProjectResult {
  const allAmps = catalog.amps;
  const filteredAmpsForDist = requireDante ? allAmps.filter((a) => a.dante) : allAmps.filter((a) => !a.dante);
  const demands: ChannelDemand[] = [];

  zones.forEach((zone, zoneIndex) => {
    zone.speakerGroups.forEach((group, groupIndex) => {
      const speaker = lookupSpeaker(catalog, group.speakerId);
      if (!speaker) return;

      const effectiveLoZWatts = (group.impedanceMode === 'lowZ' && group.loZWattage && group.loZWattage > 0)
        ? group.loZWattage
        : (speaker.powerWatts || 60);
      const speakerWatts = group.impedanceMode === 'lowZ' ? effectiveLoZWatts : (speaker.powerWatts || 60);
      const speakerImpedance = speaker.impedanceOhms || 8;

      // A-ORG-09: the original skipped only Lo-Z groups here; a Hi-Z group of 0 bought an empty amp.
      if (group.quantity <= 0) return;

      const dist = computeChannelDistribution(filteredAmpsForDist, speaker, group);

      demands.push({
        key: `${zoneIndex}:${groupIndex}`,
        zoneKey: zoneIndex,
        zoneName: zone.name,
        speakerName: speaker.name,
        speakerId: group.speakerId,
        impedanceMode: group.impedanceMode,

        speakersPerChannel: dist.speakersPerChannel,
        totalSpeakers: group.quantity,
        channelsNeeded: dist.channelsNeeded,

        channelLoadWatts: dist.channelLoadWatts,
        requiredWattsPerChannel: dist.requiredWpc,

        speakerRmsWatts: speakerWatts,
        speakerImpedance,
        effectiveTapWattage: dist.effectiveTap,
        loadImpedancePerChannel: dist.loadImpedance,

        useBtl: dist.useBtl,

        failed: false,
        failureReason: null,
      });
    });
  });

  interface PhysicalAmp {
    amp: AmplifierData;
    usedChannels: number;
    totalChannels: number;
    assignments: KeyedAssignment[];
    danteWarning: string | null;
  }

  const usedAmps: PhysicalAmp[] = [];
  const demandAmpNames = new Map<ChannelDemand, string>();

  function createNewAmpUnit(selected: AmplifierData, danteWarning: string | null): PhysicalAmp {
    const ampUnit: PhysicalAmp = {
      amp: selected,
      usedChannels: 0,
      totalChannels: selected.lowZChannels,
      assignments: [],
      danteWarning,
    };
    usedAmps.push(ampUnit);
    return ampUnit;
  }

  function getUsedChannelSet(ampUnit: PhysicalAmp): Set<number> {
    const used = new Set<number>();
    for (const a of ampUnit.assignments) {
      const isBr = a.impedanceMode === 'hiZ' || a.btlMode;
      used.add(a.channelNumber);
      if (isBr) used.add(a.channelNumber + 1);
    }
    return used;
  }

  function findNextChannel(ampUnit: PhysicalAmp, bridged: boolean): number | null {
    const used = getUsedChannelSet(ampUnit);
    const totalCh = ampUnit.totalChannels;

    if (bridged) {
      for (let ch = 1; ch <= totalCh - 1; ch += 2) {
        if (!used.has(ch) && !used.has(ch + 1)) return ch;
      }
      return null;
    } else {
      for (let ch = 1; ch <= totalCh; ch++) {
        if (!used.has(ch)) {
          const pairStart = ch % 2 === 1 ? ch : ch - 1;
          const pairHasBridged = ampUnit.assignments.some((a) =>
            (a.impedanceMode === 'hiZ' || a.btlMode) && a.channelNumber === pairStart,
          );
          if (pairHasBridged) continue;
          return ch;
        }
      }
      return null;
    }
  }

  function assignOutputsToAmp(ampUnit: PhysicalAmp, demand: ChannelDemand, outputStart: number, outputEnd: number, totalOutputs: number, wpc: number) {
    const isBridged = demand.impedanceMode === 'hiZ' || demand.useBtl;
    const chPerOutput = isBridged ? 2 : 1;
    for (let i = outputStart; i < outputEnd; i++) {
      const isLastOutput = (i + 1) === totalOutputs;
      const remainingSpeakers = demand.totalSpeakers - i * demand.speakersPerChannel;
      const spkThisOutput = isLastOutput ? remainingSpeakers : demand.speakersPerChannel;

      let channelLoad: number;
      if (demand.impedanceMode === 'hiZ') {
        channelLoad = spkThisOutput * (demand.effectiveTapWattage || 25);
      } else {
        channelLoad = spkThisOutput * demand.speakerRmsWatts;
      }

      const utilPercent = wpc > 0 ? Math.round((channelLoad / wpc) * 1000) / 10 : 0;
      const startCh = findNextChannel(ampUnit, isBridged);
      if (startCh === null) break;

      const loadImpedance = demand.impedanceMode === 'lowZ' && demand.loadImpedancePerChannel != null
        ? (spkThisOutput !== demand.speakersPerChannel
          ? calcParallelImpedance(demand.speakerImpedance, spkThisOutput)
          : demand.loadImpedancePerChannel)
        : null;

      ampUnit.assignments.push({
        channelNumber: startCh,
        zoneName: demand.zoneName,
        speakerName: demand.speakerName,
        speakerCount: spkThisOutput,
        impedanceMode: demand.impedanceMode,
        btlMode: demand.useBtl,
        channelLoadWatts: channelLoad,
        ampChannelWatts: wpc,
        utilizationPercent: utilPercent,
        speakerImpedanceOhms: demand.speakerImpedance,
        loadImpedanceOhms: loadImpedance,
        demandKey: demand.key,
        zoneKey: demand.zoneKey,
      });
      ampUnit.usedChannels += chPerOutput;
    }
  }

  function canAmpServeDemand(amp: AmplifierData, demand: ChannelDemand): boolean {
    if (demand.impedanceMode === 'hiZ') {
      const wpc = getAmpWattsHiZ(amp);
      if (wpc < demand.requiredWattsPerChannel) return false;
      if (demand.channelLoadWatts / wpc * 100 > 85) return false;
    } else if (demand.useBtl) {
      if (!amp.hasBtl) return false;
      const loadZ = demand.loadImpedancePerChannel!;
      const btlWpc = getBtlWattsForImpedance(amp, loadZ);
      if (btlWpc < demand.requiredWattsPerChannel) return false;
      if (demand.channelLoadWatts / btlWpc * 100 > 85) return false;
    } else {
      const loadZ = demand.loadImpedancePerChannel!;
      if (!isAmpStableAtImpedance(amp, loadZ)) return false;
      const wpc = getAmpWattsForImpedance(amp, loadZ);
      if (wpc < demand.requiredWattsPerChannel) return false;
      if (demand.channelLoadWatts / wpc * 100 > 85) return false;
    }
    return true;
  }

  interface ChosenMode {
    useBtl: boolean;
    channelsNeeded: number;
    channelLoadWatts: number;
    speakersPerChannel: number;
    loadImpedancePerChannel: number | null;
    requiredWattsPerChannel: number;
  }

  function tryFitAmpMixed(amp: AmplifierData, zoneDemands: ChannelDemand[]): {
    modes: Map<ChannelDemand, ChosenMode>;
    totalChannels: number;
    btlPairs: number;
  } | null {
    const modes = new Map<ChannelDemand, ChosenMode>();
    let totalChannels = 0;
    let btlPairs = 0;

    for (const d of zoneDemands) {
      if (d.impedanceMode === 'hiZ') {
        if (!canAmpServeDemand(amp, d)) return null;
        modes.set(d, {
          useBtl: false,
          channelsNeeded: d.channelsNeeded,
          channelLoadWatts: d.channelLoadWatts,
          speakersPerChannel: d.speakersPerChannel,
          loadImpedancePerChannel: d.loadImpedancePerChannel,
          requiredWattsPerChannel: d.requiredWattsPerChannel,
        });
        totalChannels += d.channelsNeeded;
        btlPairs += Math.ceil(d.channelsNeeded / 2);
        continue;
      }

      if (d.useBtl) {
        if (!canAmpServeDemand(amp, d)) return null;
        modes.set(d, {
          useBtl: true,
          channelsNeeded: d.channelsNeeded,
          channelLoadWatts: d.channelLoadWatts,
          speakersPerChannel: d.speakersPerChannel,
          loadImpedancePerChannel: d.loadImpedancePerChannel,
          requiredWattsPerChannel: d.requiredWattsPerChannel,
        });
        totalChannels += d.channelsNeeded;
        btlPairs += d.channelsNeeded / 2;
        continue;
      }

      const loadZ = d.loadImpedancePerChannel!;
      let chosen: ChosenMode | null = null;

      if (isAmpStableAtImpedance(amp, loadZ)) {
        const wpc = getAmpWattsForImpedance(amp, loadZ);
        if (wpc >= d.requiredWattsPerChannel && wpc > 0 && (d.channelLoadWatts / wpc * 100) <= 85) {
          chosen = {
            useBtl: false,
            channelsNeeded: d.channelsNeeded,
            channelLoadWatts: d.channelLoadWatts,
            speakersPerChannel: d.speakersPerChannel,
            loadImpedancePerChannel: loadZ,
            requiredWattsPerChannel: d.requiredWattsPerChannel,
          };
        }
      }

      if (!chosen && amp.hasBtl && amp.lowZChannels >= 2) {
        const btlLoadZ = d.speakerImpedance;
        const btlWpc = getBtlWattsForImpedance(amp, btlLoadZ);
        if (btlWpc > 0 && btlWpc >= d.speakerRmsWatts && (d.speakerRmsWatts / btlWpc * 100) <= 85) {
          const ch = d.totalSpeakers * 2;
          chosen = {
            useBtl: true,
            channelsNeeded: ch,
            channelLoadWatts: d.speakerRmsWatts,
            speakersPerChannel: 1,
            loadImpedancePerChannel: btlLoadZ,
            requiredWattsPerChannel: d.speakerRmsWatts,
          };
        }
      }

      if (!chosen) return null;
      modes.set(d, chosen);
      totalChannels += chosen.channelsNeeded;
      if (chosen.useBtl) btlPairs += chosen.channelsNeeded / 2;
    }

    if (totalChannels > amp.lowZChannels) return null;
    if (btlPairs > Math.floor(amp.lowZChannels / 2)) return null;
    return { modes, totalChannels, btlPairs };
  }

  function applyChosenModes(modeMap: Map<ChannelDemand, ChosenMode>): void {
    for (const [d, m] of modeMap.entries()) {
      d.useBtl = m.useBtl;
      d.channelsNeeded = m.channelsNeeded;
      d.channelLoadWatts = m.channelLoadWatts;
      d.speakersPerChannel = m.speakersPerChannel;
      d.loadImpedancePerChannel = m.loadImpedancePerChannel;
      d.requiredWattsPerChannel = m.requiredWattsPerChannel;
    }
  }

  function selectAmpForZone(
    zoneDemands: ChannelDemand[],
    mode: 'price' | 'consolidation',
  ): { selected: AmplifierData | null; modeMap: Map<ChannelDemand, ChosenMode> | null; danteWarning: string | null } {
    const viable: { amp: AmplifierData; totalCost: number | null; ch: number; modeMap: Map<ChannelDemand, ChosenMode>; usedCh: number }[] = [];

    const filteredAmps = requireDante ? allAmps.filter((a) => a.dante) : allAmps.filter((a) => !a.dante);

    for (const amp of filteredAmps) {
      const fit = tryFitAmpMixed(amp, zoneDemands);
      if (!fit) continue;
      const totalCost = amp.price ?? null;
      viable.push({ amp, totalCost, ch: amp.lowZChannels, modeMap: fit.modes, usedCh: fit.totalChannels });
    }

    if (viable.length === 0) {
      let danteWarning: string | null = null;
      if (requireDante) {
        const nonDanteViable = allAmps.filter((a) => !a.dante).some((a) => tryFitAmpMixed(a, zoneDemands) !== null);
        if (nonDanteViable) {
          danteWarning = 'A suitable amplifier exists but is not available in a Dante variant';
        }
      }
      return { selected: null, modeMap: null, danteWarning };
    }

    if (mode === 'consolidation') {
      viable.sort((a, b) => {
        const chDiff = b.ch - a.ch;
        if (chDiff !== 0) return chDiff;
        return (a.totalCost ?? Infinity) - (b.totalCost ?? Infinity);
      });
    } else {
      viable.sort((a, b) => {
        const costDiff = (a.totalCost ?? Infinity) - (b.totalCost ?? Infinity);
        if (costDiff !== 0) return costDiff;
        return a.ch - b.ch;
      });
    }

    return { selected: viable[0]!.amp, modeMap: viable[0]!.modeMap, danteWarning: null };
  }

  // A-ORG-10: zones are grouped by their position, not their name.
  const zoneMap = new Map<number, ChannelDemand[]>();
  for (const d of demands) {
    if (!zoneMap.has(d.zoneKey)) zoneMap.set(d.zoneKey, []);
    zoneMap.get(d.zoneKey)!.push(d);
  }

  interface ZoneGroup {
    demands: ChannelDemand[];
    totalChannels: number;
    maxPower: number;
  }

  const zoneGroups: ZoneGroup[] = [...zoneMap.values()].map((zoneDemands) => ({
    demands: zoneDemands,
    totalChannels: zoneDemands.reduce((sum, d) => sum + d.channelsNeeded, 0),
    maxPower: Math.max(...zoneDemands.map((d) => d.requiredWattsPerChannel)),
  }));

  zoneGroups.sort((a, b) => b.maxPower - a.maxPower || b.totalChannels - a.totalChannels);

  function getWpcForDemand(amp: AmplifierData, demand: ChannelDemand): number {
    if (demand.useBtl) return getBtlWattsForImpedance(amp, demand.loadImpedancePerChannel!);
    if (demand.impedanceMode === 'lowZ') return getAmpWattsForImpedance(amp, demand.loadImpedancePerChannel!);
    return getAmpWattsHiZ(amp);
  }

  function getChPerOutput(demand: ChannelDemand): number {
    return (demand.impedanceMode === 'hiZ' || demand.useBtl) ? 2 : 1;
  }

  function assignDemandToAmpUnit(ampUnit: PhysicalAmp, demand: ChannelDemand, amp: AmplifierData) {
    const wpc = getWpcForDemand(amp, demand);
    demandAmpNames.set(demand, amp.name + (demand.useBtl ? ' (BTL)' : ''));
    const chPer = getChPerOutput(demand);
    const totalOutputs = Math.ceil(demand.channelsNeeded / chPer);
    assignOutputsToAmp(ampUnit, demand, 0, totalOutputs, totalOutputs, wpc);
  }

  function canFitDemandsOnAmp(pa: PhysicalAmp, demandsToFit: ChannelDemand[]): boolean {
    if (!demandsToFit.every((d) => canAmpServeDemand(pa.amp, d))) return false;
    const simUsed = getUsedChannelSet(pa);
    for (const d of demandsToFit) {
      const br = d.impedanceMode === 'hiZ' || d.useBtl;
      const chPer = br ? 2 : 1;
      const outputs = Math.ceil(d.channelsNeeded / chPer);
      for (let o = 0; o < outputs; o++) {
        let placed = false;
        if (br) {
          for (let ch = 1; ch <= pa.totalChannels - 1; ch += 2) {
            if (!simUsed.has(ch) && !simUsed.has(ch + 1)) {
              simUsed.add(ch);
              simUsed.add(ch + 1);
              placed = true;
              break;
            }
          }
        } else {
          for (let ch = 1; ch <= pa.totalChannels; ch++) {
            if (!simUsed.has(ch)) {
              const ps = ch % 2 === 1 ? ch : ch - 1;
              const pairBridged = pa.assignments.some((a) =>
                (a.impedanceMode === 'hiZ' || a.btlMode) && a.channelNumber === ps,
              );
              if (pairBridged) continue;
              simUsed.add(ch);
              placed = true;
              break;
            }
          }
        }
        if (!placed) return false;
      }
    }
    return true;
  }

  function findFittingExistingAmp(demandsToFit: ChannelDemand[], preferMostUtilized: boolean): PhysicalAmp | undefined {
    const candidates = usedAmps.filter((pa) => canFitDemandsOnAmp(pa, demandsToFit));
    if (candidates.length === 0) return undefined;
    if (preferMostUtilized) {
      candidates.sort((a, b) => {
        const aSpare = a.totalChannels - a.usedChannels;
        const bSpare = b.totalChannels - b.usedChannels;
        return aSpare - bSpare;
      });
    }
    return candidates[0];
  }

  for (const zg of zoneGroups) {
    const preferMostUtilized = optimizeFor === 'price';
    const fittingExisting = findFittingExistingAmp(zg.demands, preferMostUtilized);

    if (fittingExisting) {
      for (const demand of zg.demands) {
        assignDemandToAmpUnit(fittingExisting, demand, fittingExisting.amp);
      }
    } else {
      const { selected, modeMap, danteWarning } = selectAmpForZone(zg.demands, optimizeFor);
      if (selected) {
        if (modeMap) applyChosenModes(modeMap);
        const ampUnit = createNewAmpUnit(selected, danteWarning);
        for (const demand of zg.demands) {
          assignDemandToAmpUnit(ampUnit, demand, selected);
        }
      } else {
        for (const demand of zg.demands) {
          const sel = selectCostOptimalAmp(allAmps, demand, requireDante, optimizeFor);
          if (!sel.selected) {
            demand.failed = true;
            demand.failureReason = sel.danteWarning || 'No amplifier can meet the power/impedance requirements';
            demandAmpNames.set(demand, 'No viable amplifier');
            continue;
          }

          if (sel.useBtl) {
            demand.useBtl = true;
            demand.channelsNeeded = demand.totalSpeakers * 2;
            demand.speakersPerChannel = 1;
            demand.channelLoadWatts = demand.speakerRmsWatts;
            demand.requiredWattsPerChannel = demand.speakerRmsWatts;
            demand.loadImpedancePerChannel = demand.speakerImpedance;
          }
        }

        const zoneValid = zg.demands.filter((d) => !d.failed);

        if (zoneValid.length > 0) {
          const zoneAmpSel = selectAmpForZone(zoneValid, optimizeFor);
          if (zoneAmpSel.selected) {
            if (zoneAmpSel.modeMap) applyChosenModes(zoneAmpSel.modeMap);
            const ampUnit = createNewAmpUnit(zoneAmpSel.selected, zoneAmpSel.danteWarning);
            for (const demand of zoneValid) {
              assignDemandToAmpUnit(ampUnit, demand, zoneAmpSel.selected);
            }
          } else {
            const loZDemands = zoneValid.filter((d) => d.impedanceMode === 'lowZ' && !d.useBtl);
            const hiZDemands = zoneValid.filter((d) => d.impedanceMode === 'hiZ' || d.useBtl);

            const subGroups: ChannelDemand[][] = [];
            if (loZDemands.length > 0) subGroups.push(loZDemands);
            if (hiZDemands.length > 0) subGroups.push(hiZDemands);

            for (const subGroup of subGroups) {
              const subSel = selectAmpForZone(subGroup, optimizeFor);

              if (subSel.selected) {
                if (subSel.modeMap) applyChosenModes(subSel.modeMap);
                const ampUnit = createNewAmpUnit(subSel.selected, subSel.danteWarning);
                for (const demand of subGroup) {
                  assignDemandToAmpUnit(ampUnit, demand, subSel.selected);
                }
              } else {
                for (const demand of subGroup) {
                  const ampSel = selectCostOptimalAmp(allAmps, demand, requireDante, optimizeFor);
                  if (ampSel.selected) {
                    const isBridged = demand.impedanceMode === 'hiZ' || demand.useBtl;
                    const chPerOutput = isBridged ? 2 : 1;
                    const totalOutputs = Math.ceil(demand.channelsNeeded / chPerOutput);
                    const outputsPerAmp = Math.floor(ampSel.selected.lowZChannels / chPerOutput);
                    let wpc: number;
                    if (demand.useBtl) {
                      wpc = getBtlWattsForImpedance(ampSel.selected, demand.loadImpedancePerChannel!);
                    } else if (demand.impedanceMode === 'lowZ') {
                      wpc = getAmpWattsForImpedance(ampSel.selected, demand.loadImpedancePerChannel!);
                    } else {
                      wpc = getAmpWattsHiZ(ampSel.selected);
                    }
                    demandAmpNames.set(demand, ampSel.selected.name + (demand.useBtl ? ' (BTL)' : ''));

                    let outputsPlaced = 0;
                    while (outputsPlaced < totalOutputs) {
                      const outputsThisAmp = Math.min(outputsPerAmp, totalOutputs - outputsPlaced);
                      const ampUnit = createNewAmpUnit(ampSel.selected, ampSel.danteWarning);
                      assignOutputsToAmp(ampUnit, demand, outputsPlaced, outputsPlaced + outputsThisAmp, totalOutputs, wpc);
                      outputsPlaced += outputsThisAmp;
                    }
                  } else {
                    demand.failed = true;
                    demand.failureReason = 'No amplifier can meet the power/impedance requirements';
                    demandAmpNames.set(demand, 'No viable amplifier');
                  }
                }
              }
            }
          }
        }
      }
    }
  }

  function getDemandsForAmp(pa: PhysicalAmp): ChannelDemand[] {
    const ampDemands = demands.filter((d) => pa.assignments.some((a) => a.demandKey === d.key));
    return [...new Map(ampDemands.map((d) => [d.key, d])).values()];
  }

  /** The part of a demand that sits on one amp (channels and speakers there). */
  function partialDemands(pa: PhysicalAmp): ChannelDemand[] {
    return getDemandsForAmp(pa).map((d) => {
      const onAmp = pa.assignments.filter((a) => a.demandKey === d.key);
      const isBr = d.impedanceMode === 'hiZ' || d.useBtl;
      const chUsed = onAmp.reduce((sum) => sum + (isBr ? 2 : 1), 0);
      const spkOnAmp = onAmp.reduce((sum, a) => sum + a.speakerCount, 0);
      return { ...d, channelsNeeded: chUsed, totalSpeakers: spkOnAmp };
    });
  }

  let consolidated = true;
  while (consolidated) {
    consolidated = false;
    usedAmps.sort((a, b) => {
      const aSpk = a.assignments.reduce((s, x) => s + x.speakerCount, 0);
      const bSpk = b.assignments.reduce((s, x) => s + x.speakerCount, 0);
      return bSpk - aSpk;
    });
    for (let i = 0; i < usedAmps.length; i++) {
      const source = usedAmps[i]!;
      if (source.assignments.length === 0) continue;

      const uniqueSourceDemands = getDemandsForAmp(source);
      if (uniqueSourceDemands.length === 0) continue;

      for (let j = 0; j < usedAmps.length; j++) {
        if (j === i) continue;
        const target = usedAmps[j]!;

        const sourceZones = [...new Set(source.assignments.map((a) => a.zoneKey))];
        const targetZones = [...new Set(target.assignments.map((a) => a.zoneKey))];
        const allZoneKeys = [...new Set([...sourceZones, ...targetZones])];

        let wouldIncreaseZoneSplit = false;
        for (const z of allZoneKeys) {
          const currentAmpCount = usedAmps.filter((pa) => pa.assignments.some((a) => a.zoneKey === z)).length;
          const onSource = source.assignments.some((a) => a.zoneKey === z);
          const onTarget = target.assignments.some((a) => a.zoneKey === z);
          let afterCount = currentAmpCount;
          if (onSource) afterCount--;
          if (!onTarget && (onSource || sourceZones.includes(z))) afterCount++;
          if (afterCount > currentAmpCount) {
            wouldIncreaseZoneSplit = true;
            break;
          }
        }
        if (wouldIncreaseZoneSplit) continue;

        const partialSourceDemands = partialDemands(source);

        if (canFitDemandsOnAmp(target, partialSourceDemands)) {
          for (const pd of partialSourceDemands) {
            assignDemandToAmpUnit(target, pd, target.amp);
          }
          usedAmps.splice(i, 1);
          consolidated = true;
          break;
        }

        const partialTargetDemands = partialDemands(target);
        const combinedDemands = [...partialSourceDemands, ...partialTargetDemands];
        const upgradeSel = selectAmpForZone(combinedDemands, optimizeFor);

        if (upgradeSel.selected) {
          const combinedCost = (source.amp.price ?? 0) + (target.amp.price ?? 0);
          const upgradeCost = upgradeSel.selected.price ?? Infinity;
          if (upgradeCost - combinedCost < SINGLE_AMP_PRICE_TOLERANCE) {
            if (upgradeSel.modeMap) {
              applyChosenModes(upgradeSel.modeMap);
              for (const [clone, mode] of upgradeSel.modeMap) {
                const canonical = demands.find((d) => d.key === clone.key);
                if (canonical) {
                  canonical.useBtl = mode.useBtl;
                  canonical.channelLoadWatts = mode.channelLoadWatts;
                  canonical.speakersPerChannel = mode.speakersPerChannel;
                  canonical.loadImpedancePerChannel = mode.loadImpedancePerChannel;
                  canonical.requiredWattsPerChannel = mode.requiredWattsPerChannel;
                }
              }
            }
            target.amp = upgradeSel.selected;
            target.totalChannels = upgradeSel.selected.lowZChannels;
            target.assignments = [];
            target.usedChannels = 0;
            for (const demand of combinedDemands) {
              assignDemandToAmpUnit(target, demand, upgradeSel.selected);
            }
            usedAmps.splice(i, 1);
            consolidated = true;
            break;
          }
        }
      }
      if (consolidated) break;
    }
  }

  const filteredAmpsForDownsize = requireDante ? allAmps.filter((a) => a.dante) : allAmps.filter((a) => !a.dante);
  for (const pa of usedAmps) {
    const usedCh = getUsedChannelSet(pa).size;
    if (usedCh >= pa.totalChannels) continue;

    const uniqueDemands = getDemandsForAmp(pa);

    let bestDownsize: AmplifierData | null = null;
    for (const candidate of filteredAmpsForDownsize) {
      if (candidate.lowZChannels >= pa.totalChannels) continue;
      if (candidate.lowZChannels < usedCh) continue;
      if (!uniqueDemands.every((d) => canAmpServeDemand(candidate, d))) continue;

      if (!bestDownsize || candidate.lowZChannels < bestDownsize.lowZChannels ||
          (candidate.lowZChannels === bestDownsize.lowZChannels && (candidate.price ?? Infinity) < (bestDownsize.price ?? Infinity))) {
        bestDownsize = candidate;
      }
    }

    if (bestDownsize) {
      pa.amp = bestDownsize;
      pa.totalChannels = bestDownsize.lowZChannels;
      for (const a of pa.assignments) {
        const matchingDemand = uniqueDemands.find((d) => d.key === a.demandKey);
        if (matchingDemand) {
          a.ampChannelWatts = getWpcForDemand(bestDownsize, matchingDemand);
          a.utilizationPercent = a.ampChannelWatts > 0 ? Math.round((a.channelLoadWatts / a.ampChannelWatts) * 1000) / 10 : 0;
        }
      }
    }
  }

  function computeDanteAlternative(
    pa: PhysicalAmp,
    amps: AmplifierData[],
  ): { replacements: { name: string; quantity: number; price: number | null }[]; totalCost: number } | null {
    const danteAmps = amps.filter((a) => a.dante && a.price != null);
    if (danteAmps.length === 0) return null;

    interface OutputInfo { loadWatts: number; impedanceMode: 'hiZ' | 'lowZ'; btlMode: boolean; loadImpedance: number | null }
    const outputMap = new Map<number, ChannelAssignment>();
    for (const a of pa.assignments) {
      const outputKey = a.btlMode || a.impedanceMode === 'hiZ'
        ? Math.floor((a.channelNumber - 1) / 2)
        : a.channelNumber;
      const existing = outputMap.get(outputKey);
      if (!existing || a.channelLoadWatts > existing.channelLoadWatts) {
        outputMap.set(outputKey, a);
      }
    }

    const outputs: OutputInfo[] = [];
    for (const [, a] of outputMap) {
      outputs.push({
        loadWatts: a.channelLoadWatts,
        impedanceMode: a.impedanceMode,
        btlMode: a.btlMode,
        loadImpedance: a.loadImpedanceOhms,
      });
    }

    if (outputs.length === 0) return null;

    function canDanteAmpServeOutput(da: AmplifierData, out: OutputInfo): boolean {
      let wpc: number;
      if (out.impedanceMode === 'hiZ') {
        wpc = getAmpWattsHiZ(da);
      } else if (out.btlMode) {
        if (!da.hasBtl) return false;
        wpc = getBtlWattsForImpedance(da, out.loadImpedance || 8);
      } else {
        wpc = getAmpWattsForImpedance(da, out.loadImpedance || 8);
      }
      if (wpc <= 0) return false;
      return (out.loadWatts / wpc) <= 0.85;
    }

    const viableDanteAmps = danteAmps.filter((da) => outputs.every((out) => canDanteAmpServeOutput(da, out)));

    if (viableDanteAmps.length === 0) return null;

    const totalChannelsNeeded = outputs.reduce(
      (s, o) => s + ((o.impedanceMode === 'hiZ' || o.btlMode) ? 2 : 1),
      0,
    );

    let bestCost = Infinity;
    let bestPlan: { name: string; quantity: number; price: number | null }[] = [];

    const ampModels = viableDanteAmps.map((da) => ({
      amp: da,
      channelsAvailable: da.lowZChannels,
      price: da.price!,
    })).filter((m) => m.channelsAvailable > 0);

    for (let i = 0; i < ampModels.length; i++) {
      const a = ampModels[i]!;
      const qtyA = Math.ceil(totalChannelsNeeded / a.channelsAvailable);
      const costA = qtyA * a.price;
      if (costA < bestCost) {
        bestCost = costA;
        bestPlan = [{ name: a.amp.name, quantity: qtyA, price: a.price }];
      }

      for (let j = i; j < ampModels.length; j++) {
        const b = ampModels[j]!;
        if (i === j) continue;
        for (let qA = 0; qA <= Math.ceil(totalChannelsNeeded / a.channelsAvailable); qA++) {
          const coveredChByA = qA * a.channelsAvailable;
          const remainCh = totalChannelsNeeded - coveredChByA;
          if (remainCh <= 0) break;
          const qB = Math.ceil(remainCh / b.channelsAvailable);
          const cost = qA * a.price + qB * b.price;
          if (cost < bestCost) {
            bestCost = cost;
            bestPlan = [];
            if (qA > 0) bestPlan.push({ name: a.amp.name, quantity: qA, price: a.price });
            if (qB > 0) bestPlan.push({ name: b.amp.name, quantity: qB, price: b.price });
          }
        }
      }
    }

    if (bestPlan.length === 0) return null;

    return { replacements: bestPlan, totalCost: bestCost };
  }

  const amplifierRack: RackAmplifier[] = [];
  let totalAmplifiers = 0;

  for (const pa of usedAmps) {
    const { amp } = pa;

    const totalLoadWatts = pa.assignments.reduce((sum, a) => sum + a.channelLoadWatts, 0);
    const totalCapacityWatts = pa.assignments.reduce((sum, a) => sum + a.ampChannelWatts, 0);
    const overallUtil = totalCapacityWatts > 0
      ? Math.round((totalLoadWatts / totalCapacityWatts) * 1000) / 10
      : 0;

    const rackStatus: RackStatus = loadStatus(overallUtil);

    const hasHiZ = pa.assignments.some((a) => a.impedanceMode === 'hiZ');
    const hasLoZ = pa.assignments.some((a) => a.impedanceMode === 'lowZ' && !a.btlMode);
    const hasBtl = pa.assignments.some((a) => a.btlMode);
    const modes: string[] = [];
    if (hasHiZ) modes.push('70V');
    if (hasLoZ) modes.push('Low-Z');
    if (hasBtl) modes.push('BTL');
    const systemType = modes.length > 1 ? `Mixed (${modes.join(' + ')})` : modes[0] || 'Low Impedance';
    const zonesServed = [...new Set(pa.assignments.map((a) => a.zoneName))];

    const speakerMap = new Map<string, { name: string; qty: number; mode: string; loadPerCh: number }>();
    for (const a of pa.assignments) {
      const modeLabel = a.btlMode ? 'BTL' : a.impedanceMode === 'hiZ' ? 'Hi-Z' : 'Lo-Z';
      const key = `${a.speakerName}|${modeLabel}`;
      if (!speakerMap.has(key)) {
        speakerMap.set(key, {
          name: a.speakerName,
          qty: a.speakerCount,
          mode: modeLabel,
          loadPerCh: a.channelLoadWatts,
        });
      } else {
        const existing = speakerMap.get(key)!;
        existing.qty += a.speakerCount;
      }
    }

    const ampCapacity: { mode: string; wattsPerCh: number }[] = [];
    if (hasHiZ) {
      ampCapacity.push({ mode: 'Hi-Z (Bridged)', wattsPerCh: getAmpWattsHiZ(amp) });
    }
    if (hasBtl) {
      const btlAssignments = pa.assignments.filter((a) => a.btlMode);
      const btlWpc = btlAssignments.length > 0 ? btlAssignments[0]!.ampChannelWatts : 0;
      ampCapacity.push({ mode: 'BTL (Bridged Lo-Z)', wattsPerCh: btlWpc });
    }
    if (hasLoZ) {
      const loZAssignments = pa.assignments.filter((a) => a.impedanceMode === 'lowZ' && !a.btlMode);
      const loZWpc = loZAssignments.length > 0 ? loZAssignments[0]!.ampChannelWatts : 0;
      ampCapacity.push({ mode: 'Lo-Z', wattsPerCh: loZWpc });
    }

    const breakdown: CalculationBreakdown = {
      systemType,
      zones: zonesServed,
      speakerSummary: [...speakerMap.values()],
      ampCapacity,
      totalChannelsUsed: pa.usedChannels,
      totalChannelsAvailable: pa.totalChannels,
    };

    let danteVariant: { name: string; price: number | null } | null = null;
    let danteAlternative: { replacements: { name: string; quantity: number; price: number | null }[]; totalCost: number } | null = null;
    if (!amp.dante) {
      const dModel = allAmps.find((a) => a.danteBaseModel === amp.name && a.dante);
      if (dModel) {
        danteVariant = { name: dModel.name, price: dModel.price };
      } else {
        danteAlternative = computeDanteAlternative(pa, allAmps);
      }
    } else {
      const baseModel = allAmps.find((a) => a.name === amp.danteBaseModel && !a.dante);
      if (baseModel) danteVariant = { name: baseModel.name, price: baseModel.price };
    }

    let optimalAlternative: { name: string; price: number | null; utilization: number; channelWatts: number[] } | null = null;
    if (rackStatus === 'aboveTarget') {
      const isDante = !!amp.dante;
      const candidateAmps = allAmps
        .filter((a) => a.dante === isDante && a.name !== amp.name && a.lowZChannels >= pa.usedChannels)
        .filter((a) => a.price != null);

      let bestAlt: { name: string; price: number | null; utilization: number; channelWatts: number[] } | null = null;

      for (const candidate of candidateAmps) {
        let allFit = true;
        let totalLoad = 0;
        let totalCap = 0;
        const chWatts: number[] = [];

        for (const assignment of pa.assignments) {
          const loadW = assignment.channelLoadWatts;
          const loadZ = assignment.loadImpedanceOhms;
          let capW: number;

          if (assignment.btlMode) {
            capW = loadZ != null ? getBtlWattsForImpedance(candidate, loadZ) : 0;
          } else if (assignment.impedanceMode === 'hiZ') {
            capW = getAmpWattsHiZ(candidate);
          } else {
            capW = loadZ != null ? getAmpWattsForImpedance(candidate, loadZ) : 0;
          }

          if (capW <= 0 || loadW > capW) { allFit = false; break; }
          const chUtil = (loadW / capW) * 100;
          if (chUtil >= 80) { allFit = false; break; }
          totalLoad += loadW;
          totalCap += capW;
          chWatts.push(capW);
        }

        if (!allFit) continue;

        const util = totalCap > 0 ? Math.round((totalLoad / totalCap) * 1000) / 10 : 0;

        if (!bestAlt || (candidate.price != null && (bestAlt.price == null || candidate.price < bestAlt.price))) {
          bestAlt = { name: candidate.name, price: candidate.price, utilization: util, channelWatts: chWatts };
        }
      }

      optimalAlternative = bestAlt;
    }

    amplifierRack.push({
      amplifierName: amp.name,
      amplifierDante: !!amp.dante,
      quantity: 1,
      totalChannels: pa.totalChannels,
      channelAssignments: pa.assignments.map(({ demandKey: _k, zoneKey: _z, ...a }) => a),
      powerUtilizationPercent: overallUtil,
      status: rackStatus,
      calculationBreakdown: breakdown,
      totalCost: amp.price,
      danteWarning: pa.danteWarning,
      danteVariant,
      danteAlternative,
      optimalAlternative,
    });

    totalAmplifiers += 1;
  }

  const zoneResults: ZoneResult[] = [];

  zones.forEach((zone, zoneIndex) => {
    const speakerResults: ZoneSpeakerResult[] = [];

    zone.speakerGroups.forEach((_group, groupIndex) => {
      const demand = demands.find((d) => d.key === `${zoneIndex}:${groupIndex}`);

      if (!demand) return;

      if (demand.failed) {
        speakerResults.push({
          speakerName: demand.speakerName,
          quantity: demand.totalSpeakers,
          impedanceMode: demand.impedanceMode,
          assignedAmplifier: 'No viable amplifier',
          status: 'error',
        });
        return;
      }

      const assignedAmpName = demandAmpNames.get(demand) || 'Unknown';
      const assignedPhysAmp = usedAmps.find((pa) => pa.assignments.some((a) => a.demandKey === demand.key));

      let utilPercent = 0;
      if (assignedPhysAmp) {
        const relevantAssignments = assignedPhysAmp.assignments.filter((a) => a.demandKey === demand.key);
        if (relevantAssignments.length > 0) {
          utilPercent = relevantAssignments.reduce((sum, a) => sum + a.utilizationPercent, 0) / relevantAssignments.length;
        }
      }

      speakerResults.push({
        speakerName: demand.speakerName,
        quantity: demand.totalSpeakers,
        impedanceMode: demand.impedanceMode,
        assignedAmplifier: assignedAmpName,
        status: loadStatus(utilPercent),
      });
    });

    let zoneStatus: 'optimal' | 'warning' | 'error' = 'optimal';
    if (speakerResults.some((s) => s.status === 'error' || s.status === 'risk')) zoneStatus = 'error';
    else if (speakerResults.some((s) => s.status === 'oversized')) zoneStatus = 'warning';

    zoneResults.push({
      zoneName: zone.name,
      speakerGroups: speakerResults,
      status: zoneStatus,
    });
  });

  const totalCost = amplifierRack.every((r) => r.totalCost != null)
    ? amplifierRack.reduce((sum, r) => sum + (r.totalCost || 0), 0)
    : null;

  return { amplifierRack, totalAmplifiers, totalCost, requireDante, zoneDetails: zoneResults };
}

/** ORG-042: one speaker group as a one-zone price project. */
export function findAmplifier(
  catalog: Catalog,
  speakerId: string,
  quantity: number,
  impedanceMode: 'lowZ' | 'hiZ',
  tapWattage: number | null,
): RackAmplifier[] {
  return calculateProject(catalog, [{
    name: 'Single Zone',
    speakerGroups: [{ speakerId, quantity, impedanceMode, tapWattage }],
  }]).amplifierRack;
}

export interface MatchingResult {
  compatible: boolean;
  maxSpeakersPerChannel: number;
  channelLoadWatts: number;
  ampChannelWatts: number;
  utilizationPercent: number;
  status: RackStatus | 'incompatible';
  notes: string;
}

/** ORG-043: how many of one speaker fit one amplifier. */
export function checkMatching(
  speaker: SpeakerData,
  amplifier: AmplifierData,
  impedanceMode: 'lowZ' | 'hiZ',
  tapWattage: number | null,
): MatchingResult {
  const speakerImpedance = speaker.impedanceOhms || 8;
  const speakerWatts = speaker.powerWatts || 60;

  if (impedanceMode === 'hiZ') {
    const wpc = getAmpWattsHiZ(amplifier);
    const ch = amplifier.hiZChannels;

    if (ch <= 0 || wpc <= 0) {
      return {
        compatible: false, maxSpeakersPerChannel: 0, channelLoadWatts: 0, ampChannelWatts: 0, utilizationPercent: 0, status: 'incompatible',
        notes: `${amplifier.name} has no 70V/100V mode`,
      };
    }

    const effectiveTap = tapWattage || 25;
    const maxSpk = Math.floor(wpc / effectiveTap);
    const channelLoad = maxSpk * effectiveTap;
    const util = wpc > 0 ? (channelLoad / wpc) * 100 : 0;

    return {
      compatible: true,
      maxSpeakersPerChannel: maxSpk,
      channelLoadWatts: channelLoad,
      ampChannelWatts: wpc,
      utilizationPercent: Math.round(util * 10) / 10,
      status: loadStatus(util),
      notes: `${amplifier.name}: ${wpc}W/ch (70V), max ${maxSpk} speakers @ ${effectiveTap}W tap, load: ${channelLoad}W (${Math.round(util)}%)`,
    };
  } else {
    const spc = lowZSpeakersPerChannel(speakerImpedance);
    const loadZ = calcParallelImpedance(speakerImpedance, spc);
    const ch = amplifier.lowZChannels;

    if (ch <= 0) {
      return {
        compatible: false, maxSpeakersPerChannel: 0, channelLoadWatts: 0, ampChannelWatts: 0, utilizationPercent: 0, status: 'incompatible',
        notes: `${amplifier.name} has no Lo-Z channels`,
      };
    }

    const stability = checkImpedanceStability(amplifier, loadZ);
    if (stability === 'rejected') {
      return {
        compatible: false, maxSpeakersPerChannel: 0, channelLoadWatts: 0, ampChannelWatts: 0, utilizationPercent: 0, status: 'incompatible',
        notes: `${amplifier.name} not stable at ${loadZ}Ω (min ${amplifier.minImpedancePerChannel}Ω)`,
      };
    }

    const wpc = getAmpWattsForImpedance(amplifier, loadZ);
    const channelLoad = spc * speakerWatts;
    const util = wpc > 0 ? (channelLoad / wpc) * 100 : 0;
    const cautionNote = stability === 'warning' ? ' — below rated impedance (design caution)' : '';

    return {
      compatible: true,
      maxSpeakersPerChannel: spc,
      channelLoadWatts: channelLoad,
      ampChannelWatts: wpc,
      utilizationPercent: Math.round(util * 10) / 10,
      status: loadStatus(util),
      notes: `${amplifier.name}: ${wpc}W/ch @ ${loadZ}Ω, ${spc} spk/ch, RMS load: ${channelLoad}W (${Math.round(util)}%)${cautionNote}`,
    };
  }
}
