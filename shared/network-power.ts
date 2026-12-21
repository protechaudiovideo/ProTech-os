import { z } from 'zod';
import { calculateNetwork, hardwareFor } from './network-planner';
import type { NetworkPlan, NetworkResult } from './network-types';

export const POWER_VERSION = '2026.12.21.1';

// US variants only. Runtime points are decimal minutes on a fresh, fully charged battery.
// Never infer a runtime from VA, battery Ah or another revision of the same UPS.
export const UPS_PROFILES = {
  'UPS-Tower-US': {
    name: 'UniFi UPS Tower · US',
    watts: 600,
    va: 1000,
    halfMinutes: 7,
    fullMinutes: 2,
    source: 'https://techspecs.ui.com/unifi/integrations/ups-tower-us?s=us',
  },
  'UPS-2U-US': {
    name: 'UniFi UPS 2U · US',
    watts: 1000,
    va: 1440,
    halfMinutes: 8,
    fullMinutes: 2.3,
    source: 'https://techspecs.ui.com/unifi/integrations/ups-2u-us?s=us',
  },
} as const;

// Exact model datasheets are linked by hardwareFor(). Device load excludes
// delivered PoE. The UNVR values are whole-recorder maxima, including storage.
const chassis: Record<string, number> = {
  'AN-220-RT': 10.82,
  'AN-620-SW-R-8-POE': 42.1,
  'AN-620-SW-R-24-POE': 88.47,
  'USW-16-POE': 18,
  'USW-24': 25,
  'USW-48-POE': 45,
  'USW-Pro-24-PoE': 50,
  'USW-Pro-48-PoE': 60,
  'USW-Pro-Max-24-PoE': 50,
  'USW-Pro-Max-48-PoE': 100,
  'USW-Pro-XG-24': 150,
  'USW-Pro-XG-48-PoE': 200,
  'UDM-Pro': 33,
  'UDM-Pro-Max': 60,
  'UDM-SE': 50,
  'UDM-Beast': 100,
  UNVR: 100,
  'UNVR-Pro': 160,
};
for (const face of ['F', 'R']) {
  chassis['AN-220-SW-' + face + '-8-POE'] = 11.2;
  chassis['AN-220-SW-' + face + '-16-POE'] = 18.12;
  chassis['AN-220-SW-' + face + '-24-POE'] = 27.13;
}

const positive = z.number().min(0.01).max(1e6);
export const powerSchema = z
  .strictObject({
    ups: z.enum(['UPS-Tower-US', 'UPS-2U-US', 'custom']),
    custom: z.strictObject({ watts: positive, va: positive, halfMinutes: positive, fullMinutes: positive }).optional(),
    measuredWatts: positive.optional().describe('Total AC load at UPS output. Replaces all planned loads.'),
    otherWatts: z
      .number()
      .min(0)
      .max(1e6)
      .optional()
      .describe(
        'Combined watts of all unlisted AC loads, external supplies and manual equipment. Confirm zero explicitly.',
      ),
    poeEfficiency: z
      .number()
      .min(1)
      .max(100)
      .optional()
      .describe('Estimated percent delivered from AC to PoE endpoints including losses.'),
    powerFactor: z
      .number()
      .min(0.01)
      .max(1)
      .optional()
      .describe('Aggregate true power factor of the connected equipment.'),
    volts: z.number().min(1).max(600).default(120),
    targetMinutes: positive.optional(),
  })
  .refine((p) => (p.ups === 'custom') === !!p.custom, 'Supply custom ratings only for a custom UPS.')
  .refine(
    (p) => !p.custom || (p.custom.va >= p.custom.watts && p.custom.halfMinutes >= p.custom.fullMinutes),
    'Check UPS ratings and runtime points.',
  )
  .refine(
    (p) => p.measuredWatts == null || (p.otherWatts == null && p.poeEfficiency == null),
    'Choose measured AC load or planned loads.',
  )
  .refine((p) => p.ups === 'custom' || p.volts === 120, 'The US presets require nominal 120 V output.');
export type PowerInput = z.input<typeof powerSchema>;

const round = (n: number) => Number(n.toFixed(2));
/** Single UPS scenario. Include all mapped AC sources and only their first tier of delivered load.
 * Flex overhead and children are already rolled up by calculateNetwork. External injectors and
 * adapters are outside the source budget, so their entire AC draw belongs in otherWatts. */
export function calculatePower(plan: NetworkPlan, input: PowerInput, result: NetworkResult = calculateNetwork(plan)) {
  const p = powerSchema.parse(input);
  const profile = p.ups === 'custom' ? p.custom! : UPS_PROFILES[p.ups];
  const mapped = new Map(result.switches.map((sw) => [sw.id, sw]));
  const sources: {
    id: string;
    sku: string;
    name: string;
    chassisWatts: number | null;
    poeWatts: number | null;
    source: string;
  }[] = [];
  const manual: string[] = [];
  let unverified = false;
  for (const n of plan.nodes) {
    if (n.dark) continue;
    const hw = hardwareFor(n.sku);
    const label = n.label || n.sku;
    if (!hw) {
      unverified = true;
      continue;
    }
    if (Object.hasOwn(UPS_PROFILES, hw.sku)) continue; // UPS management ports do not load their own output.
    if (n.injector || hw.kind === 'adapter' || hw.kind === 'injector') {
      if (n.injector) manual.push(n.injector + ' → ' + label);
      continue;
    }
    if (hw.feed === 'none') {
      manual.push(label);
      continue;
    }
    if (hw.feed !== 'AC') continue;
    const base = chassis[hw.sku] ?? null;
    if (base == null) manual.push(label);
    const output = hw.ports ? (mapped.get(n.id)?.watts ?? null) : 0;
    if (output == null) unverified = true;
    sources.push({ id: n.id, sku: hw.sku, name: label, chassisWatts: base, poeWatts: output, source: hw.source });
  }
  const reasons: string[] = [];
  const measured = p.measuredWatts != null;
  const invalidNetwork = unverified || result.status !== 'pass';
  const chassisWatts = round(sources.reduce((w, s) => w + (s.chassisWatts ?? 0), 0));
  const poeWatts = invalidNetwork ? null : round(sources.reduce((w, s) => w + (s.poeWatts ?? 0), 0));
  const poeAcWatts =
    poeWatts === 0 ? 0 : poeWatts == null || !p.poeEfficiency ? null : (poeWatts * 100) / p.poeEfficiency;
  if (!measured) {
    if (invalidNetwork) reasons.push('Resolve network checks first, or use a measured UPS output load.');
    if (p.otherWatts === 0 && sources.some((s) => s.chassisWatts == null))
      reasons.push('Add the missing AC chassis draw or use a measured load.');
    if (p.otherWatts == null)
      reasons.push('Enter all additional AC watts. Enter 0 only if no other loads are connected.');
    if (poeWatts && !p.poeEfficiency) reasons.push('Enter estimated PoE delivery efficiency.');
  }
  const raw =
    p.measuredWatts ??
    (reasons.length || poeAcWatts == null || p.otherWatts == null ? null : chassisWatts + poeAcWatts + p.otherWatts);
  if (raw === 0) reasons.push('Enter a positive rack load.');
  const watts = raw && raw > 0 ? raw : null;
  const va = watts && p.powerFactor ? watts / p.powerFactor : null;
  if (!p.powerFactor) reasons.push('Enter the combined load power factor to check VA and runtime.');
  const overload = (watts != null && watts > profile.watts) || (va != null && va > profile.va);
  if (watts != null && watts > profile.watts) reasons.push('Load exceeds UPS watt capacity.');
  if (va != null && va > profile.va) reasons.push('Load exceeds UPS VA capacity.');
  let runtimeMinutes: number | null = null;
  if (!overload && watts && va) {
    const ratio = watts / profile.watts;
    if (ratio < 0.5)
      reasons.push(
        'Below the published range. The half-load reference is ' +
          profile.halfMinutes +
          ' min. Verify this load with a battery test.',
      );
    else {
      // Linear interpolation strictly inside published limits. Never extrapolate.
      runtimeMinutes = profile.fullMinutes + (profile.halfMinutes - profile.fullMinutes) * 2 * (1 - ratio);
      if (p.targetMinutes && runtimeMinutes < p.targetMinutes)
        reasons.push('Estimated runtime falls short of the requested duration.');
    }
  }
  return {
    version: POWER_VERSION,
    basis: measured ? 'measured' : 'planned',
    ups: p.ups,
    profile,
    status: overload ? 'overload' : reasons.length ? 'review' : 'estimate',
    reasons,
    sources: measured ? [] : sources,
    manual: measured ? [] : manual,
    chassisWatts: measured ? null : chassisWatts,
    poeWatts: measured ? null : poeWatts,
    poeAcWatts: measured || poeAcWatts == null ? null : round(poeAcWatts),
    watts: watts == null ? null : round(watts),
    va: va == null ? null : round(va),
    amps: va == null ? null : round(va / p.volts),
    wattsRemaining: watts == null ? null : round(profile.watts - watts),
    vaRemaining: va == null ? null : round(profile.va - va),
    runtimeMinutes: runtimeMinutes == null ? null : round(runtimeMinutes),
    note: 'At UPS output. Allow for startup loads, battery age and changing demand. Test before relying on backup time.',
  };
}
