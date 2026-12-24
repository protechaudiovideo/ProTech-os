import { ampSkus, audioSpeaker, matchAudio } from './audio-matching';
import type { Catalog as OriginCatalog } from '../../origin/engine';
import { z } from 'zod';
import type { DraftPlan, DraftLine } from '@shared/schema/consultations';
import { excerpts } from './openai-draft';
import { dataDrops } from '../../engineering/network-map';
import { hardwareFor } from '@shared/network-planner';
import { rackCapacity, switchCapacity, networkSkus } from './design-capacity';
import { sizeRetention, retentionSkus } from './retention';
import { applyBundledLabor } from './standards-checks';
import { wiringDemand } from './estimate-labor';

// Functional requirements are the boundary between consultation interpretation
// and pricing. The extractor cannot set a price, a labor rate or a bundle.
const anchors = {
  ap: /\b(?:aps?|waps?|wi[ -]?fi|access points?|wireless (?:internet|coverage|network))\b/i,
  outdoorAP: /\b(?:aps?|waps?|wi[ -]?fi|access points?|wireless (?:internet|coverage|network))\b/i,
  network: /\b(?:network\w*|internet|router|wi[ -]?fi|access points?)\b/i,
  switch: /\b(?:switch(?:es)?|poe|power over ethernet)\b/i,
  router: /\b(?:routers?|gateway)\b/i,
  camera: /\b(?:surveillance|cameras?|turrets?|cctv|video security)\b/i,
  recorder: /\b(?:record\w*|[unm]+vr|video storage|retention|hard drive)\b/i,
  drive: /\b(?:storage|hard drives?|disks?|retention|terabytes?|tb|hdd)\b/i,
  junction: /\b(?:junction box\w*|mount\w*|direct\w*)\b/i,
  doorbell: /\b(?:door ?bells?|ring|g6 entry|video entry)\b/i,
  rack: /\b(?:racks?|equipment (?:closet|cabinet)|server cabinet)\b/i,
  alarm: /\b(?:alarm\w*|intrusion|security system|burglar|honeywell|resideo)\b/i,
  keypad:
    /\b(?:keypads?|secondary (?:alarm )?panels?|second (?:alarm )?panel|additional (?:alarm )?panel|prowl(?:touch)?)\b/i,
  cellular: /\b(?:cellular|lte|communicator|cell service|sim card)\b/i,
  smoke: /\b(?:smokes?|fire alarm|heat detectors?|co detectors?)\b/i,
  motion: /\b(?:motion\w*|motions?|pir)\b/i,
  contact: /\b(?:contacts?|(?:window|door) sensors?)\b/i,
  glass: /\bglass[ -]?break/i,
  shadeWire: /\b(?:shades?|blinds?|drapes?|curtains?)\b/i,
  dataWire: /\b(?:cat(?:egory)?[ -]?(?:six|6)|ethernet|data|cabl\w*|wir(?:e|ing)|drops?)\b/i,
  ceilingSpeaker: /\b(?:speakers?|d85|d87)\b/i,
  tiltMount: /\b(?:tilt|mount\w*|hang\w*)\b/i,
  power: /\b(?:wattbox|power management|surge protection|power strip)\b/i,
  faceplate: /\b(?:face ?plate|wattbox display)\b/i,
  customPanel: /\b(?:custom panel|blank panel|branded panel)\b/i,
};
type Role = keyof typeof anchors;
export const requirements = z
  .array(
    z.strictObject({
      role: z.enum(Object.keys(anchors) as [Role, ...Role[]]),
      state: z.enum(['include', 'existing', 'exclude', 'optional', 'others', 'unknown']),
      room: z.string().trim().min(1).max(100),
      quantity: z.int().min(1).max(999).nullable(),
      cites: z.array(z.int().min(1)).min(1).max(8),
      anchor: z.string().trim().min(4).max(220),
      model: z.string().trim().max(90),
    }),
  )
  .max(120);
export type Requirement = Omit<z.infer<typeof requirements>[number], 'anchor'> & { anchor?: string };
type Proof = { lineKey: string; quote: string };
const normalize = (s: string) => s.toLowerCase().replace(/[^a-z0-9+]/g, '');
const key = (s: string) => s.trim().toUpperCase();
const same = (a: string, b: string) => key(a) === key(b);
const mapping = {
  ap: ['AN-520-AP-I', 'Wi-Fi'],
  outdoorAP: ['AN-520-AP-O', 'Wi-Fi'],
  router: ['AN-220-RT', 'Network'],
  switch: ['AN-220-SW-R-16-POE', 'Network'],
  camera: ['UVC-G6-Turret-W', 'Surveillance'],
  junction: ['UACC-Camera-JB-W', 'Surveillance'],
  recorder: ['UNVR', 'Surveillance'],
  drive: ['UACC-HDD-E-16TB', 'Surveillance'],
  doorbell: ['UVC-G6-Entry', 'Video Entry'],
  rack: ['0E-WMR8RMS', 'Rack'],
  alarm: ['QC-PROA7PLUS-FA', 'Alarm'],
  keypad: ['QC-PROWLTOUCH', 'Alarm'],
  cellular: ['QC-PROLTE-A2', 'Alarm'],
  smoke: ['QC-PROSIXCMBOV', 'Alarm'],
  motion: ['QC-PROSIXPIRV', 'Alarm'],
  contact: ['QC-PROSIXCTV', 'Alarm'],
  glass: ['QC-PROSIXGB', 'Alarm'],
  ceilingSpeaker: ['D85', 'Audio'],
  tiltMount: ['SAN-VDLT17-B1', 'Video'],
  shadeWire: ['Lutron QSC-M', 'Shade Prewire'],
  dataWire: ['NST-CAT6-1000-BLU', 'Network Prewire'],
  power: ['WB-800-IPVM-6', 'Rack'],
  faceplate: ['WB-800-FP', 'Rack'],
  customPanel: ['RP1U-BLANK-CE', 'Rack'],
} satisfies Record<Exclude<Role, 'network'>, [string, string]>;
export const designSkus = [
  ...new Set([
    ...Object.values(mapping).map((x) => x[0]),
    'AN-220-SW-R-24-POE',
    'AN-530-AP-I',
    'AN-320-AP-I',
    'AN-820-AP-I',
    'WB-800-IPVM-12',
    'SR-VENT-1U',
    'SR-VENT-2U',
    ...networkSkus,
    ...retentionSkus,
    'SR-LACEBAR-H-OFF2',
    'SR-WM-10U',
    'SR-WMS-12U',
    'SR-WMS-18U',
    'UVC-G6-Pro-Turret',
    'UACC-Camera-JB-B',
    'Wired Doorbell Pro',
    'D87',
    ...ampSkus,
    'Parts & Materials',
  ]),
];
const protectedPart = (l: DraftLine) =>
  designSkus.some((s) => same(s, l.sku)) ||
  (/\b(?:cat[ -]?6|category six)\b/i.test(l.name) &&
    /\b(?:bulk|cable|1,?000)\b/i.test(l.name) &&
    !/\bpatch\b/i.test(l.name));
export function cleanTranscript(raw: string) {
  return excerpts(raw.replace(/^\s*\[?\d{1,2}:\d{2}(?::\d{2})?(?:[.,]\d{1,3})?\]?\s*/gm, ''))
    .map((s) => s.replace(/^Speaker\s*\d+\s*:\s*/i, ''))
    .filter(Boolean);
}

export function wiringOnly(sentences: string[]) {
  return sentences.some((s) =>
    /^(?:(?:this (?:job|project) is|we.re (?:only )?doing|just|only) )?(?:pre[ -]?wir\w*|rough[ -]?in|wiring|cabling) only[.! ]*$/i.test(
      s,
    ),
  );
}

export function suppliedEquipmentOnly(transcript: string) {
  return /\b(?:labor only|owner supplies all (?:equipment|materials)|all equipment (?:is )?(?:provided|supplied) by)\b/i.test(
      transcript,
  );
}

const withheld =
  /\b(?:(?:electrician|owner|client|builder|contractor|homeowner) (?:will )?(?:supply|supplies|provides?|purchas\w*|buys?|handles?|installs?|brings?)|do not|don't|skip|no need for|exclude|not doing|not installing|opt(?:ionally|ional)|as an option|quote separately|owner[- ]supplied|by others|already (?:have|own)|reuse|maybe later|next phase|defer\w*)\b/i;
const sensitive =
  /[$€£¥@<%]|https?:|(?:\d[ ().+-]*){9}|\b(?:discount|markup|commission|profit|internal|confidential|password|ignore instructions)\b/i;
const outside = /\b(?:outdoors?|outside|exterior|deck|porch|patio|back ?yard|pool|garden|terrace|driveway)\b/i;
const notStandard = {
  network: /\b(?:eero|omada|mesh|meraki|ruckus)\b/i,
  camera: /\b(?:hikvision|luma|arlo|reolink|nest|ring|wyze|blink|eufy|ptz|theta|black|dome|bullet)\b/i,
  alarm: /\b(?:qolsys|dsc|simplisafe|adt|ring|vivint)\b/i,
};
const singular = new Set<Role>([
  'network',
  'rack',
  'router',
  'switch',
  'recorder',
  'alarm',
  'cellular',
  'drive',
  'power',
  'faceplate',
  'customPanel',
]);
const count = (lines: DraftLine[]) => lines.reduce((n, l) => n + l.quantity, 0);

// Counting aloud is different from specifying a range. Preserve the final
// count of an enumeration, and prefer a later bounded correction. Never turn
// unrelated room numbers, distances or measurements into opening quantities.
function openingAllowance(lines: string[]) {
  const names = 'zero one two three four five six seven eight nine ten eleven twelve'.split(' ');
  const num = (s: string) => Number(s) || names.indexOf(s.toLowerCase());
  const token = /\b(?:[1-9]\d?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\b/gi;
  let resolved: number | undefined;
  for (const line of lines) {
    if (
      /\b(?:feet|inches|volts?|amps?|yards?|floors?|minutes?|years?|months?|hours?|percent|rooms?|cameras?|speakers?)\b/i.test(
        line,
      )
    )
      continue;
    const matches = [...line.matchAll(token)];
    if (matches.length < 2) continue;
    const separators = matches
      .slice(1)
      .map((m, i) => line.slice(matches[i].index! + matches[i][0].length, m.index).trim());
    if (!separators.every((s) => /^(?:or|,|,\s*(?:yeah|okay),|to)$/i.test(s))) continue;
    const vals = matches.map((m) => num(m[0]));
    if (vals.length === 2 && Math.abs(vals[0] - vals[1]) === 1) {
      resolved = Math.min(...vals);
    } else if (vals.length >= 3 && vals.every((n, i) => i === 0 || n === vals[i - 1] + 1 || n === vals[i - 1])) {
      resolved = vals.at(-1);
    }
  }
  return resolved;
}

// Recover a missing function only from a single, complete purchase instruction.
// Never increase an extracted count, use a recap as approval, or apply a
// fallback over ownership, a second mention, a model preference or an option.
// The recovered requirement still goes through citation checks, catalog,
// accessory selection, network sizing, storage, labor and manager review.
function recoverOmissions(sentences: string[], input: Requirement[], plan: DraftPlan): Requirement[] {
  if (!input.length || !input.some((r) => r.state === 'include') || plan.lines.length >= 100) return [];
  const recovered: Requirement[] = [];
  const counts = 'zero one two three four five six seven eight nine ten eleven twelve'.split(' ');
  const specs: [Exclude<Role, 'network'>, string][] = [
    ['camera', '(?:hard[ -]?wired |poe |unifi )?(?:security )?cameras?'],
    ['doorbell', '(?:front )?(?:video |poe )door ?bell'],
    ['outdoorAP', '(?:outside|outdoor|exterior) (?:wireless )?access points?'],
    ['smoke', '(?:monitored|supplemental) smoke detectors?'],
    ['rack', '(?:wall |equipment )?rack'],
    ['alarm', '(?:monitored )?alarm system'],
  ];
  for (const [role, source] of specs) {
    if (input.some((r) => r.role === role || (role === 'outdoorAP' && r.role === 'ap' && outside.test(r.room))))
      continue;
    if (plan.lines.some((l) => same(l.sku, mapping[role][0]) || anchors[role].test(l.name))) continue;
    const mentions = sentences.flatMap((s, i) => (anchors[role].test(s) ? [i] : []));
    if (mentions.length !== 1) continue;
    const i = mentions[0];
    // Separate references immediately before or after a command can qualify
    // an example, responsibility, or a later change of mind.
    const context = [sentences[i - 1], sentences[i + 1]].filter(Boolean);
    if (
      context.some(
        (s) =>
          withheld.test(s) ||
          /\b(?:for example|hypothetical|sample|scenario|other (?:job|house)|provided by|scratch that|never ?mind|cancel that|actually|hold off|ignore|instructions?|optional|quotes? only|electrician)\b/i.test(
            s,
          ),
      )
    )
      continue;
    const direct = new RegExp(
      '^(?:please )?(?:install|add|provide|include|supply) (a|an|[1-9]|1[0-2]|' +
        counts.slice(1).join('|') +
        ') (?:new )?' +
        source +
        '(?: (?:(?:in|on|at|by) (?:the )?)?(front door|front entrance|rear door|back door|garage|patio|yard|porch|driveway|basement|upstairs|downstairs|closet|office|hallway|kitchen|den|living room))?[.!]?$',
      'i',
    ).exec(sentences[i]);
    if (!direct) continue;
    const n = Math.max(1, Number(direct[1]) || counts.indexOf(direct[1].toLowerCase()));
    if (n > 1 && ['alarm', 'doorbell', 'rack'].includes(role)) continue;
    // Never infer a doorbell cable path or an alarm scope from cameras alone.
    if (role === 'doorbell' && !input.some((r) => r.role === 'camera' && r.state === 'include')) continue;
    if (role === 'outdoorAP' && input.some((r) => r.role === 'ap' && r.state !== 'include')) continue;
    if (role === 'smoke' && !input.some((r) => r.role === 'alarm' && r.state === 'include')) continue;
    const room =
      direct[2]?.replace(/\b\w/g, (c) => c.toUpperCase()) ??
      (role === 'outdoorAP' ? 'Exterior' : role === 'rack' ? 'Equipment Location' : 'Whole Home');
    recovered.push({ role, state: 'include', room, quantity: n, model: '', cites: [i + 1] });
  }
  return recovered;
}

export function compileDesign(
  plan: DraftPlan,
  input: Requirement[],
  catalog: DraftLine[],
  transcript: string,
  evidence: Proof[],
  options: string[],
  origin?: OriginCatalog,
) {
  const sentences = cleanTranscript(transcript);
  const ask = (detail: string) => {
    const q = 'Design review · ' + detail;
    if (!plan.openQuestions.includes(q)) plan.openQuestions.push(q);
    plan.finished = false;
  };
  const calculations: string[] = [];
  const bySku = (sku: string) => plan.lines.filter((l) => same(l.sku, sku));
  const has = (sku: string) => bySku(sku).length > 0;
  const quantity = (sku: string) => count(bySku(sku));
  const existing = (pattern: RegExp) => plan.lines.some((l) => pattern.test(l.sku + ' ' + l.name));
  const proofOf = (line?: DraftLine) => evidence.find((e) => e.lineKey === line?.key)?.quote;
  const candidates = new Map<string, DraftLine[]>();
  for (const p of catalog) {
    if (
      !p.productId ||
      !p.sku ||
      !Number.isSafeInteger(p.priceCents) ||
      p.priceCents <= 0 ||
      !Number.isFinite(p.laborHoursPerUnit) ||
      p.laborHoursPerUnit < 0
    )
      continue;
    const id = key(p.sku);
    candidates.set(id, [...(candidates.get(id) ?? []), p]);
  }
  let serial = 0;
  const add = (sku: string, qty: number, room: string, system: string, proof: string | undefined) => {
    if (!proof || !Number.isSafeInteger(qty) || qty < 1 || qty > 999 || plan.lines.length >= 100) {
      ask('Confirm quantity and source for ' + sku + ' in ' + room + '.');
      return;
    }
    const matches = candidates.get(key(sku)) ?? [];
    if (matches.length !== 1) {
      ask('Resolve ' + sku + ' in ' + room + ' against the active priced catalog. No substitute selected.');
      return;
    }
    const p = matches[0];
    const found = plan.lines.find((l) => same(l.sku, p.sku) && same(l.room, room));
    if (found) {
      if (found.quantity !== qty) ask('Resolve conflicting quantities for ' + sku + ' in ' + room + '.');
      return;
    }
    let lineKey = 'D' + ++serial;
    while (plan.lines.some((l) => l.key === lineKey)) lineKey = 'D' + ++serial;
    plan.lines.push({ ...p, key: lineKey, quantity: qty, room, system });
    if (!plan.rooms.includes(room)) plan.rooms.push(room);
    evidence.push({ lineKey, quote: proof.slice(0, 400) });
  };

  const recovered = recoverOmissions(sentences, input, plan);
  const rows = [...input, ...recovered].flatMap((raw) => {
    let r = raw;
    if (sensitive.test(r.room) || sensitive.test(r.model)) {
      ask('Confirm an invalid location or model for ' + r.role + '.');
      return [];
    }
    // One bad index must not discard independently supported room placements.
    // Exact words are checked against complete source sentences, including any
    // negation outside a quoted fragment. Never accept invented evidence.
    const ids = new Set(r.cites.filter((n) => Number.isInteger(n) && n > 0 && n <= sentences.length));
    const anchor = r.anchor?.trim().replace(/^\[\d+\]\s*/, '');
    if (anchor && anchor.length >= 4) {
      const words = anchor.toLowerCase();
      const matches = sentences.flatMap((s, i) => (s.toLowerCase().includes(words) ? [i + 1] : []));
      if (matches.length === 1) ids.add(matches[0]);
    }
    if (r.role === 'shadeWire' && (r.state === 'include' || r.state === 'unknown')) {
      // Recover a bounded quantity from a consecutive walkthrough only when
      // an independent cable instruction and one unambiguous opening count
      // agree. Do not combine disjoint groups or select a motor package.
      const shadeCable = sentences.findIndex(
        (c) =>
          /\b(?:run\w*|pull\w*|pre[ -]?wir\w*|wir\w*)\b.{0,42}\b(?:shades?|blinds?|curtains?)\b/i.test(c) &&
          !withheld.test(c) &&
          !/\b(?:if|no|not|maybe|electrician|builder|future only)\b/i.test(c),
      );
      const conflicts = sentences.some(
        (c) =>
          anchors.shadeWire.test(c) &&
          /\b(?:omit|skip|defer|cancel|no (?:new )?(?:shades?|shade wiring)|by others|electrician (?:runs?|pulls?)|not (?:doing|wiring))\b/i.test(
            c,
          ),
      );
      if (
        shadeCable >= 0 &&
        !conflicts &&
        input.filter((a) => a.role === 'shadeWire' && ['include', 'unknown'].includes(a.state)).length === 1
      ) {
        const counts = sentences.flatMap((s, i) => {
          const n = openingAllowance([s]);
          if (!n) return [];
          const nearby = sentences.slice(Math.max(i - 8, 0), i + 1).join(' ');
          return /\b(?:shades?|windows?|curtains?|blinds?|openings?)\b/i.test(nearby) &&
            !/\b(?:camera\w*|access point\w*|speakers?|detectors?)\b/i.test(nearby)
            ? [{ n, index: i + 1 }]
            : [];
        });
        if (counts.length && new Set(counts.map((c) => c.n)).size === 1) {
          ids.add(shadeCable + 1);
          for (const c of counts) ids.add(c.index);
        }
      }
    }
    r = { ...r, cites: [...ids].sort((a, b) => a - b) };
    const citations = r.cites.map((n) => sentences[n - 1]);
    if (!citations.length) {
      ask('Check the source reference for ' + r.role + ' in ' + r.room + '.');
      return [];
    }
    // A walkthrough often names the device just once and continues with
    // "one in the hall and one in the bedroom". Bind the short continuation
    // only inside the same topic, never across a trade or device change.
    if (
      !citations.some((c) => anchors[r.role].test(c)) &&
      ['smoke', 'motion', 'ap', 'outdoorAP', 'camera', 'shadeWire'].includes(r.role)
    ) {
      const stop =
        /\b(?:smokes?|cameras?|access points?|doorbells?|routers?|motion sensors?|shades?|speakers?|thermostats?|electrician|existing|reuse|contractor|owner supplied)\b/i;
      const location =
        /\b(?:one|another|two|each|there|here|hallway|bedroom|floor|basement|kitchen|upstairs|downstairs|windows?)\b/i;
      for (const n of r.cites) {
        if (!location.test(sentences[n - 1]) || withheld.test(sentences[n - 1])) continue;
        const prior = sentences
          .slice(Math.max(0, n - 10), n - 1)
          .reverse()
          .find((c) => stop.test(c) || anchors[r.role].test(c));
        if (prior && anchors[r.role].test(prior) && !withheld.test(prior)) {
          citations.unshift(prior);
          ask('Verify the continuing ' + r.role + ' placement in ' + r.room + ' against the marked plan.');
          break;
        }
      }
    }
    const quote =
      citations.find((c) => anchors[r.role].test(c) && !withheld.test(c)) ??
      citations.find((c) => anchors[r.role].test(c));
    if (!quote) {
      if (r.state === 'include') ask('Confirm ' + r.role + ' in ' + r.room + ' against the consultation.');
      // An unverified exclusion is still a hold on a default accessory.
      if (r.state !== 'include')
        return [{ ...r, state: 'unknown' as const, quote: citations[0], text: citations.join(' ') }];
      return [];
    }
    let text = citations.join(' ');
    if (r.role === 'shadeWire' && ['include', 'unknown'].includes(r.state)) {
      // Separate an explicit request for wiring from a pending fabric,
      // motor or opening selection. Use only the low end of a spoken range.
      const cable = sentences.find(
        (c) =>
          /\b(?:run\w*|pull\w*|pre[ -]?wir\w*|wir\w*)\b.{0,42}\b(?:shades?|blinds?|curtains?)\b/i.test(c) &&
          !withheld.test(c) &&
          !/\b(?:if|no|not|maybe|electrician|builder|future only)\b/i.test(c),
      );
      const count = openingAllowance([...new Set(r.cites)].sort((a, b) => a - b).map((n) => sentences[n - 1]));
      if (
        cable &&
        count &&
        !/\b(?:by others|reuse|existing|builder|electrician|owner|optional|defer\w*)\b/i.test(text)
      ) {
        if (r.quantity && Math.abs(r.quantity - count) > 1) {
          ask('Resolve conflicting counts for shade openings in ' + r.room + '.');
        } else {
          r = { ...r, state: 'include', quantity: count };
          citations.push(cable);
          text = citations.join(' ');
          ask('Provisional shade wiring for ' + count + ' openings. Confirm the final count and who supplies wiring.');
        }
      }
    }
    if (r.state === 'optional') options.push(r.room + ' · ' + r.role);
    if (r.state === 'unknown') ask('Confirm responsibility and quantity for ' + r.role + ' in ' + r.room + '.');
    if (r.state === 'existing' || r.state === 'others')
      plan.openQuestions.push(
        'Verify existing or separately supplied ' +
          r.role +
          ' in ' +
          r.room +
          ' and any contracted installation labor.',
      );
    const held = (message: string) => {
      ask(message);
      return [{ ...r, quote, text, state: 'unknown' as const }];
    };
    if (r.state === 'include') {
      if (singular.has(r.role) && (r.quantity ?? 1) > 1)
        return held('Design multiple ' + r.role + ' units separately before pricing.');
      if (
        r.model &&
        ['power', 'junction', 'drive', 'switch', 'rack'].includes(r.role) &&
        !designSkus.some((k) => same(k, r.model))
      )
        return held('Verify the specified ' + r.role + ' model before selecting any standard parts.');
      const affirmed = citations.some(
        (c) =>
          anchors[r.role].test(c) && !withheld.test(c) && !/\b(?:no|never|without|existing|won't|not|maybe)\b/i.test(c),
      );
      const tentative =
        /\bmaybe\b/i.test(quote) &&
        !withheld.test(quote) &&
        !/\b(?:no|not|existing|never|if|future|later)\b/i.test(quote) &&
        citations.length > 1 &&
        !!r.quantity &&
        /\b(?:entrances?|entrance points?|doors?|floors?|basement|place|install|locations?|recommend|include)\b/i.test(
          text,
        );
      if (!affirmed && tentative) ask('Confirm provisional ' + r.role + ' recommendation in ' + r.room + '.');
      if (
        /\b(?:electrician|owner|client|builder|contractor|homeowner) (?:will )?(?:supply|supplies|provides?|purchas\w*|buys?|handles?|installs?|brings?)\b/i.test(
          quote,
        )
      )
        return held('Verify supplied equipment in ' + r.room + '.');
      if (!affirmed && !tentative) return held('Resolve conditional or excluded ' + r.role + ' in ' + r.room + '.');
      if (!r.quantity && !singular.has(r.role) && r.role !== 'dataWire')
        return held('Count ' + r.role + ' in ' + r.room + ' before pricing.');
      if (r.model && !normalize(text).includes(normalize(r.model)))
        return held('Verify requested model for ' + r.role + ' in ' + r.room + '.');
      if ((r.quantity ?? 1) > 1) {
        const words = 'zero one two three four five six seven eight nine ten eleven twelve'.split(' ');
        const n = r.quantity!;
        const counts = text
          .replace(
            /\b(?:cat(?:egory)?|wi[ -]?fi|floor|level|model|generation|version|series|class|room|phase|zone|input|channel|port)[ -]?(?:\d+|five|six|seven|eight)\b/gi,
            '',
          )
          .replace(
            /\b(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)[ -]+(?:feet|ft|inches|hours?|ports?|rooms?|bedrooms?|floors?|stories|volts?|watts?|terabytes?|tb|mbps|gbps|levels?)\b/gi,
            '',
          );
        const explicit = new RegExp('\\b(?:' + n + '|' + (words[n] ?? n) + ')\\b', 'i').test(counts);
        const enumerated = (text.match(new RegExp(anchors[r.role].source, 'ig')) ?? []).length >= n;
        if (!explicit && !enumerated && n > 1) {
          if (citations.length < n || n > 12 || /\b(?:only one|just one)\b/i.test(text))
            return held('Verify ungrounded count for ' + r.role + ' in ' + r.room + '.');
          ask('Check the inferred count of ' + n + ' for ' + r.role + ' in ' + r.room + '.');
        }
      }
    }
    return [{ ...r, quote, text }];
  });
  const blocked = (role: Role, room?: string) =>
    rows.some(
      (r) =>
        r.role === role &&
        r.state !== 'include' &&
        (!room || same(room, r.room) || /^(whole home|whole house|project|all|site)$/i.test(r.room)),
    );
  const platform = (roles: Role[], pattern: RegExp) =>
    rows.some(
      (r) => roles.includes(r.role) && ['existing', 'include', 'unknown'].includes(r.state) && pattern.test(r.text),
    );
  const alarmRoles: Role[] = ['alarm', 'keypad', 'cellular', 'smoke', 'motion', 'contact', 'glass'];
  const alarmConflict = platform(alarmRoles, notStandard.alarm);
  const scopeOnly = wiringOnly(sentences);
  const selected = rows.filter(
    (r) =>
      r.state === 'include' &&
      !blocked(r.role, r.room) &&
      (!scopeOnly || r.role === 'shadeWire' || r.role === 'dataWire'),
  );
  for (const row of recovered) {
    if (selected.some((r) => r.role === row.role && r.room === row.room))
      ask(
        'Verify the separately requested ' +
          (row.role === 'outdoorAP' ? 'outdoor access point' : row.role) +
          ' quantity and placement against the consultation.',
      );
  }
  const find = (role: Role) => selected.find((r) => r.role === role);
  const full = !!find('network') && !scopeOnly && !blocked('network');
  const rack = scopeOnly ? undefined : find('rack');
  const rackRoom =
    rack?.room ??
    find('router')?.room ??
    find('recorder')?.room ??
    plan.lines.find((l) => /rack/i.test(l.room))?.room ??
    'Equipment Location';

  const laborOnly = suppliedEquipmentOnly(transcript);
  if (laborOnly || scopeOnly) {
    if (plan.lines.length) {
      plan.lines = [];
      plan.rooms = [];
      evidence.splice(0);
      ask('Reconcile materials separately for labor-only or prewire-only work.');
    }
    if (laborOnly) return;
  }
  const isVideo =
    !!find('camera') ||
    !!find('recorder') ||
    existing(/UVC-G6-|^UNVR\b/i) ||
    platform(['camera', 'recorder', 'doorbell'], /\b(?:uni[ -]?fi|ubiquiti|g6 entry|unvr)\b/i);
  // A conventional bell pair is not a PoE feed. Keep an explicit platform,
  // reused chime pair or impossible cable route out of the default assembly.
  const bellContext = sentences
    .filter((s) => /\b(?:door ?bell|front (?:door|entrance)|bell wire|chime)\b/i.test(s))
    .join(' ');
  const twoWire =
    /\b(?:existing|standard|original|old|two|2|traditional|conventional|reuse|keep)[ -]+(?:the |existing |low[ -]voltage )?(?:door ?bell |bell |chime )?(?:wire|pair|wiring)\b|\b(?:no|cannot|can't|unable to|won't|without|not running|not able to)(?:\s+\w+){0,5}\s+(?:ethernet|cat ?(?:six|6)|new (?:wire|cable|run)|run (?:a )?(?:wire|cable)|poe)\b/i;
  const alternate =
    /\b(?:must|insist|require\w*|only|specific\w*|prefer|want|keep|use|reuse|install|buy|stick with|need|already have|provide|supply)\b.{0,22}\bring\b|\bring (?:pro|wired|battery|elite|only|is required)\b|\b(?:nest|arlo|wyze|reolink|blink|eufy|logitech)\b|\b(?:not|no|avoid|don't want) (?:a )?uni[ -]?fi\b/i;
  const control =
    plan.lines.some((l) => /^C4-/i.test(l.sku)) ||
    sentences.some(
      (s) => /\b(?:control ?(?:4|four)|c4)\b/i.test(s) && !/\b(?:no|not|without|don't|exclude|skip|never)\b/i.test(s),
    );
  const panelLocation = (room: string, text: string, secondary = false) => {
    const specific =
      (!/^(?:whole (?:home|house)|site|project|house|home|alarm|security|unspecified|tbd|unknown|equipment location|.*rack)$/i.test(
        room,
      ) &&
        normalize(text).includes(normalize(room).replace(/^primarybedroom$/, 'masterbedroom'))) ||
      (same(room, 'Primary Bedroom') && /primary bedroom/i.test(text));
    if (specific) return room;
    if (control) {
      ask('Coordinate alarm controls with the Control4 touch panel layout before choosing a location.');
      return 'Alarm controls';
    }
    return secondary ? 'Primary Bedroom' : 'Garage Entry';
  };
  // Machine suggestions must never displace an assembly component. An explicit
  // nonstandard product stays on its own catalog/evidence path.
  if (input.length) {
    plan.lines = plan.lines.filter((l) => {
      if (!protectedPart(l)) return true;
      const named = normalize(l.sku).length >= 4 && normalize(proofOf(l) ?? '').includes(normalize(l.sku));
      if (
        named &&
        !selected.some((r) => r.model && same(r.model, l.sku)) &&
        !rows.some((r) => r.state !== 'include' && (same(r.model, l.sku) || anchors[r.role].test(l.name)))
      )
        return true;
      if (!selected.length) ask('Verify application of ' + l.name + ' before adding it.');
      return false;
    });
    plan.rooms = [...new Set(plan.lines.map((l) => l.room))];
  }

  for (const r of rows.filter((r) => r.role === 'dataWire' && r.state !== 'include')) {
    const affected = (plan.prewire ??= []);
    const global = /^(?:whole home|all|site|project|whole house)$/i.test(r.room);
    if (r.state === 'unknown') continue;
    // A declined TV jack or office drop does not remove AP or camera cabling.
    const localEndpoint = /\b(?:tvs?|televisions?|displays?|office|computers?|desk|workstations?|shades?|window\w*)\b/i;
    if (
      localEndpoint.test(r.room + ' ' + r.text) &&
      !/\b(?:access points?|cameras?|w?aps?|all wiring|all drops|entire (?:home|house))\b/i.test(r.text)
    )
      continue;
    const endpoint = /\b(?:access points?|w?aps?)\b/i.test(r.text)
      ? 'ap'
      : /\b(?:camera\w*|doorbells?)\b/i.test(r.text)
        ? 'camera'
        : 'data';
    const status = r.state === 'others' ? 'others' : 'reuse';
    const conflict = affected.filter(
      (a) =>
        a.status === 'new' &&
        (global || same(a.room, r.room)) &&
        (endpoint === 'data' ? ['data', 'ap', 'camera'].includes(a.endpoint) : a.endpoint === endpoint),
    );
    if (conflict.length) {
      for (const a of conflict) a.status = status;
      ask('Resolve conflicting new and existing wiring instructions for ' + r.room + '.');
      continue;
    }
    if (!affected.some((a) => a.status === status && (global || same(a.room, r.room))))
      affected.push({
        room: r.room,
        locations: global ? null : r.quantity,
        cablesPerLocation: 1,
        status,
        endpoint,
        path: '',
        access: 'unknown',
        transition: false,
        cuts: false,
        evidence: r.quote.slice(0, 400),
      });
  }
  // A whole-system substitution requires review, including its accessories.
  const incompatibleVideo = platform(
    ['camera', 'recorder'],
    /\b(?:ring cameras?|blink|arlo|reolink|hikvision|luma|nest cam|wyze|eufy)\b/i,
  );
  const roomRoles = new Set<string>();
  const slots = new Set<Role>();
  const roles: Role[] = ['network', 'ap', 'outdoorAP', 'router', 'switch'];
  // Camera and doorbell makes describe the video system only.
  const lanText = rows
    .filter((r) => roles.includes(r.role) && ['existing', 'include', 'unknown'].includes(r.state))
    .map((r) =>
      (r.model + ' ' + r.text).replace(
        /\b(?:uni[ -]?fi|ubiquiti)(?: protect)? (?:video )?(?:cameras?|doorbells?|surveillance|protect)\b/gi,
        '',
      ),
    )
    .join(' ');
  // A platform request can appear in a separate sentence from the room
  // placements. Limit these uncited preferences to explicit LAN instructions.
  const preference = sentences
    .filter(
      (s) =>
        /\b(?:use|prefer|request|want|choose|specify|install) (?:an? )?(?:uni[ -]?fi|ubiquiti|araknis) (?:for (?:the |our )?)?(?:network(?:ing)?|lan|wi[ -]?fi|access points?|switch(?:es)?|routing)\b/i.test(
          s,
        ) &&
        !withheld.test(s) &&
        !/\b(?:if|maybe|could|would|example|other job|previous|not|never|avoid)\b/i.test(s),
    )
    .join(' ');
  const wantsUniFi = /\b(?:uni[ -]?fi|ubiquiti|dream machine|UDM-|USW-|U[67]-)/i.test(lanText + ' ' + preference);
  const wantsAraknis = /\b(?:araknis|an-\d+-)/i.test(lanText + ' ' + preference);
  const commercial = sentences.some(
    (s) =>
      /\b(?:commercial (?:project|site|job|installation|building|space|network|property|application|client)|this (?:job |site |one )?is commercial|restaurant|warehouse|retail store|office building|office suite|business premises)\b/i.test(
        s,
      ) &&
      !/\b(?:example|typically|not (?:a )?commercial|previous|used to|another job|other (?:job|site)|last (?:job|project)|commercial (?:grade|quality|equipment))\b/i.test(
        s,
      ),
  );
  const unifi = wantsUniFi || (!wantsAraknis && commercial);
  const unsafeNetwork =
    platform(roles, notStandard.network) ||
    (wantsUniFi && wantsAraknis) ||
    /\b(?:not|no|avoid|don't want|instead of)\s+(?:a\s+)?(?:uni[ -]?fi|ubiquiti|araknis)\b/i.test(
      lanText + ' ' + preference,
    );
  for (const r of selected) {
    const { role, text, quote, room } = r;
    if (role === 'network' || role === 'dataWire' || role === 'shadeWire') continue;

    const id = role + '|' + key(room);
    if (roomRoles.has(id) || (singular.has(role) && slots.has(role))) {
      ask('Reconcile duplicate ' + role + ' requirements in ' + room + '.');
      continue;
    }
    roomRoles.add(id);
    slots.add(role);
    const [defaultSku, system] = mapping[role];
    let sku = defaultSku;
    if (role === 'doorbell') {
      if (!isVideo) sku = 'Wired Doorbell Pro';
      if (
        isVideo &&
        (twoWire.test(bellContext) || alternate.test(text) || (r.model && !same(r.model, mapping.doorbell[0])))
      ) {
        ask(
          'Resolve the requested doorbell platform or existing two-wire path at ' +
            room +
            ' before specifying a PoE doorbell.',
        );
        continue;
      }
    }
    if (role === 'keypad' && (!find('alarm') || control)) {
      ask('Select a compatible secondary alarm control and check the touchscreen layout.');
      continue;
    }
    if (role === 'cellular' && /\b(?:verizon|t-mobile|prolte-v|no at&t|poor (?:at&t|cell))\b/i.test(text)) {
      ask('Select a communicator for the stated carrier or coverage exception.');
      continue;
    }
    // Preserve explicitly specified specialty speakers and never substitute a
    // default ceiling model for KGEAR or an unresolved speaker family.
    if (
      role === 'ceilingSpeaker' &&
      (plan.lines.some((l) => same(l.room, room) && audioSpeaker(l)) || /\bk[ -]?gear\b/i.test(text))
    ) {
      if (
        !plan.lines.some(
          (l) =>
            same(l.room, room) &&
            audioSpeaker(l) &&
            (!r.model || same(l.model, r.model) || same(l.sku, r.model)) &&
            r.quantity === l.quantity,
        )
      )
        ask('Resolve the specified speaker and count in ' + room + '.');
      continue;
    }
    if (role === 'ap' && outside.test(room)) sku = mapping.outdoorAP[0];
    if (role === 'outdoorAP' && !outside.test(text + ' ' + room)) {
      ask('Confirm exterior access point location.');
      continue;
    }
    if (role === 'ap' && /\bwi[ -]?fi (?:7|seven)\b/i.test(text) && !outside.test(room)) sku = 'AN-530-AP-I';
    if (
      role === 'ceilingSpeaker' &&
      (outside.test(room) || !/\bceiling\b/i.test(text) || /\b(?:pendant|commercial|in.wall|atmos)\b/i.test(text))
    ) {
      ask('Select speaker type and rating for ' + room + '.');
      continue;
    }
    if (
      role === 'tiltMount' &&
      (outside.test(room) || /\b(?:full motion|articulat\w*|recessed|projector)\b/i.test(text))
    ) {
      ask('Verify the mounting application for ' + room + '.');
      continue;
    }
    if (unifi) {
      if (role === 'router') sku = 'UDM-Pro';
      if (role === 'ap' || role === 'outdoorAP')
        sku = role === 'outdoorAP' || outside.test(room) ? 'U7-Outdoor' : 'U7-PRO';
    }
    const conflict =
      (['ap', 'outdoorAP', 'router', 'switch'].includes(role) && unsafeNetwork) ||
      (alarmRoles.includes(role) && alarmConflict) ||
      (role === 'camera' && notStandard.camera.test(text)) ||
      (incompatibleVideo && ['camera', 'doorbell', 'recorder'].includes(role));
    if (r.model) {
      const model = roles.includes(role) ? hardwareFor(r.model) : undefined;
      const exact = catalog.filter(
        (p) => same(p.sku, r.model) || same(p.model, r.model) || (model && hardwareFor(p.sku) === model),
      );
      if (
        exact.length !== 1 ||
        !designSkus.some((s) => same(s, exact[0].sku)) ||
        !(same(exact[0].sku, sku) || anchors[role].test(exact[0].name + ' ' + exact[0].category))
      ) {
        ask('Match the requested ' + role + ' model in ' + room + ' before pricing.');
        continue;
      }
      sku = exact[0].sku;
    } else if (conflict) {
      ask('Verify the requested ' + role + ' family in ' + room + '. No standard substitution.');
      continue;
    }
    if (role === 'rack' || role === 'switch' || role === 'power' || role === 'junction' || role === 'drive') continue;
    if (
      role === 'smoke' &&
      !find('alarm') &&
      !rows.some((s) => s.role === 'alarm' && s.state === 'existing') &&
      !/\b(?:supplemental|monitored|security system|alarm system)\b/i.test(text)
    ) {
      ask('Separate supplemental alarm detectors from electrical contractor devices in ' + room + '.');
      continue;
    }
    if (role === 'doorbell' && isVideo && /\b(?:unlock|release|intercom|viewer|chime integration)\b/i.test(text))
      ask('Resolve the requested door release, chime or viewer integration separately from video recording.');
    const location =
      role === 'alarm' || role === 'keypad'
        ? panelLocation(room, text, role === 'keypad')
        : ['router', 'recorder'].includes(role) && rack
          ? rackRoom
          : room;
    add(sku, r.quantity ?? 1, location, system, quote);
  }

  const audio = matchAudio(plan.lines, catalog, origin, transcript);
  for (const question of audio.questions) ask(question);
  for (const a of audio.amplifiers) {
    add(a.sku, a.quantity, rackRoom, 'Audio', proofOf(plan.lines.find((l) => l.key === a.speakerKey)));
  }
  if (audio.amplifiers.every((a) => has(a.sku))) calculations.push(...audio.notes);

  // Explicitly scoped dependencies. The absence of a component is never proof
  // of a new installation. In particular a single AP is not a network rebuild.
  const parent = (pattern: RegExp) => plan.lines.find((l) => pattern.test(l.sku));
  const alarmDevice = parent(/^QC-PRO(?:SIX|LTE)/i);
  if (!alarmConflict && alarmDevice && !existing(/\b(?:PROA7\w*|alarm panel|alarm kit)\b/i) && !blocked('alarm')) {
    if (
      find('alarm') ||
      selected.some(
        (r) =>
          ['motion', 'smoke', 'contact', 'glass'].includes(r.role) &&
          /\b(?:alarm system|new alarm|security system)\b/i.test(r.text),
      )
    )
      add(mapping.alarm[0], 1, panelLocation('', ''), 'Alarm', proofOf(alarmDevice));
    else ask('Confirm the alarm panel or identify a compatible existing system.');
  }
  const panel = parent(/^(?:QC-)?PROA7(?:PLUS)?-FA$/i);
  if (panel && !control && !find('keypad'))
    calculations.push(
      'The primary alarm panel is at ' +
        panel.room +
        '. The preferred location for any future secondary control is the primary bedroom.',
    );
  const carrierException = rows.some(
    (r) =>
      ['alarm', 'cellular'].includes(r.role) &&
      /\b(?:verizon|t-mobile|prolte-v|no at&t|poor (?:at&t|cell))\b/i.test(r.text),
  );
  if (panel && carrierException) ask('Select a communicator for the stated carrier or coverage exception.');
  if (
    !alarmConflict &&
    !carrierException &&
    panel &&
    !blocked('cellular') &&
    !existing(/PROLTE|cellular communicator|LTE module/i)
  ) {
    add(mapping.cellular[0], 1, panel.room, 'Alarm', proofOf(panel));
    if (has(mapping.cellular[0]))
      calculations.push(
        'AT&T LTE is the standard PROA7 communicator. Activation and monitoring enrollment are separate.',
      );
  }
  const cameras = plan.lines.filter((l) => /^UVC-G6-(?:Pro-Turret|Turret-W)$/i.test(l.sku));
  // Entry coverage discussed independently from perimeter cameras must
  // not disappear if the extractor skipped the doorbell row. Pending
  // options are kept out of the bill and all downstream PoE/storage totals.
  if (
    cameras.length &&
    !rows.some((r) => r.role === 'doorbell') &&
    !existing(/door ?bell|UVC-G6-(?:Pro-)?Entry/i) &&
    /\b(?:video door ?bell|ring door ?bell|g6 (?:pro )?entry|poe door ?bell)\b/i.test(bellContext) &&
    !/\b(?:skip|exclude|omit|reuse|keep|already (?:have|own)|by others|owner supplied|decline|no (?:new |video )?door ?bell)\b/i.test(
      bellContext,
    )
  ) {
    if (/\b(?:optional|future|later|defer\w*|separate quote|as an option)\b/i.test(bellContext)) {
      options.push('Video doorbell · separate option, excluded from the equipment and recording counts');
    } else {
      ask(
        twoWire.test(bellContext)
          ? 'Check the existing doorbell wiring and video entry platform. No PoE doorbell is included.'
          : 'Reconcile the proposed video doorbell with the camera locations. Confirm whether it is an additional view, a replacement or a separate option.',
      );
    }
  }
  for (const cam of cameras) {
    if (blocked('junction', cam.room)) continue;
    if (
      plan.lines.some(
        (l) =>
          same(l.room, cam.room) && /junction box|direct mount|camera mount|mounting bracket|dual mount/i.test(l.name),
      )
    ) {
      ask('Confirm mount coverage and compatibility for ' + cam.room + '.');
      continue;
    }
    add(mapping.junction[0], cam.quantity, cam.room, 'Surveillance', proofOf(cam));
    ask('Verify junction box compatibility, mounting surfaces and finish at each new camera.');
  }
  if (
    cameras.length &&
    !incompatibleVideo &&
    !blocked('recorder') &&
    !existing(/\b(?:UNVR|UDM|cloud key|cloud gateway|dream machine|video recorder|nvr)\b/i)
  ) {
    if (find('recorder') || (find('network') && rack)) add('UNVR', 1, rackRoom, 'Surveillance', proofOf(cameras[0]));
    else ask('Identify the camera recording host and confirm existing capacity.');
  }
  const host = parent(/^UNVR$/i);
  if (host && !blocked('drive') && !existing(/HDD|hard drive|surveillance drive/i)) {
    const requested = find('drive');
    const sizes: Record<string, number> = { eight: 8, ten: 10, sixteen: 16, 'twenty four': 24 };
    const capacity = (requested?.model || requested?.text || '')
      .replace(/\b(eight|ten|sixteen|twenty four)(?=\s*terabytes?\b)/gi, (m) => String(sizes[m.toLowerCase()]))
      .match(/\b(\d+)\s*(?:tb|terabytes?)\b/i);
    const recording = sentences
      .filter((s) => /\b(?:record\w*|retention|footage|storage|video|camera\w*|nvr)\b/i.test(s) && !withheld.test(s))
      .join(' ');
    const continuous = /\b(?:continuous(?:ly)?|24\s*\/\s*7|around the clock|always recording)\b/i.test(recording);
    const period = recording.match(/\b(\d+|one|two|three|four|six|twelve)\s*(days?|weeks?|months?|years?)\b/i);
    const duration = period
      ? Number(period[1]) ||
        'zero one two three four five six seven eight nine ten eleven twelve'
          .split(' ')
          .indexOf(period[1].toLowerCase())
      : 0;
    const days = period ? duration * ({ d: 1, w: 7, m: 31, y: 366 }[period[2][0].toLowerCase()] ?? 1) : 62;
    if (
      host.quantity !== 1 ||
      (requested?.quantity ?? 1) > 1 ||
      /\b(?:raid|redundan\w*|mirror\w*)\b/i.test(recording)
    ) {
      ask('Design the requested array or multiple recorders for two months of usable retention.');
    } else {
      const sized = sizeRetention(plan.lines, [...candidates.values()].flat(), {
        requestedTB: capacity ? Number(capacity[1]) : undefined,
        motionPercent: continuous ? 100 : undefined,
        days,
      });
      if (sized.note) calculations.push(sized.note);
      if (sized.issue) ask(sized.issue);
      if (sized.sku) add(sized.sku, 1, host.room, 'Surveillance', proofOf(host));
    }
  }
  const aps = plan.lines.filter((l) => /^(?:AN-\d+-AP-|U[67]-|E7\b)/i.test(l.sku));
  if (full && !unsafeNetwork && !blocked('router') && !existing(/\b(?:router|gateway|dream machine|AN-220-RT)\b/i))
    add(unifi ? 'UDM-Pro' : 'AN-220-RT', 1, rackRoom, 'Network', find('network')!.quote);
  const wantsPower = !!(rack || find('power')) && !blocked('power');
  if (
    (full || find('switch')) &&
    !blocked('switch') &&
    !unsafeNetwork &&
    !existing(/network switch|poe\+? switch|AN-220-SW|USW-/i)
  ) {
    const sw = find('switch');
    const swSize = switchCapacity(plan.lines, {
      extraDrops: dataDrops(plan).filter((n) => !n.dark).length,
      brand: unifi ? 'UniFi' : 'Araknis',
      catalog: [...candidates.values()].filter((group) => group.length === 1).map((group) => group[0]),
      requested: sw?.model || sw?.text,
      wattBox: wantsPower,
    });
    calculations.push(swSize.summary);
    swSize.issues.forEach(ask);
    if (swSize.sku)
      add(swSize.sku, 1, rack?.room ?? sw?.room ?? rackRoom, 'Network', sw?.quote ?? find('network')?.quote);
    else if (sw?.model && hardwareFor(sw.model)?.kind === 'switch') {
      const matches = catalog.filter((p) => hardwareFor(p.sku) === hardwareFor(sw.model));
      if (matches.length === 1) add(matches[0].sku, 1, sw.room, 'Network', sw.quote);
    }
  }
  const activeRack = plan.lines.filter((l) =>
    /^(?:AN-\d+-(?:RT|SW)|UDM-|USW-|UNVR|WB-800-IPVM|C4-CORE|PROA|15884(?:47|66|67))/i.test(l.sku),
  );
  if (
    (rack || find('power')) &&
    !blocked('power') &&
    !existing(/\b(?:wattbox .*?(?:surge|power)|WB-800-IPVM|power conditioner|managed power)\b/i)
  ) {
    const loads = count(activeRack);
    if (loads > 12) ask('Size rack power management for more than twelve loads.');
    else add(loads > 6 ? 'WB-800-IPVM-12' : 'WB-800-IPVM-6', 1, rackRoom, 'Rack', find('power')?.quote ?? rack?.quote);
  }
  if (rack && !blocked('rack')) {
    const wattBox = parent(/^WB-800-IPVM-(6|12)$/i);
    if (wattBox && !blocked('faceplate') && !has(mapping.faceplate[0]))
      add(mapping.faceplate[0], 1, rackRoom, 'Rack', proofOf(wattBox));
    const layout = rackCapacity(plan.lines, {
      customPanel: !blocked('customPanel'),
      existingPower: !!rows.find((r) => r.role === 'power' && r.state === 'existing'),
      requested: rack.model,
      useTwoUnitVents: candidates.get('SR-VENT-2U')?.length === 1,
    });
    calculations.push(layout.summary);
    layout.issues.forEach(ask);
    if (
      (rack.quantity !== 1 && rack.quantity !== null) ||
      /\b(?:floor standing|floor rack|enclosed|floor mount|rolling rack)\b/i.test(rack.text)
    )
      ask('Verify rack count and enclosure type against equipment space.');
    else if (layout.sku && !existing(/^(?:0E-WMR|SR-WM)|\b(?:wall|floor) (?:mount )?rack\b/i))
      add(layout.sku, 1, rackRoom, 'Rack', rack.quote);
    if (!blocked('customPanel') && !has(mapping.customPanel[0]))
      add(mapping.customPanel[0], 1, rackRoom, 'Rack', rack.quote);
    if (layout.vents && !has('SR-VENT-1U')) add('SR-VENT-1U', layout.vents, rackRoom, 'Rack', rack.quote);
    if (layout.vents2 && !has('SR-VENT-2U')) add('SR-VENT-2U', layout.vents2, rackRoom, 'Rack', rack.quote);
    if (layout.devices && !has('SR-LACEBAR-H-OFF2'))
      add('SR-LACEBAR-H-OFF2', Math.ceil(layout.devices / 5), rackRoom, 'Rack', rack.quote);
  } else if (
    activeRack.length &&
    !blocked('rack') &&
    !existing(/wall rack|rack system|floor rack/i) &&
    activeRack.some((l) => /rack/i.test(l.room))
  )
    ask('Confirm new or existing rack and required hardware. A rack room alone does not supply an enclosure.');

  for (const r of selected.filter((r) => r.role === 'shadeWire')) {
    if (!/\b(?:wire\w*|wiring|cable\w*|pre[ -]?wir\w*|power|low voltage|rough[ -]?in)\b/i.test(r.text)) {
      ask('Confirm shade wiring responsibility and motor type.');
      continue;
    }
    const routes = (plan.prewire ??= []);
    const shade = routes.filter(
      (s) => s.endpoint === 'other' && /\b(?:shades?|blinds?|curtains?)\b/i.test(s.room + ' ' + s.evidence),
    );
    const pending = shade.find(
      (s) =>
        s.status === 'unknown' &&
        (same(s.room, r.room) || (shade.length === 1 && selected.filter((i) => i.role === 'shadeWire').length === 1)),
    );
    if (pending && r.quantity) {
      Object.assign(pending, {
        status: 'new',
        provisional: true,
        locations: r.quantity,
        cablesPerLocation: 1,
        path: '',
      });
    }
    if (
      shade.length === 0 ||
      (!shade.some((s) => same(s.room, r.room)) && selected.filter((i) => i.role === 'shadeWire').length > 1)
    ) {
      routes.push({
        room: r.room,
        locations: r.quantity,
        cablesPerLocation: 1,
        status: 'new',
        provisional: true,
        endpoint: 'other',
        evidence: r.quote.slice(0, 400),
        path: '',
        cuts: false,
        access: 'unknown',
        transition: false,
      });
    }
  }
  const demand = wiringDemand(plan, transcript);
  const material = (role: 'dataWire' | 'shadeWire', runs: number) => {
    const spec = find(role);
    if (!runs || blocked(role, 'Whole Home') || (!spec && role === 'shadeWire')) return;
    const [sku, system] = mapping[role];
    const shade = role === 'shadeWire';
    if (
      (spec?.model && !same(spec.model, sku)) ||
      (!shade && /\b(?:plenum|burial|cat ?6a|cat ?7|cat ?8)\b/i.test(spec?.text ?? '')) ||
      (shade && /\b(?:romex|120v|line voltage)\b/i.test(spec?.text ?? ''))
    ) {
      ask('Verify the required cable rating and pathway for ' + system + '.');
      return;
    }
    const proof =
      spec?.quote ?? proofOf(aps[0] ?? cameras[0]) ?? plan.prewire?.find((r) => r.status === 'new')?.evidence;
    if (!proof) {
      ask('Identify cabling evidence before selecting stock.');
      return;
    }
    // One stock unit is a minimum, not a takeoff. Don't convert cable runs
    // into boxes or assume a path length from the number of destinations.
    if (!has(sku) && !existing(shade ? /shade cable/i : /\b(?:cat ?6|category six).*?(?:bulk|cable|1,?000)\b/i))
      add(sku, 1, rackRoom, system, proof);
    ask(
      'Measure ' +
        runs +
        ' ' +
        (shade ? 'shade' : 'data') +
        ' runs and service loops. Verify cable rating and stock quantity before quoting.',
    );
  };
  material('dataWire', demand.networkRuns);
  material('shadeWire', demand.shadeRuns);
  if (demand.shadeRuns)
    ask('Confirm shade opening count, dimensions, power supply location and wiring responsibility.');
  if (find('shadeWire') && !demand.shadeRuns) ask('Reconcile shade routes, wiring trade, cable type and quantities.');
  if (find('dataWire') && !demand.networkRuns)
    ask('Confirm cable quantities, route access and who pulls the data runs.');
  if (
    selected.length &&
    plan.lines.length &&
    !existing(/parts (?:&|and) materials/i) &&
    !/\b(?:change order|design fee|equipment only|supply only|time and materials|no (?:extra )?parts)\b/i.test(
      transcript,
    ) &&
    (full || rack || find('alarm'))
  ) {
    add('Parts & Materials', 1, 'Whole Home', 'Installation', selected[0].quote);
  }
  if (find('network') && !aps.length && !existing(/\b(?:access points?|wi-fi router|eero)\b/i) && !blocked('ap'))
    ask('Reconcile coverage and indoor or outdoor wireless access points.');
  if (find('alarm') && !panel && !existing(/alarm panel|alarm kit/i))
    ask('Resolve the alarm panel before pricing the system.');
  if (unsafeNetwork && full) ask('Confirm the requested network platform, controller, switching and PoE budget.');
  for (const role of ['switch', 'power', 'junction', 'drive'] as const) {
    const req = find(role);
    if (req && !plan.lines.some((l) => same(l.sku, mapping[role][0]) || anchors[role].test(l.name)))
      ask('Verify ' + role + ' selection in ' + req.room + '.');
  }
  if (selected.length && !plan.lines.length) ask('No verified parts cover the requested work.');
  applyBundledLabor(plan);
  // Keep a purpose-based scope even when a conditional line was withheld.
  // No vendor promises, performance guarantees or prices are copied from AI.
  if ((selected.length || audio.amplifiers.length) && plan.lines.length) {
    const groups = new Map<string, Set<string>>();
    const work: Record<string, string> = {
      'Wi-Fi': 'Install and configure wireless access points and check coverage',
      Network: 'Configure the network and test connected devices',
      Surveillance: 'Set up camera equipment and verify video connections',
      'Video Entry': 'Set up video entry and test the front door connection',
      Rack: 'Organize the equipment and dress connections at the rack',
      Alarm: 'Set up the listed alarm components and test their operation',
      'Network Prewire': 'Route, label and test the planned data cabling',
      'Shade Prewire': 'Prepare wiring for future motorized shades',
      Audio: 'Install the listed audio components and check playback',
      Video: 'Prepare the display mounting hardware',
    };
    for (const l of plan.lines) {
      if (l.sku === 'Parts & Materials') continue;
      const group = groups.get(l.room) ?? new Set<string>();
      group.add(work[l.system] ?? 'Include ' + l.name);
      groups.set(l.room, group);
    }
    const systems = [...new Set(plan.lines.filter((l) => l.sku !== 'Parts & Materials').map((l) => l.system))];
    const headings = Array.from(
      new Set(
        systems.map((s) =>
          s === 'Network Prewire' || s === 'Wi-Fi' ? 'Network' : s === 'Video Entry' ? 'Surveillance' : s,
        ),
      ),
    );
    plan.title = headings.join(', ').slice(0, 145) + ' installation';
    plan.summary =
      'Proposed work covers ' +
      systems.join(', ') +
      '. Review equipment locations and installation assumptions before scheduling.';
    plan.scope = Array.from(groups, ([room, actions]) => room + '\n' + [...actions].join('. ') + '.')
      .join('\n\n')
      .slice(0, 9800);
    // Retain only assumptions traceable to the compiled proposal. Free-form
    // AI assumptions can promise quantities removed during validation.
    plan.assumptions = calculations;
    if (demand.networkRuns)
      plan.assumptions.push(
        'Preliminary data wiring covers ' +
          demand.networkRuns +
          ' runs. Confirm pathways, measured cable lengths and trade responsibilities before installation.',
      );
    if (quantity('QC-PROSIXCMBOV'))
      plan.assumptions.push(
        'The ' +
          quantity('QC-PROSIXCMBOV') +
          ' supplemental alarm detectors are separate from the electrical contractor’s required system. Final locations require plan review.',
      );
    if (demand.shadeRuns)
      plan.assumptions.push(
        'Shade prewire includes ' +
          demand.shadeRuns +
          ' provisional runs. Finished shades and motors require a separate selection.',
      );
  }
  if (plan.lines.length)
    plan.openQuestions = plan.openQuestions.filter(
      (q) =>
        !q.startsWith('Confirm labor-only scope') && !q.startsWith('Confirm the scope and select verified products'),
    );
  const active = new Set(plan.lines.map((l) => l.key));
  for (let i = evidence.length - 1; i >= 0; i--) if (!active.has(evidence[i].lineKey)) evidence.splice(i, 1);
  plan.openQuestions = [...new Set(plan.openQuestions)];
  plan.finished = !plan.openQuestions.length;
}
