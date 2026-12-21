import type { DraftLine } from '@shared/schema/consultations';
import { calculateProject, type Catalog, type ProjectZone } from '../../origin/engine';
import {
  amplifiers,
  speakers,
  applicationTypes,
  getAmpsForSpeaker,
  optimizeProject,
  type ApplicationType,
} from '../../kgear/engine';

// Never use a calculator's list price on a proposal. Resolve one active SKU with
// its actual sell price and labor. Numeric D-Tools identifiers require the model too.
export const proASizes = new Map([
  ...['125', '250', '1000', '1200'].flatMap((series) =>
    ['1', '1D', '2', '2D', '4'].map(
      (suffix) => ['PROA' + series + '.' + suffix, Number(series) >= 1000 ? 2 : 1] as const,
    ),
  ),
  ['1588447', 1] as const,
  ['1588466', 2] as const,
  ['1588467', 2] as const,
]);
export const ampSkus = [...proASizes.keys(), ...amplifiers.map((a) => a.name)];
type Product = Pick<DraftLine, 'sku' | 'model' | 'manufacturer' | 'name' | 'category'>;
type SpeakerLine = Product & Pick<DraftLine, 'room' | 'quantity' | 'key'>;
type Priced = Product & Pick<DraftLine, 'priceCents' | 'laborHoursPerUnit'>;
type Amplifier = { sku: string; quantity: number; speakerKey: string };
export type AudioOptions = {
  application?: ApplicationType;
  tapWatts?: number;
  dante?: boolean;
  stereo?: boolean;
  longWireRun?: boolean;
};
const key = (s: string) => s.trim().toUpperCase();
const brand = (p: Product) =>
  /^k[ -]?gear$/i.test(p.manufacturer.trim())
    ? 'KGEAR'
    : /^origin acoustics$/i.test(p.manufacturer.trim())
      ? 'Origin'
      : '';
const amp = (p: Product) =>
  /\b(?:amplifiers?|amps?|avr|receivers?)\b/i.test(p.name + ' ' + p.category) || ampSkus.includes(key(p.sku));
export const audioSpeaker = (p: Product) =>
  !!brand(p) &&
  !amp(p) &&
  /\b(?:speakers?|loudspeakers?|subwoofers?)\b/i.test(p.name + ' ' + p.category) &&
  !/\b(?:brackets?|stands?|mounts?|grilles?|powered|active|preconstruction|wire|cable|backbox|kit|accessories|enclosures?)\b/i.test(
    p.name,
  );
const uses: [ApplicationType, RegExp][] = [
  ['background-music', /\b(?:background|ambient) music\b/i],
  ['speech', /\b(?:paging|speech reinforcement)\b/i],
  ['live-band', /\blive (?:band|music)\b/i],
  ['dj-dance', /\b(?:dj|dance floor)\b/i],
  ['outdoor', /\b(?:outdoors?|patio|boat|high noise)\b/i],
  ['bar-restaurant', /\b(?:restaurant|bar)\b/i],
];

export function matchAudio(
  lines: SpeakerLine[],
  catalog: Priced[],
  origin: Catalog | undefined,
  transcript: string,
  options: AudioOptions = {},
) {
  const amplifiersOut: Amplifier[] = [];
  const questions: string[] = [];
  const notes: string[] = [];
  const result = { amplifiers: amplifiersOut, notes, questions };
  const input = lines.filter(audioSpeaker);
  if (!input.length) return result;
  const stop = (question: string) => {
    questions.push(question);
    return result;
  };
  if (
    lines.some(amp) ||
    /\b(?:replace(?:ment)?|reuse|retain)\b[^.!?]{0,50}\b(?:speakers?|audio|amps?|amplifiers?)\b/i.test(transcript) ||
    /\b(?:avr|receiver|surround|atmos|theat(?:er|re)|sonos|proa\d+|ga(?:41|43|46|201)|speakers? only|equipment only|existing audio)\b|\b(?:optional|future|later|maybe|existing|keep|reuse|already|his|their|supplied|provid\w*|old|no|without|skip|own|have|exclude|don't|not|avoid|by others)\b[^.!?]{0,60}\b(?:amps?|amplifiers?|amplification)\b|\b(?:amps?|amplifiers?|amplification)\b[^.!?]{0,48}\b(?:optional|supplied|existing|by others|later|reuse|provided|already|included|owner)\b/i.test(
      transcript,
    )
  )
    return stop(
      'Check the specified or existing amplification against the speaker loads and available channels. No automatic amp added.',
    );
  if (
    /\b(?:100\s*(?:volts?|v)|mixed zones?|shared zones?|daisy chain|parallel wiring|bridg(?:e|ed)|mono and stereo)\b/i.test(
      transcript,
    )
  )
    return stop('Check the requested audio wiring and zone assignments in the speaker calculator.');
  const roomless = input.find(
    (l) =>
      !l.room.trim() ||
      /^(?:whole (?:home|house)|general|equipment location|unknown|project|site|tbd|audio|unspecified|multiple rooms)$/i.test(
        l.room.trim(),
      ),
  );
  if (roomless) return stop('Assign ' + roomless.sku + ' to individual audio zones before sizing amplifiers.');
  const physical = input.map((l) => ({ ...l, count: l.quantity * (/\bpair\b/i.test(l.name + ' ' + l.model) ? 2 : 1) }));
  if (
    physical.some((l) => !Number.isSafeInteger(l.quantity) || l.quantity < 1) ||
    physical.reduce((sum, l) => sum + l.count, 0) > 500
  )
    return stop('Verify speaker quantities and divide large systems into designs of up to 500 speakers.');
  const stereo = options.stereo ?? /\bstereo\b/i.test(transcript);
  if (stereo && (physical.some((l) => l.count % 2) || /\bmono\b/i.test(transcript)))
    return stop('Identify the left and right speaker counts and any mono zones.');
  const scenarios = physical.flatMap((l) =>
    stereo ? ['L', 'R'].map((side) => ({ ...l, room: l.room + ' ' + side, count: l.count / 2 })) : [l],
  );
  const aliases = new Map([
    ['1588447', 'PROA125.2'],
    ['1588466', 'PROA1200.1'],
    ['1588467', 'PROA1200.2'],
  ]);
  const priced = (family: string, model: string) => {
    const matches = catalog.filter(
      (p) => brand(p) === family && (key(p.sku) === key(model) || key(p.model) === key(model)),
    );
    const p = matches[0];
    if (
      matches.length !== 1 ||
      !amp(p) ||
      (aliases.has(key(p.sku)) && aliases.get(key(p.sku)) !== key(model)) ||
      (ampSkus.includes(key(p.sku)) && !aliases.has(key(p.sku)) && key(p.sku) !== key(model)) ||
      (/^(?:PROA\d+\.\d+D?|GA\d+)\b/i.test(p.model.trim()) && key(p.model).split(/\s+/)[0] !== key(model)) ||
      catalog.filter((c) => key(c.sku) === key(p.sku)).length !== 1 ||
      !Number.isSafeInteger(p.priceCents) ||
      p.priceCents <= 0 ||
      !Number.isFinite(p.laborHoursPerUnit) ||
      p.laborHoursPerUnit < 0
    )
      return;
    return p;
  };
  const propose = (sku: string, speakerKey: string, quantity: number) => {
    const current = amplifiersOut.find((a) => a.sku === sku);
    if (current) current.quantity += quantity;
    else amplifiersOut.push({ sku, quantity, speakerKey });
  };
  for (const family of ['Origin', 'KGEAR']) {
    const group = scenarios.filter((l) => brand(l) === family);
    if (!group.length) continue;
    const dante = options.dante ?? /\bdante\b/i.test(transcript);
    const taps = [
      ...new Set([...transcript.matchAll(/\b(\d+(?:\.\d+)?)\s*(?:watts?|w)\s*taps?\b/gi)].map((m) => Number(m[1]))),
    ];
    const tap = options.tapWatts ?? taps[0];
    const high = !!tap || /\b(?:70\s*(?:v|volts?)|hi[ -]?z|tap(?:ped|s)?)\b/i.test(transcript);
    if (
      taps.length > 1 ||
      (high && (!tap || family === 'KGEAR' || /\b(?:lo[ -]?z|low impedance)\b/i.test(transcript))) ||
      (dante && (family === 'KGEAR' || /\b(?:without|no|not|maybe|optional)\b[^.!?]{0,30}\bdante\b/i.test(transcript)))
    ) {
      questions.push('Verify ' + family + ' impedance, 70V tap wattage and Dante requirements by zone.');
      continue;
    }
    const longWireRun = options.longWireRun ?? /\blong (?:cable|wire|speaker wire) runs?\b/i.test(transcript);
    if (family === 'KGEAR' && longWireRun) {
      questions.push('Check cable losses for long KGEAR runs before selecting the amplifier.');
      continue;
    }
    if (family === 'Origin') {
      const zones: ProjectZone[] = [];
      for (const line of group) {
        const matches = [...(origin?.speakers.values() ?? [])].filter(
          (s) => key(s.name) === key(line.sku) || key(s.name) === key(line.model),
        );
        const s = matches[0];
        if (
          matches.length !== 1 ||
          (high
            ? !s.hasHiZ || !s.hiZTaps.some((t) => t.wattage === tap && /^70V$/i.test(t.voltage))
            : !s.hasLowZ ||
              !(Number(s.impedanceOhms) > 0) ||
              !(Number(s.powerWatts) > 0) ||
              (s.hasHiZ && !/\b(?:lo[ -]?z|low impedance|\d+\s*ohms?)\b/i.test(transcript)))
        ) {
          questions.push('Verify Origin ' + line.sku + ' model and impedance or supported tap for ' + line.room + '.');
          continue;
        }
        zones.push({
          name: line.room,
          speakerGroups: [
            {
              speakerId: s.id,
              quantity: line.count,
              impedanceMode: high ? 'hiZ' : 'lowZ',
              tapWattage: tap ?? null,
              longWireRun,
            },
          ],
        });
      }
      if (!origin || zones.length !== group.length) continue;
      const amps = origin.amps.flatMap((a) => {
        const item = priced(family, a.name);
        return item && a.dante === dante ? [{ ...a, price: item.priceCents / 100 }] : [];
      });
      if (!amps.length) {
        questions.push(
          'Resolve active priced ProA ' +
            (dante ? 'Dante ' : '') +
            'amplifier models and labor in the proposal catalog.',
        );
        continue;
      }
      const design = calculateProject({ ...origin, amps }, zones, dante);
      const channels = design.amplifierRack.flatMap((a) => a.channelAssignments);
      if (
        design.zoneDetails.some((z) => z.status === 'error') ||
        design.amplifierRack.some(
          (a) => a.danteWarning || a.amplifierDante !== dante || a.status === 'error' || a.status === 'risk',
        ) ||
        channels.some(
          (ch) =>
            ch.utilizationPercent >= 90 || !(ch.channelLoadWatts > 0 && ch.channelLoadWatts <= ch.ampChannelWatts),
        ) ||
        channels.reduce((n, ch) => n + ch.speakerCount, 0) !== group.reduce((n, l) => n + l.count, 0)
      ) {
        questions.push('Resolve Origin load, channel capacity or Dante availability in the Origin calculator.');
        continue;
      }
      for (const a of design.amplifierRack) {
        const product = priced(family, a.amplifierName)!;
        const source = group.find((l) => l.room === a.channelAssignments[0]?.zoneName) ?? group[0];
        propose(product.sku, source.key, a.quantity);
        const peak = Math.max(...a.channelAssignments.map((ch) => ch.utilizationPercent));
        notes.push(
          'Origin ' +
            a.amplifierName +
            ' · ' +
            a.channelAssignments.length +
            ' outputs for ' +
            [...new Set(a.channelAssignments.map((c) => c.zoneName))].join(', ') +
            ' · ' +
            (high ? '70V at ' + tap + ' W' : 'low impedance') +
            ' · peak channel ' +
            Math.round(peak) +
            '%.',
        );
        if (a.channelAssignments.some((ch) => ch.btlMode))
          questions.push('Verify the bridged channel pairs and load for ' + a.amplifierName + '.');
        if (peak >= 85 || a.status === 'oversized')
          questions.push('Review ' + a.amplifierName + ' headroom and gain settings for ' + source.room + '.');
      }
    } else {
      const applications = uses.filter(([, pattern]) => pattern.test(transcript)).map(([use]) => use);
      const appType = options.application ?? (applications.length === 1 ? applications[0] : null);
      if (!appType) {
        questions.push(
          'Select the KGEAR application for ' +
            group[0].room +
            ' (speech, background music, restaurant, DJ, live band or outdoor).',
        );
        continue;
      }
      const zones = group.flatMap((l) => {
        const match = speakers.find((s) => key(s.name) === key(l.model || l.sku));
        if (!match) {
          questions.push('Check the exact KGEAR calculator model for ' + l.model + ' in ' + l.room + '.');
          return [];
        }
        return [{ name: l.room, appType, speakers: [{ speakerId: match.id, count: l.count }] }];
      });
      if (zones.length !== group.length) continue;
      // Use the unchanged KGEAR project calculator. A model such as GA201
      // may be missing from the sellable catalog. In that case use its
      // single-group calculator to rank eligible options, then pool channels.
      const design = optimizeProject(zones);
      const choices = design.zones.flatMap((z) =>
        z.groups.map((g) => {
          const direct = priced(family, g.ampName);
          if (direct && g.status === 'optimal') {
            const channels = amplifiers.find((a) => a.id === g.ampId)!.channels;
            return { room: z.name, product: direct, channels, ...g };
          }
          const candidate = getAmpsForSpeaker(g.speakerId, g.count, appType)
            .filter((c) => c.bestMatch.statusAtRec === 'optimal' && priced(family, c.amp.name))
            .sort(
              (a, b) =>
                a.ampsNeeded - b.ampsNeeded ||
                priced(family, a.amp.name)!.priceCents - priced(family, b.amp.name)!.priceCents,
            )[0];
          if (!candidate) return;
          const { amp, bestMatch, channelsNeeded } = candidate;
          return {
            ...g,
            room: z.name,
            product: priced(family, amp.name)!,
            ampName: amp.name,
            ampPowerPerChannel: amp.powerWatts,
            channels: amp.channels,
            channelsNeeded,
            impedanceSetting: bestMatch.impedanceSetting,
            perChannel: bestMatch.recommended!,
          };
        }),
      );
      if (design.warnings.length || choices.length !== group.length || choices.some((c) => !c)) {
        questions.push(
          'Check KGEAR channel load and availability of a compatible priced amp for ' +
            applicationTypes[appType].label +
            '.',
        );
        continue;
      }
      const used = new Map<string, { count: number; capacity: number; source: string }>();
      for (const g of choices) {
        if (!g) continue;
        const total = used.get(g.product.sku) ?? {
          count: 0,
          capacity: g.channels,
          source: group.find((l) => l.room === g.room)?.key ?? group[0].key,
        };
        total.count += g.channelsNeeded;
        used.set(g.product.sku, total);
        notes.push(
          'KGEAR ' +
            g.ampName +
            ' · ' +
            g.room +
            ' · ' +
            applicationTypes[appType].label +
            ' · ' +
            g.count +
            ' × ' +
            g.speakerName +
            ' at ' +
            g.impedanceSetting +
            ' Ω on ' +
            g.channelsNeeded +
            ' channels.',
        );
        if (g.ampPowerPerChannel / (g.count % g.perChannel || g.perChannel) > g.speakerRatedPower)
          questions.push('Check DSP limiting for ' + g.speakerName + ' on ' + g.ampName + ' in ' + g.room + '.');
      }
      for (const [sku, a] of used) propose(sku, a.source, Math.ceil(a.count / a.capacity));
    }
  }
  return result;
}
