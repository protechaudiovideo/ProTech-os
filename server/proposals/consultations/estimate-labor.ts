// Local planning allowances in crew hours, never technician timecards or dollars.
// The task floors are provisional estimates, not company-approved production rates.
import {
  bulkWire,
  networkCable as cable,
  networkCamera,
  plannedRoutes,
  prewireAllowance,
  routeDemand,
  shadeCable,
} from './prewire';
import { burialEstimate, installationLabor } from './installation-labor';
import { ownedSetup } from './owned-setup';
import { applyBundledLabor, isBundledAccessory } from './standards-checks';
import { applyPrewireScope, reconcileWiringScope } from './prewire-scope';
import type { EstimateHistory } from '@shared/estimating';
import { laborHundredths } from '@shared/proposals/money';
import type { DraftLine, DraftPlan } from '@shared/schema/consultations';

type Part = Pick<DraftLine, 'name' | 'category' | 'quantity'>;
type Task = { task: string; hours: number; credit: number; basis: string; newRuns?: number; provisionalRuns?: number };
const round = (hours: number) => Math.round(hours * 100) / 100;
const total = (parts: Part[]) => parts.reduce((n, p) => n + p.quantity, 0);
const allowance = (parts: DraftLine[]) =>
  parts.reduce((h, l) => h + laborHundredths(l.quantity, l.laborHoursPerUnit), 0) / 100;

const terminations = /\b(?:keystone|jack|termination|patch panel|connector)s?\b/i;
const passive =
  /\b(?:mount|adapter|bracket|cover|enclosure|housing|injector|license|shelf|plate|case|panel|cable|cord)s?\b/i;
const wireTask = /\b(?:wir(?:e|ing)|pre[ -]?wir\w*|cable|cabling|drops?|termination)\b/i;
export function networkWork<T extends Part>(parts: T[]) {
  const bulk = parts.filter((l) => bulkWire(l) && cable.test(l.name + ' ' + l.category));
  const endpoints = parts.filter(
    (l) =>
      !passive.test(l.name.split(/\s+with\s+/i)[0]) &&
      !/\b(?:injector|skin|sleeve|repeater|extender|junction box|housing|switch|fixture|arm|shroud|protector|shield|license|cable|poe adapter|hardware)s?\b/i.test(
        l.name.split(/\s+with\s+/i)[0],
      ) &&
      (/\b(?:access points?|waps?|aps?|(?:unifi|ubiquiti) (?:u[67]|e7)\b|AN-\d+-AP-)\b/i.test(l.name) ||
        (networkCamera.test(l.name) &&
          // A wired doorbell may use only the existing low-voltage transformer.
          (!/\bdoorbells?\b/i.test(l.name) || /\b(?:poe|ethernet)\b/i.test(l.name)) &&
          /\b(?:poe|ip|wired|ethernet|(?:unifi|ubiquiti) g[3-9] (?:pro )?(?:turret|dome|bullet|flex|entry|180))\b/i.test(
            l.name + ' ' + l.category,
          ) &&
          !/\b(?:battery|wi[ -]?fi|wireless)\b/i.test(l.name))),
  );
  return { bulk, endpoints, runs: total(endpoints) };
}

// Use only identifiable cabling work. Never attribute a project's entire time or
// a technician's recorded hours to one installation activity.
export function historicalWiringRate(
  lines: (Part & { laborHours: number })[],
  labor: { name: string; quantity: number }[],
) {
  const { bulk, runs } = networkWork(lines);
  if (
    !runs ||
    !bulk.length ||
    lines.some((l) => /\b(?:speaker|display|television|projector|wall outlet|data drop)s?\b/i.test(l.name))
  )
    return null;
  const tagged = labor.filter((l) => wireTask.test(l.name) && cable.test(l.name));
  const hours =
    bulk.reduce((sum, l) => sum + (l.laborHours > 0.01 ? l.quantity * l.laborHours : 0), 0) +
    tagged.reduce((sum, l) => sum + l.quantity, 0);
  const rate = hours / runs;
  return rate >= 0.25 && rate <= 3 ? round(rate) : null;
}

const tasks = {
  cable: 'Prewire routing, termination, labeling and testing',
  rack: 'Equipment rack assembly and organization',
  network: 'Network installation, configuration and coverage checks',
  alarm: 'Alarm installation, programming and functional testing',
  camera: 'Camera setup and verification',
  av: 'Display mounting and setup',
} as const;

const supplyOnly =
  /\b(?:supply[ -]only|equipment[ -]only|no installation|installation (?:by others|excluded|not included)|no labor)\b/i;
const prewireOnly = /\b(?:pre[ -]?wir\w*|rough[ -]?in|wiring|cabling)[ -]only\b/i;
const wiringPart = (l: DraftLine) =>
  bulkWire(l) ||
  terminations.test(l.name) ||
  /\b(?:wall plate|blank cover|low[ -]voltage bracket|brush plate|back box|mud ring)s?\b/i.test(l.name);
const lineFamilies = [
  /\b(?:tv|television|display|projector)s?\b/i,
  /\b(?:access points?|w?aps?)\b/i,
  /\b(?:camera|turret)s?\b/i,
  /\bdoorbells?\b/i,
  /\b(?:router|gateway)s?\b/i,
  /\bswitch(?:es)?\b/i,
  /\b(?:alarm|intrusion|proseries|proa7\w*)\b/i,
  /\b(?:speakers?|soundbars?)\b/i,
  /\b(?:shades?|blinds?)\b/i,
];

// A local delivery or rough-in exception cannot turn an otherwise installed
// project into a parts order. Explicit wire routes are separate from devices.
export function installationWork(plan: DraftPlan, transcript: string) {
  const supplyLines = new Set(plan.lines.filter((l) => supplyOnly.test(l.note)));
  const excluded = new Set(plan.lines.filter((l) => prewireOnly.test(l.note) && !wiringPart(l)));
  const rooms = [
    ...new Set([...plan.rooms, ...plan.lines.map((l) => l.room), ...(plan.prewire ?? []).map((r) => r.room)]),
  ]
    .map((r) => r.trim().toLowerCase())
    .filter(Boolean);
  let supply = false,
    wiringOnly = false;
  const text = transcript.trim() || [plan.scope, ...plan.assumptions].join('\n');
  const clauses = text
    .toLowerCase()
    .replace(/\[(?:\d+:)*\d+\]\s*/g, '')
    .split(/[.!;\n]|(?<=\?)\s+|,\s+(?=(?:we|install|supply|provide|but|however)\b)|\bbut\b/);
  for (const clause of clauses) {
    const wire = prewireOnly.test(clause);
    const mountingOnly = /\b(?:no mounting|mounting by others)\b/;
    const noMount = mountingOnly.test(clause);
    if (
      (!wire && !noMount && !supplyOnly.test(clause)) ||
      /\?|\b(?:maybe|if|could|might|optional|not (?:equipment|supply|wiring|prewire)[ -]only)\b/.test(clause)
    )
      continue;
    const words = ' ' + clause.replace(/[^a-z0-9]+/g, ' ') + ' ';
    const local = rooms.filter((r) => words.includes(' ' + r.replace(/[^a-z0-9]+/g, ' ') + ' '));
    const family = noMount ? lineFamilies[0] : lineFamilies.find((f) => f.test(clause));
    if (!local.length) {
      // A named room can disappear when the purchase was excluded upstream.
      // Promote only an unqualified or explicitly project-wide restriction.
      const rest = clause
        .replace(/^[a-z]+(?: \d+)?:\s*/, '')
        .replace(wire ? prewireOnly : noMount ? mountingOnly : supplyOnly, '')
        .replace(family ?? '', '')
        .replace(
          /\b(?:that|this|the|it's|it|is|a|an|are|we're|we|i|our|want|need|just|only|do|doing|whole|entire|all|everything|everywhere|please|throughout|for|job|phase|order|project|quote|estimate|scope|house|home|now|here|will|be)\b/g,
          '',
        )
        .replace(/[^a-z0-9]+/g, '');
      if (rest) continue;
      if (!family) {
        if (wire) wiringOnly = true;
        else supply = true;
        continue;
      }
    }
    for (const line of plan.lines) {
      if (local.length && !local.includes(line.room.trim().toLowerCase())) continue;
      if (family && !family.test(line.name)) continue;
      if (noMount && !/\bmounts?\b/i.test(line.name)) continue;
      if (!wire && !noMount) supplyLines.add(line);
      else if (!wire || !wiringPart(line)) excluded.add(line);
    }
  }
  for (const line of plan.lines) {
    if (wiringOnly && !wiringPart(line)) excluded.add(line);
    else if (supply && !wiringOnly) supplyLines.add(line);
  }
  for (const line of supplyLines) excluded.add(line);
  return {
    supply: supply && !wiringOnly,
    wiringOnly,
    excluded,
    supplyLines,
    lines: plan.lines.filter((l) => !excluded.has(l)),
  };
}

export function wiringDemand(plan: DraftPlan, transcript: string) {
  const { lines, supply } = installationWork(plan, transcript);
  if (supply) return routeDemand([]);
  const { endpoints } = networkWork(lines);
  return routeDemand(plannedRoutes({ ...plan, lines }, transcript, endpoints, () => {}));
}

export function estimateLabor(
  plan: DraftPlan,
  history: EstimateHistory,
  transcript: string,
  originalScope = plan.scope,
): Task[] {
  const result: Task[] = [];
  const ask = (question: string) => {
    if (!plan.openQuestions.includes(question)) plan.openQuestions.push(question);
    plan.finished = false;
  };
  applyBundledLabor(plan);
  // Recompute only our own additions after a design changes.
  plan.labor = plan.labor.filter((l) => !l.key.startsWith('task-'));
  // Remove placeholder labor on the estimate copy, even for supply-only and reused cable.
  for (const line of plan.lines) if (line.laborHoursPerUnit === 0.01 && bulkWire(line)) line.laborHoursPerUnit = 0;
  // A previously calculated provisional allowance never becomes source evidence.
  plan.assumptions = plan.assumptions.filter((a) => !a.startsWith('Provisional wiring allowance for '));
  const manualWiring = plan.labor.some((l) => wireTask.test(l.description));
  const { lines, supply, wiringOnly, excluded } = installationWork(plan, transcript);
  // Preserve legacy 0.01 catalog placeholders on non-bulk accessories.
  for (const line of excluded) if (line.laborHoursPerUnit > 0.01) line.laborHoursPerUnit = 0;
  if (supply) {
    if (plan.labor.length) ask('Reconcile existing standalone labor with the supply-only scope.');
    reconcileWiringScope(plan, undefined, manualWiring, ask);
    return result;
  }

  const covered = new Set<DraftLine>();
  const manual = new Set(plan.labor);
  // A manual or catalog service may already cover this task. A separate
  // installation elsewhere in the home is not credit toward a room visit.
  const sameArea = (room: string | undefined, actual: string) =>
    !room || !actual.trim() || actual.trim().toLowerCase() === room.trim().toLowerCase();
  const add = (
    key: string,
    task: string,
    target: number,
    parts: DraftLine[],
    pattern: RegExp,
    basis: string,
    { newRuns, provisionalRuns, included = 0, room = '' }: {
      newRuns?: number;
      provisionalRuns?: number;
      included?: number;
      room?: string;
    } = {},
  ) => {
    if (!target) return;
    let credit = allowance(parts) + included;
    for (const l of manual)
      if (sameArea(room, l.room) && pattern.test(l.description)) {
        credit += l.hours;
        manual.delete(l);
      }
    credit = round(credit);
    const hours = Math.max(0, round(target - credit));
    if (hours > 40 || !Number.isFinite(hours)) {
      ask('Confirm crew size and duration for ' + task.toLowerCase() + ' before adding a large allowance.');
      return;
    }
    for (const part of parts) covered.add(part);
    result.push({
      task,
      hours,
      credit,
      basis,
      ...(newRuns !== undefined ? { newRuns } : {}),
      ...(provisionalRuns ? { provisionalRuns } : {}),
    });
    if (hours) plan.labor.push({ key: 'task-' + key, description: task, hours, room, note: '' });
  };

  const active = { ...plan, lines };
  const { endpoints } = networkWork(lines);
  const installedRooms = new Set(lines.filter((l) => !wiringPart(l)).map((l) => l.room.trim().toLowerCase()));
  const excludedRooms = [...new Set([...excluded].map((l) => l.room.trim().toLowerCase()))].filter(
    (room) => !installedRooms.has(room),
  );
  const wiring = prewireAllowance(active, history, transcript, endpoints, ask);
  const services = wiringOnly ? [] : installationLabor(active, transcript, originalScope, excludedRooms, ask, wiring.basis);
  // A lump-sum row can describe more than one task. Never spend its credit
  // twice or allocate it arbitrarily and then bill the remaining task in full.
  const ambiguous = plan.labor.some((l) => {
    const count = services.filter((s) => sameArea(s.room, l.room) && s.credit.test(l.description)).length;
    return count > 1 || (count > 0 && wiring.target > 0 && wireTask.test(l.description));
  });
  plan.assumptions = active.assumptions;
  applyPrewireScope(plan, transcript, wiring);
  if (wiring.target) {
    const term = lines.filter(
      (l) =>
        terminations.test(l.name) &&
        // Mounting an empty frame or its bracket does not terminate a cable.
        !/\b(?:blank|unloaded|vertical|bracket|panel rack)\b/i.test(l.name) &&
        !wiring.materials.includes(l) &&
        /\b(?:cat\s*[5-8][ae]?|keystone|patch panel|rj-?45|ethernet|data)\b/i.test(l.name),
    );
    // Credit each class of installed material once. An allowance on shade
    // control cable cannot make the separate network work disappear.
    const shade = wiring.materials.filter(shadeCable);
    const other = [...wiring.materials.filter((l) => !shade.includes(l)), ...term];
    const target = round(
      Math.max(wiring.shadeHours, allowance(shade)) + Math.max(wiring.target - wiring.shadeHours, allowance(other)),
    );
    add(
      'cable',
      wiring.runs ? tasks.cable : 'Existing wiring termination, labeling and testing',
      target,
      [...other, ...shade],
      wireTask,
      wiring.basis,
      { newRuns: wiring.runs, provisionalRuns: wiring.provisional },
    );

    const cableTask = result.find((t) => t.newRuns);
    const field = cableTask && !cableTask.credit && burialEstimate(active, transcript, originalScope);
    if (field && cableTask) {
      // Reuse exactly the same routing calculator, including shared trunks,
      // branches and ends. Exclude all other rooms and inferred device runs.
      const isolated = prewireAllowance(
        { ...active, lines: [], prewire: [field.route], assumptions: [] },
        history,
        transcript,
        [],
        () => {},
      );
      if (isolated.target > 0 && isolated.target <= cableTask.hours && isolated.target <= field.high) {
        add(
          'burial',
          'Provisional cable burial and surface restoration',
          field.low,
          [],
          /\b(?:trench|excavation|burial)\b/i,
          'Use the low end of the stated ' +
            field.low +
            ' to ' +
            field.high +
            ' crew hours for this combined pull, burial and cleanup. ' +
            'Credit ' +
            isolated.target +
            ' crew h already included for ' +
            isolated.runs +
            ' cable runs on the same route. ' +
            'Subject to review of ground conditions, utility marking and restoration before approval.',
          { included: isolated.target },
        );
        if (plan.labor.some((l) => l.key === 'task-burial')) {
          plan.openQuestions = plan.openQuestions.filter((q) =>
            !q.startsWith('Confirm labor coverage for trenching, utility clearance, surface protection and restoration. The wiring allowance covers cable work only.'));
          ask('Confirm labor coverage for trenching, utility clearance, access and surface restoration. The provisional site allowance already credits the cable pull.');
        }
      }
    }
  }

  if (wiringOnly && plan.lines.some((l) => !wiringPart(l)))
    ask('Review omitted equipment and any device labor for prewire-only scope.');

  // Reserve narrowly described service credits before broad equipment
  // categories (e.g. "alarm user training" is distinct from panel setup).
  for (const service of services) {
    const parts = lines.filter(
      (l) =>
        !covered.has(l) &&
        sameArea(service.room, l.room) &&
        (/\b(?:service|labor|programming|training)\b/i.test(l.category + ' ' + l.name) ||
          (service.key === 'display-reconnect' && l.clientSupplied === true && !!l.room.trim())) &&
        service.credit.test(l.name),
    );
    add(service.key, service.task, service.target, parts, service.credit, service.basis, { room: service.room });
  }

  const racks = lines.filter(
    (l) =>
      /\bracks?\b/i.test(l.name) &&
      !/\brack[ -]mount(?:ed|able)?\b/i.test(l.name) &&
      !/\b(?:shelf|shelves|plate|hardware|screw|blank|panel|bar|rail|fan|mount kit|adapter|pdu|power|switch|patch|vent|cable|drawer|tray|strip)s?\b/i.test(
        l.name,
      ),
  );
  const trim = lines.filter(
    (l) => !racks.includes(l) && /\b(?:lacing bars?|vented panels?|cable bars?)\b/i.test(l.name),
  );
  add(
    'rack',
    tasks.rack,
    2 * total(racks),
    [...racks, ...trim],
    /\brack\b/i,
    'Preliminary 2 crew h per rack for assembly, dressing and organization.',
  );

  const network = lines.filter(
    (l) =>
      !passive.test(l.name) &&
      !endpoints.includes(l) &&
      (/\b(?:router|gateway)s?\b/i.test(l.name) ||
        (/\bswitch(es)?\b/i.test(l.name) &&
          /\b(?:network\w*|poe|ethernet|gigabit|managed)\b/i.test(l.name + ' ' + l.category))),
  );
  const aps = endpoints.filter((l) => !networkCamera.test(l.name));
  const cameras = endpoints.filter((l) => !aps.includes(l));
  add(
    'network',
    tasks.network,
    total(aps) * 0.5 + total(network) * 0.75,
    [...network, ...aps],
    /\b(?:network|wi[ -]?fi|router|access point)\b/i,
    'Preliminary 0.5 crew h per access point and 0.75 per router, gateway or switch including configuration and checks.',
  );
  add(
    'camera',
    tasks.camera,
    total(cameras) * 0.75,
    cameras,
    /\bcamera/i,
    'Preliminary 0.75 crew h per wired camera including setup and verification.',
  );

  const alarm = lines.filter(
    (l) =>
      /\b(?:alarm panel|security panel|keypad|contact sensor|glass[ -]?break|motion detector|alarm communicator|alarm system)s?\b/i.test(
        l.name,
      ) && !/\b(?:mount|adapter|bracket|cover|enclosure|housing|plate|case|cable)s?\b/i.test(l.name),
  );
  const panels = alarm.filter((l) => /\b(?:panel|system)s?\b/i.test(l.name));
  add(
    'alarm',
    tasks.alarm,
    total(panels) + (total(alarm) - total(panels)) * 0.25,
    alarm,
    /\b(?:alarm|security|sensor)\b/i,
    'Preliminary 1 crew h per alarm panel and 0.25 per device including programming and testing.',
  );

  // A streamer or soundbar bracket is not a display or its mount. Keep the
  // hours on one installed pair from covering another room's installation.
  const pairs = new Map<string, { screens: DraftLine[]; mounts: DraftLine[] }>();
  for (const line of lines) {
    if (
      !/\b(?:television|tv|display|projector)s?\b/i.test(line.name) ||
      /\b(?:apple tv|media player|soundbar|beam|arc|speaker|remote|driver|screen|stand|shelf|adapter)s?\b/i.test(
        line.name,
      )
    )
      continue;
    const mount = /\bmounts?\b/i.test(line.name);
    if (!mount && passive.test(line.name)) continue;
    const room = line.room.trim().toLowerCase();
    const group = pairs.get(room) ?? { screens: [], mounts: [] };
    (mount ? group.mounts : group.screens).push(line);
    pairs.set(room, group);
  }
  const matched = [...pairs.values()].filter((p) => p.screens.length && p.mounts.length);
  if (matched.length) {
    const target = matched.reduce(
      (sum, p) =>
        sum + Math.max(allowance([...p.screens, ...p.mounts]), Math.min(total(p.screens), total(p.mounts)) * 1.5),
      0,
    );
    add(
      'av',
      tasks.av,
      target,
      matched.flatMap((p) => [...p.screens, ...p.mounts]),
      /\b(?:display|mount|television|projector|tv)\b/i,
      'Preliminary 1.5 crew h per display and mount pair in the same room including setup.',
    );
  } else if (!wiringOnly && pairs.size === 1 && !manual.size && !excluded.size) {
    const [mount] = [...pairs.values()][0].mounts;
    const setup = mount && ownedSetup(mount, plan.lines, transcript, originalScope);
    if (setup) {
      // Same display-pair floor as above. Include the mount's full credit.
      add(
        'owned-screen',
        'Mount and check the existing ' + setup.size + '-inch TV',
        1.5,
        [mount],
        /\b(?:display|mount|television|tv)\b/i,
        'Preliminary 1.5 crew h for the existing TV and new tilt mount together. Verify model and fit before approval.',
      );
      if (setup.player)
        add(
          'owned-player',
          'Connect the existing Apple TV 4K and set up the remote',
          0.58,
          [],
          /\b(?:player|apple tv|remote)\b/i,
          'Preliminary 35 minutes for the supplied player and remote, matching the catalog setup time. Verify the model and connections.',
        );
      ask('Design review · Verify supplied equipment models, mounting compatibility and provisional setup time before approval.');
    }
  }
  // Catalog hours come first. Do not silently bid uncalibrated installation,
  // or add a guessed hourly minimum on every accessory in a bundle.
  const unpriced = lines.filter(
    (l) =>
      !covered.has(l) &&
      !isBundledAccessory(l) &&
      l.laborHoursPerUnit <= 0.01 &&
      !bulkWire(l) &&
      !passive.test(l.name) &&
      /\b(?:speaker|soundbar|subwoofer|amplifier|receiver|display|television|tv|projector|doorbell|camera|thermostat|touchscreen|lock|controller|sensor|keypad|dimmer)s?\b/i.test(
        l.name,
      ) &&
      !/\b(?:remote|control module|kit|grille|stand|trim|battery pack|replacement|preconstruction|ring|parts|screw|hardware|power supply)s?\b/i.test(
        l.name.replace(/^ring /i, ''),
      ),
  );
  if (unpriced.length) {
    const names = Array.from(new Set(unpriced.map((l) => l.name))).join(', ');
    ask(
      'Confirm labor coverage for ' +
        names.slice(0, 240) +
        (names.length > 240 ? '…' : '') +
        '. Verify included installation, programming and final tests before presenting. No additional labor was assumed.',
    );
  }
  const overlap = (manual.size || ambiguous) && result.some((t) => t.hours);
  if (overlap) {
    plan.labor = plan.labor.filter((l) => !l.key.startsWith('task-'));
    ask('Reconcile existing standalone labor with the proposed installation tasks before adding hours.');
    for (const t of result) {
      t.hours = 0;
      t.basis += ' Held for possible overlap with standalone labor.';
    }
  }
  reconcileWiringScope(plan, overlap ? undefined : result.find((t) => t.newRuns), manualWiring, ask);
  if (result.some((t) => t.hours))
    ask('Review additional crew-hour allowances against access, installation scope and existing labor.');
  return result;
}
