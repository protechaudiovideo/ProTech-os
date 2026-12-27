export type HubItem = {
  id: string;
  name: string;
  manufacturer: string;
  model: string;
  sku: string;
  category: string;
  system: string;
  quantity: number;
  kind: string;
  optional: boolean;
  selected: boolean;
  clientSupplied?: boolean;
  laborHours?: number;
  description?: string;
  deviceLabor?: { catalogVersion?: number; fixed?: boolean; installMinutes: number; programmingMinutes: number };
};

// A site shares one Araknis Wi-Fi configuration. All other new items have
// their full programming on the device. Never count them toward a legacy hub.
export function hubProgramming<T extends HubItem>(
  lines: readonly T[],
  automatic: (line: T) => boolean = () => true,
): Map<string, number> {
  const legacy = lines.filter(l => l.deviceLabor?.catalogVersion !== 2);
  const result = legacy.some(automatic) ? legacyHubProgramming(legacy, automatic) : new Map<string, number>();
  for (const line of lines) {
    const split = line.deviceLabor;
    if (split?.catalogVersion !== 2 || split.fixed || split.programmingMinutes || !split.installMinutes ||
        line.kind !== 'equipment' || (line.optional && !line.selected) || line.quantity < 1 ||
        !Number.isSafeInteger(line.quantity) || !automatic(line)) continue;
    if (!/^araknis(?: networks)?$/i.test(line.manufacturer.trim()) ||
        !/^an-\d+-ap-[io]$/i.test((line.sku || line.model).trim()) ||
        [line.name, line.system, line.description ?? ''].some(value => excluded.test(value))) continue;
    result.set(line.id, 15);
    break;
  }
  return result;
}

// Compatibility only. Do not reprice previously saved or signed quotes.
type Family = 'unifi' | 'control4' | 'lutron' | 'caseta';
const allowances = {
  unifi:    { included: 3,  minutes: 10, cap: 360 },
  control4: { included: 2,  minutes: 30, cap: 480 },
  lutron:   { included: 24, minutes: 5,  cap: 120 },
  caseta:   { included: 6,  minutes: 5,  cap: 120 },
} as const;

const excluded = /\b(?:spares?|back[- ]?up stock|delivery[- ]only|supply[- ]only|equipment[- ]only|drop[- ]?off only|(?:install(?:ation)?|programming|setup) by others|no (?:install(?:ation)?|programming)(?: required)?(?=$|[.,;])|uninstalled|unopened|sealed stock)\b/i;
const accessory = /\b(?:uacc|rmk|adapter|bracket|power supply|patch|cable|wire|mount(?:ing)?|junction box|rack kit|rackmount kit|card|keystone|plate|injector|enclosure|hard drive|enhancer|shield|wedge|utility|trim|faceplate|connector|charger|driver|license|cover|case|sleeve|holder|companion|accessory|stand|replacement part)s?\b/i;
const control = /\b(?:control[- ]?4|c4)\b/i;
const network = /\b(?:ubiquiti|uni[- ]?fi)\b/i;
const lighting = /\b(?:lutron|radio[- ]?ra|homeworks|cas[eé]ta|sunnata|rrst|rrd|dvrf|rr-proc3|hqp[67]|l-bdg\w*)\b/i;

// Imported quotes often put a CORE under Network, and UniFi cameras under
// Security. Identify a managed system by its product family, never by a room
// or free-form section title alone.
function hub(text: string): Family | undefined {
  if (/\b(?:udm|udw|ucg|uxg|dream machine|dream wall)\b/i.test(text) ||
      network.test(text) && /\b(?:cloud gateway|security gateway|gateway (?:pro|max|lite|ultra))\b/i.test(text))
    return 'unifi';
  if (control.test(text) && /\b(?:core[- ]?(?:1|3|5|lite)|ea[- ]?[135]|ca[- ]?(?:1|10)|(?:home |automation )?(?:processor|controller))\b/i.test(text))
    return 'control4';
  if (lighting.test(text)) {
    if (/\b(?:smart bridge|smart hub|l-bdg\w*)\b/i.test(text)) return 'caseta';
    if (/\b(?:processor|main repeater|rr-pro(?:c3)?|hq[pq]\w*|rr-select)\b/i.test(text)) return 'lutron';
  }
}

type Endpoint = Family | 'unspecifiedLight' | 'controlled';
function endpoint(text: string, line: HubItem): Endpoint | undefined {
  if (lighting.test(text) && /\b(?:dim(?:mer|ming module)|switch|keypad|fan (?:speed )?control|pico|shade|sensor|wireless controller|rrst|rrd|dvrf)s?\b/i.test(text)) {
    if (/\b(?:cas[eé]ta|dvrf|pd-|diva smart|claro smart)\b/i.test(text)) return 'caseta';
    if (/\b(?:radio[- ]?ra|homeworks|sunnata|rrst|rrd|lmj)\b/i.test(text)) return 'lutron';
    if (!/\bmaestro led/i.test(text)) return 'unspecifiedLight';
  }
  if (/^u[67]-(?:pro|lr|lite|mesh|in-wall|outdoor|enterprise)\b/i.test(line.sku) ||
      /\b(?:usw|uvc|uap|udb|unvr|usl|ua-hub|ua-g3|up-(?:sense|superlink|chime|ai|siren|alarmhub))\b/i.test(text) ||
      network.test(text) && /\b(?:u[67]|e7|u5g|ap|device bridge|access points?|switch(?:es)?|cameras?|doorbells?|nvr|video recorder|intercom|chime|readers?|sensors?|protect viewport|(?:gate|door) hub)\b/i.test(text + ' ' + line.category))
    return 'unifi';
  if ((control.test(text) || control.test(line.system)) && /\b(?:halo|touch[- ]?screens?|remote|keypad|t[45](?:iw\d+)?)\b/i.test(text))
    return 'control4';
  // No association is implied by a TV or receiver merely sharing the house.
  if ((control.test(line.system) || control.test(text)) &&
      /\b(?:television|tv|receiver|avr|streamer|projector|player|dimmer|relay|z2io|decoder|thermostat|doorbell|lock|shade|audio matrix)s?\b/i.test(text))
    return 'controlled';
}

/** Extra minutes per LINE, never per unit. The caller preserves old quote
 * snapshots and manual overrides. Multiple hubs share the included capacity
 * and receive at most one capped expansion allowance across their family. */
function legacyHubProgramming<T extends HubItem>(
  lines: readonly T[],
  automatic: (line: T) => boolean = () => true,
): Map<string, number> {
  const hubs = new Map<Family, { id?: string; quantity: number }>();
  const counts = { unifi: 0, control4: 0, controlled: 0, lutron: 0, caseta: 0, unspecifiedLight: 0 };
  for (const line of lines) {
    if (line.kind !== 'equipment' || (line.optional && !line.selected) ||
        !Number.isSafeInteger(line.quantity) || line.quantity <= 0) continue;
    const text = [line.manufacturer, line.name, line.sku, line.model].join(' ');
    if (accessory.test(text) || excluded.test(text) || excluded.test(line.system) || excluded.test(line.description ?? '')) continue;
    const family = hub(text);
    if (family) {
      if (line.laborHours === 0) continue;
      const previous = hubs.get(family);
      hubs.set(family, {
        id: automatic(line) && (!previous?.id || previous.id > line.id) ? line.id : previous?.id,
        quantity: (previous?.quantity ?? 0) + line.quantity,
      });
    } else {
      const group = endpoint(text, line);
      if (group) counts[group] += line.quantity;
    }
  }
  // A Pico remote can belong to either lighting system. Do not guess if
  // the project includes both.
  if (hubs.has('lutron') !== hubs.has('caseta'))
    counts[hubs.has('lutron') ? 'lutron' : 'caseta'] += counts.unspecifiedLight;

  const result = new Map<string, number>();
  for (const [family, group] of hubs) {
    const rule = allowances[family];
    const capacity = rule.included * group.quantity;
    let extra = Math.max(0, counts[family] - capacity) * rule.minutes;
    if (family === 'control4') {
      // UI work is more involved than binding another explicitly assigned device.
      const free = Math.max(0, capacity - counts.control4);
      extra += Math.max(0, counts.controlled - free) * 10;
    }
    if (extra && group.id) result.set(group.id, Math.min(rule.cap, extra));
  }
  return result;
}
