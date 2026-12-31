import type { DesignChecks, DesignFee, SystemCheck } from '@shared/engineering-design';
import { calculateQuote, isLineIncluded } from '@shared/proposals/calc';
import { QUOTE_DEFAULTS } from '@shared/proposals/constants';
import type { QuoteContent, QuoteLine } from '@shared/proposals/schemas';
import { networkCoverage } from '@shared/network-coverage';
import { calculateNetwork } from '@shared/network-planner';
import { sizeRetention, stream } from '@shared/network-retention';
import { excludeStandaloneAmps, rackCapacity, sonosShelfReviews } from '../proposals/consultations/design-capacity';
import { floorFrames } from '../proposals/consultations/room-evidence';
import { isCore3, sonosProduct } from '@shared/rack-placement';
import { fromQuote, rebaseMap, type latestMap } from './network-map';
import { wireRuns } from './wire-routes';
import { excerpt } from './sources';

const identity = (l: QuoteLine) => [l.name, l.sku, l.model, l.category].join(' ');
const accessory =
  /\b(?:mounts?|brackets?|plates?|adapters?|injectors?|connectors?|patch cords?|junction box(?:es)?|stands?|covers?|trim|grilles?)\b/i;
const camera = (l: QuoteLine) =>
  !!stream(l.sku.toUpperCase()) ||
  !!stream(l.model.toUpperCase()) ||
  (!accessory.test(l.name) && /\b(?:camera[s]?|video doorbells?|UVC-[\w-]+)\b/i.test(identity(l)));
const network = (l: QuoteLine) =>
  !!networkCoverage(l) ||
  camera(l) ||
  (!accessory.test(l.name) &&
    /\b(?:ethernet|access points?|WAPs?|routers?|network switches?|gateways?|PoE)\b/i.test(identity(l)));
const wire = /\b(?:cat[ -]?(?:5e?|6a?|7|8)|cable|wires?|wiring|ethernet|pre[ -]?wire|hdmi|fiber)\b/i;
const rack = /\b(?:racks?|[0-9]{1,2}\s?U (?:wall|floor)|SR-(?:WMS?|FS)-[\w-]+)\b/i;
const display = /\b(?:TVs?|displays?|televisions?|projectors?|OLED|QLED)\b/i;
const location = (l: QuoteLine) => l.location.trim() || 'Whole project';

function feeIdeas(text: string, planArea?: number): DesignFee[] {
  const patterns: [DesignFee['scope'], RegExp, number | null, boolean][] = [
    ['Whole home', /\b(?:whole|entire)[ -](?:home|house)\b/i, 50, false],
    [
      'Major renovation',
      /\b(?:large|major|full|whole[ -](?:home|house)|extensive)[ -](?:renovation|remodel)\b/i,
      25,
      false,
    ],
    ['Theater', /\b(?:theat(?:er|re)|cinema)s?\b/i, 25, true],
    ['Simulator', /\bsimulators?\b/i, null, true],
  ];
  const clauses = text
    .split(/\n|(?<=[.!?])\s+/)
    .filter((c) => !/\b(?:no|exclude[sd]?|without|future|optional)\b/i.test(c))
    .filter((c) => !/\bwi[ -]?fi (?:site )?(?:assessment|survey)\b/i.test(c) || /\bdesign\b/i.test(c));
  const detected = patterns.filter(([, pattern]) => clauses.some((c) => pattern.test(c)));
  return detected.flatMap(([scope, pattern, centsPerSqFt, specialty]) => {
    if (scope === 'Whole home' && clauses.every((c) => !pattern.test(c) || /\b(?:renovation|remodel)\b/i.test(c)))
      return [];
    // Never use the area of an entire property for a single room or remodel.
    const areas = new Set(
      clauses.flatMap((c) => {
        if (
          !pattern.test(c) ||
          detected.some(([other, re]) => other !== scope && re.test(c)) ||
          (scope !== 'Whole home' && /\b(?:house|property|residence|home(?![ -]theat(?:er|re)))\b/i.test(c)) ||
          /\b(?:about|estimate[sd]?|approximately|approx|roughly|maybe|between|to|or)\b|[~?]|\d\s*[-–]\s*\d/i.test(c)
        )
          return [];
        return [
          ...c.matchAll(
            /\b(\d{1,3}(?:,\d{3})+|\d{1,6})[ -]*(?:sq\.?\s*ft\.?|square[ -](?:feet|foot)|ft²|sf)(?![a-zA-Z])/gi,
          ),
        ]
          .map((m) => Number(m[1].replaceAll(',', '')))
          .filter((a) => a > 0);
      }),
    );
    if (scope === 'Whole home' && planArea && Number.isSafeInteger(planArea) && planArea > 0) areas.add(planArea);
    const area = areas.size === 1 ? [...areas][0] : null;
    return [
      { scope, centsPerSqFt, specialty, area, referenceCents: area && centsPerSqFt ? area * centsPerSqFt : null },
    ];
  });
}

// Never assign another room's promise to a system that shares its name.
function intents(content: QuoteContent, lines: QuoteLine[]) {
  const phrase = (s: string) =>
    ' ' +
    s
      .toLowerCase()
      .replace(/[^\p{L}\d]+/gu, ' ')
      .trim() +
    ' ';
  const rooms = [...new Set(lines.map((l) => l.location.trim()).filter(Boolean))];
  const statements = (
    [
      ['Scope of work', content.scope === QUOTE_DEFAULTS.scope ? '' : content.scope],
      ['Proposal summary', content.summary],
    ] as const
  ).flatMap(([source, text]) =>
    excerpt(text)
      .split('\n')
      .filter(Boolean)
      .map((text) => ({
        text,
        source,
        rooms: rooms.filter((r) => phrase(text).includes(phrase(r))),
      })),
  );
  return (room: string, system: string) => {
    const matching = (s: (typeof statements)[number]) => system && phrase(s.text).includes(phrase(system));
    const sameRoom = statements.filter((s) => s.rooms.length === 1 && s.rooms[0] === room);
    const singleSystem = !lines.some((l) => location(l) === room && l.system.trim() !== system);
    const uniqueRoom = !lines.some((l) => location(l) !== room && l.system.trim() === system);
    const source =
      sameRoom.find(matching) ??
      (singleSystem ? sameRoom[0] : undefined) ??
      (uniqueRoom ? statements.find((s) => !s.rooms.length && matching(s)) : undefined);
    return { intent: source?.text.slice(0, 300) ?? null, intentSource: source?.source ?? null };
  };
}

function roomReview(
  lines: QuoteLine[],
  room: string,
  system: string,
  intent: ReturnType<typeof intents>,
  all: QuoteLine[],
  hours: number,
): SystemCheck {
  const inRoom = all.filter((l) => l.kind === 'equipment' && location(l) === room);
  const devices = lines.filter((l) => !accessory.test(l.name));
  const includes = (pattern: RegExp) => devices.some((l) => pattern.test(identity(l)));
  const wired = devices.filter(
    (l) =>
      !/\b(?:wireless|battery.only)\b/i.test(l.name) &&
      (network(l) ||
        wire.test(identity(l)) ||
        /\b(?:door[ -]?bells?|intercoms?|speakers?|door strikes?|keypads?|readers?)\b/i.test(identity(l))),
  );
  const gaps = new Set<string>();
  const check = (pattern: RegExp, item: string, demand: QuoteLine[] = []) => {
    const count = inRoom.filter((l) => pattern.test(identity(l))).reduce((n, l) => n + l.quantity, 0);
    const units = demand.reduce((n, l) => n + l.quantity, 0);
    if (!count) gaps.add(item);
    else if (count < units) gaps.add(item + ' (' + count + ' listed for ' + units + ' devices)');
  };
  const displays = devices.filter(
    (l) => display.test(identity(l)) || /\b(?:soundbars?|speakers?)\b/i.test(identity(l)),
  );
  if (displays.length) {
    check(/\b(?:mounts?|brackets?|stands?)\b/i, 'mounts or brackets', displays);
    check(/\b(?:adapters?|converters?|spacers?)\b/i, 'adapters and spacers');
  }
  const fixtures = devices.filter(
    (l) => camera(l) || /\b(?:access points?|door[ -]?bells?|intercoms?|keypads?)\b/i.test(identity(l)),
  );
  if (fixtures.length) {
    check(/\b(?:plates?|brackets?|mounts?)\b/i, 'mounting plates or brackets', fixtures);
    check(
      /\b(?:junction box(?:es)?|back[ -]?box(?:es)?|J-?box(?:es)?|UACC-Camera-C?JB)\b/i,
      'junction boxes',
      fixtures,
    );
  }
  if (includes(rack)) {
    // The CORE 3 includes ears. Standard Amps get a quantity-specific check
    // under Rack Builder, and dedicated Amp mounts already supply support.
    const supported = inRoom.some(l => {
      const sonos = sonosProduct(l);
      return isCore3(l) || (sonos && sonos !== 'multi') || floorFrames.some(f => f.sku === l.sku.trim().toUpperCase());
    });
    if (!supported) check(/\b(?:shel(?:f|ves)|rack ears|SR-SHELF)\b/i, 'rack shelves or ears');
    check(/\b(?:ups|battery backup)\b/i, 'backup power');
  }
  if (devices.some(network) || includes(rack)) check(/\bpatch (?:cords?|cables?)\b/i, 'patch cords');
  if (wired.length || includes(display)) {
    if (
      !inRoom.some(
        (l) =>
          wire.test(l.name) &&
          /\b\d+(?:\.\d+)?\s*(?:ft|feet|foot|m|met(?:er|re)s?)\b/i.test([l.name, l.description].join(' ')),
      )
    )
      gaps.add('wire type and length');
    check(/\b(?:connectors?|terminations?|keystones?|RJ-?45|plugs?)\b/i, 'connectors');
  }
  if (devices.some((l) => !wire.test(l.name)))
    check(/\b(?:power|outlets?|transformers?|PoE|PSU|WattBox|injectors?)\b/i, 'power supplies or outlets');
  if (devices.length)
    check(/\b(?:consumables?|fasteners?|installation supplies|miscellaneous parts)\b/i, 'consumables');
  if (!hours) gaps.add('installation labor or a shared allowance');
  return {
    room,
    system: system || 'General',
    lineIds: lines.map((l) => l.id),
    quantity: lines.reduce((n, l) => n + l.quantity, 0),
    hours,
    ...intent(room, system),
    missing: [...gaps],
    routes: wired.map((l) => ({ lineId: l.id, name: l.name })),
  };
}

export function designChecks(
  content: QuoteContent,
  previous?: Awaited<ReturnType<typeof latestMap>>,
  planArea?: number,
): DesignChecks {
  const selected = content.lines.filter((l) => isLineIncluded(l) && l.quantity > 0);
  const lines = selected.filter((l) => l.kind === 'equipment');
  const totals = calculateQuote(content);
  // Normalize area units before the excerpt filter splits on sentences.
  const scope = excerpt(
    [content.scope === QUOTE_DEFAULTS.scope ? '' : content.scope, content.summary]
      .join('\n')
      .replace(/\bsq\.?[ \t]*ft\b/gi, 'sq ft')
      .replace(/\bsq ft\.(?=[ \t]+[a-z])/g, 'sq ft'),
  );
  const brief = [content.title, scope, ...new Set(lines.flatMap((l) => [l.location, l.system]))].join('\n');
  const groups = new Map<string, QuoteLine[]>();
  for (const line of lines) {
    const k = JSON.stringify([location(line), line.system.trim()]);
    const group = groups.get(k) ?? [];
    group.push(line);
    groups.set(k, group);
  }
  const intent = intents(content, lines);
  const systems = [...groups.values()].map((g) => {
    const room = location(g[0]);
    const system = g[0].system.trim();
    const hours =
      selected
        .filter((l) => location(l) === room && l.system.trim() === system)
        .reduce((n, l) => n + totals.lines[l.id].laborHundredths, 0) / 100;
    return roomReview(g, room, system, intent, selected, hours);
  });
  // Show one assignment per endpoint, even when the wire is a separate BOM line.
  const runs = wireRuns(content);
  const supplies = new Set(runs.flatMap(r => r.cableIds.filter(id => id !== r.endpoint.id)));
  for (const group of systems) {
    group.routes = group.routes.filter(route => !supplies.has(route.lineId));
    for (const {endpoint} of runs) {
      if (group.lineIds.includes(endpoint.id) && !group.routes.some(r => r.lineId === endpoint.id))
        group.routes.push({lineId: endpoint.id, name: endpoint.name});
    }
  }
  const sizing: DesignChecks['sizing'] = [];
  const shelfReviews = sonosShelfReviews(lines);
  if (shelfReviews.length || lines.some((l) => rack.test(identity(l))) || rack.test(scope)) {
    const frame = lines.find((l) => /^SR-WMS?-\d+U$|^0E-WMR8RMS$/i.test(l.sku));
    const capacity = rackCapacity(excludeStandaloneAmps(lines), { requested: frame?.sku });
    sizing.push({
      name: 'Rack Builder',
      summary: capacity.devices ? capacity.summary : 'Confirm the equipment and rack size.',
      questions: [
        ...shelfReviews,
        ...capacity.issues,
        'Check shelves, 20% free space, outlet count, power draw and UPS runtime on the actual rack.',
      ],
    });
  }
  const { plan, applied, stale } = rebaseMap(fromQuote(lines), previous);
  if (plan.nodes.length || lines.some(network)) {
    const result = calculateNetwork(plan);
    const switches = result.switches.map(
      (s) => s.used + '/' + s.capacity + ' ports · ' + (s.watts ?? 'unknown') + '/' + s.budget + ' W',
    );
    const unknown = lines.filter((l) => network(l) && !networkCoverage(l));
    const questions = new Set(result.issues.filter((i) => i.level !== 'info').map((i) => i.message));
    if (stale) questions.add('The saved wiring changed. Reopen Network Planner before relying on port assignments.');
    if (unknown.length)
      questions.add(
        'Missing network profiles for ' + unknown.map((l) => l.name).join(', ') + '. Confirm ports and power.',
      );
    sizing.push({
      name: 'Network Planner',
      summary: [applied && !stale ? 'Saved wiring' : 'Provisional wiring', ...switches].join(' · '),
      questions: [...questions],
    });
  }
  const cameras = lines.filter(camera);
  if (cameras.length) {
    const storage = sizeRetention(
      cameras,
      lines.filter((l) => l.priceCents > 0 && l.quantity === 1),
    );
    const unknown = cameras.filter((l) => !(stream(l.sku.toUpperCase()) || stream(l.model.toUpperCase())));
    const questions: string[] = [];
    if (unknown.length)
      questions.push(
        'Check recording rates for ' +
          unknown.map((l) => l.name).join(', ') +
          '. The full retention estimate is unknown.',
      );
    if (storage.issue) questions.push('Check drive capacity and recorder compatibility for the full camera count.');
    if (!lines.some((l) => /\b(?:NVR|UNVR|recorder)\b/i.test(identity(l))))
      questions.push('Confirm the recorder or existing recording service.');
    sizing.push({
      name: 'Camera storage',
      summary: unknown.length
        ? 'Confirm the models, settings and recording activity.'
        : storage.note || storage.issue || 'Confirm recording settings.',
      questions,
    });
  }
  return {
    systems,
    hours: totals.hours,
    fees: feeIdeas(brief, planArea),
    sizing,
    plansExpected: /\b(?:plans?|drawings?|blueprints?|new (?:construction|build))\b/i.test(brief),
  };
}
