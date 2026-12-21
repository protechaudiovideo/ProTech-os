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
function networkWork<T extends Part>(parts: T[]) {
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
  /\b(?:supply only|equipment only|no installation|installation (?:by others|excluded|not included)|no labor)\b/i;

export function wiringDemand(plan: DraftPlan, transcript: string) {
  const { endpoints } = networkWork(plan.lines);
  const wiringOnly =
    plan.prewire?.some((r) => r.status === 'new') && /\b(?:pre[ -]?wir\w*|wiring|cabling) only\b/i.test(transcript);
  if (!wiringOnly && supplyOnly.test(transcript)) return routeDemand([]);
  return routeDemand(plannedRoutes(plan, transcript, endpoints, () => {}));
}

export function estimateLabor(plan: DraftPlan, history: EstimateHistory, transcript: string): Task[] {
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
  const evidence = [plan.scope, ...plan.assumptions, transcript].join('\n');
  const wiringOnly =
    plan.prewire?.some((r) => r.status === 'new') && /\b(?:pre[ -]?wir\w*|wiring|cabling) only\b/i.test(transcript);
  if (!wiringOnly && supplyOnly.test(evidence)) {
    if (allowance(plan.lines))
      ask('Confirm whether equipment installation allowances should be removed for supply-only work.');
    reconcileWiringScope(plan, undefined, manualWiring, ask);
    return result;
  }

  const covered = new Set<DraftLine>();
  const manual = new Set(plan.labor);
  const add = (
    key: keyof typeof tasks,
    target: number,
    parts: DraftLine[],
    pattern: RegExp,
    basis: string,
    newRuns?: number,
    provisionalRuns?: number,
  ) => {
    if (!target) return;
    const task = tasks[key];
    let credit = allowance(parts);
    for (const l of manual)
      if (pattern.test(l.description)) {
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
      ...(newRuns ? { newRuns } : {}),
      ...(provisionalRuns ? { provisionalRuns } : {}),
    });
    if (hours) plan.labor.push({ key: 'task-' + key, description: task, hours, room: '', note: '' });
  };

  const { endpoints } = networkWork(plan.lines);
  const wiring = prewireAllowance(plan, history, transcript, endpoints, ask);
  applyPrewireScope(plan, transcript, wiring);
  if (wiring.target) {
    const term = plan.lines.filter(
      (l) =>
        terminations.test(l.name) &&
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
    add('cable', target, [...other, ...shade], wireTask, wiring.basis, wiring.runs, wiring.provisional);
  }

  if (wiringOnly) {
    if (plan.lines.some((l) => !bulkWire(l) && !terminations.test(l.name)))
      ask('Review omitted equipment and any device labor for prewire-only scope.');
    reconcileWiringScope(
      plan,
      result.find((t) => t.newRuns),
      manualWiring,
      ask,
    );
    return result;
  }

  const racks = plan.lines.filter(
    (l) =>
      /\bracks?\b/i.test(l.name) &&
      !/\brack[ -]mount(?:ed|able)?\b/i.test(l.name) &&
      !/\b(?:shelf|shelves|plate|hardware|screw|blank|panel|bar|rail|fan|mount kit|adapter|pdu|power|switch|patch|vent|cable|drawer|tray|strip)s?\b/i.test(
        l.name,
      ),
  );
  const trim = plan.lines.filter(
    (l) => !racks.includes(l) && /\b(?:lacing bars?|vented panels?|cable bars?)\b/i.test(l.name),
  );
  add(
    'rack',
    2 * total(racks),
    [...racks, ...trim],
    /\brack\b/i,
    'Preliminary 2 crew h per rack for assembly, dressing and organization.',
  );

  const network = plan.lines.filter(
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
    total(aps) * 0.5 + total(network) * 0.75,
    [...network, ...aps],
    /\b(?:network|wi[ -]?fi|router|access point)\b/i,
    'Preliminary 0.5 crew h per access point and 0.75 per router, gateway or switch including configuration and checks.',
  );
  add(
    'camera',
    total(cameras) * 0.75,
    cameras,
    /\bcamera/i,
    'Preliminary 0.75 crew h per wired camera including setup and verification.',
  );

  const alarm = plan.lines.filter(
    (l) =>
      /\b(?:alarm panel|security panel|keypad|contact sensor|glass[ -]?break|motion detector|alarm communicator|alarm system)s?\b/i.test(
        l.name,
      ) && !/\b(?:mount|adapter|bracket|cover|enclosure|housing|plate|case|cable)s?\b/i.test(l.name),
  );
  const panels = alarm.filter((l) => /\b(?:panel|system)s?\b/i.test(l.name));
  add(
    'alarm',
    total(panels) + (total(alarm) - total(panels)) * 0.25,
    alarm,
    /\b(?:alarm|security|sensor)\b/i,
    'Preliminary 1 crew h per alarm panel and 0.25 per device including programming and testing.',
  );

  const displays = plan.lines.filter((l) => !passive.test(l.name) && /\b(?:television|tv|projector)s?\b/i.test(l.name));
  const mounts = plan.lines.filter((l) => /\b(?:tv|display|projector)\b/i.test(l.name) && /\bmounts?\b/i.test(l.name));
  if (mounts.length && displays.length && !/\b(?:no mounting|mounting by others)\b/i.test(evidence)) {
    add(
      'av',
      Math.min(total(displays), total(mounts)) * 1.5,
      [...displays, ...mounts],
      /\b(?:display|mount|television|projector|tv)\b/i,
      'Preliminary 1.5 crew h per display and mount pair including setup.',
    );
  }
  // Catalog hours come first. Do not silently bid uncalibrated installation,
  // or add a guessed hourly minimum on every accessory in a bundle.
  const unpriced = plan.lines.filter(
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
  const overlap = manual.size && result.some((t) => t.hours);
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
